import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, mkdtempSync, openSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { decodePlanarImage, encodeImage, loadCore } from '../sdk/index.mjs';
import { createVerificationReport } from '../sdk/verification-report.mjs';

const { values: options } = parseArgs({
  options: { 'native-exe': { type: 'string' }, 'native-wsl': { type: 'string' }, 'with-oracle': { type: 'boolean' } },
});
const hex = (text) => Buffer.from(text, 'hex');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const stream = (...parts) => Buffer.concat(parts);
const eoi = hex('ffd9');
const gray2 = hex('ffd8fff7000b020001000401011100');
const gray16 = hex('ffd8fff7000b100001000701011100');
const multi2 = hex('ffd8fff7000e0200010004020911002a1100');
const lowIndices = [0, 3, 1, 2];
const lowMapped = [201, 234, 212, 223];
const highMapped = [201, 190, 132, 113, 124, 135, 146];

function mapSegment(entries, { kind = 2, tid = 7, width = 1 } = {}) {
  const header = Buffer.from([0xff, 0xf8, 0, 0, kind, tid, width]);
  header.writeUInt16BE(5 + entries.length, 2);
  return stream(header, Buffer.from(entries));
}

function grayScan({ component = 1, tid = 7, pt = 0, codes = 'a780' } = {}) {
  return stream(Buffer.from([0xff, 0xda, 0, 8, 1, component, tid, 0, 0, pt]), hex(codes));
}

const map = [201, 212, 223, 234];
const replacement = [39, 28, 17, 6];
const large = Buffer.from(Array.from({ length: 65536 }, (_, i) => (i * 11 + 201) % 256));
const first = mapSegment(large.subarray(0, 65530));
const rest = large.subarray(65530);
const last = mapSegment(rest, { kind: 3 });
const highScan = grayScan({ codes: 'a00423865002008000' });
const cases = [
  ['P2 mapped above MAXVAL', stream(gray2, mapSegment(map), grayScan(), eoi), lowMapped, [[7]], [2]],
  ['P16 continuation', stream(gray16, first, last, highScan, eoi), highMapped, [[7]], [2, 3]],
  ['P16 continuation with fill', stream(gray16, first, hex('ff'), last, highScan, eoi), highMapped, [[7]], [2, 3]],
  ['reuse across scans', stream(multi2, mapSegment(map), grayScan({ component: 9 }), grayScan({ component: 42 }), eoi),
    [...lowMapped, ...lowMapped], [[7], [7]], [2]],
  ['replace across scans', stream(multi2, mapSegment(map), grayScan({ component: 9 }), mapSegment(replacement), grayScan({ component: 42 }), eoi),
    [...lowMapped, 39, 6, 28, 17], [[7], [7]], [2, 2]],
  // One full joint run yields index zero in both components. Only ID 9 maps it.
  ['per-component selectors in ILV2', stream(hex('ffd8fff7000e0200010001020911002a1100'), mapSegment(map),
    hex('ffda000a0209072a0000020080ffd9')), [201, 0], [[7, 0]], [2]],
  // LSE1 supplies MAXVAL=2. The three-entry LSE2 occurs before the frame.
  ['pre-frame table with explicit MAXVAL', stream(hex('ffd8'), mapSegment([241, 37, 9]),
    hex('fff7000b020001000101011100fff8000d0100020000000000000000'),
    grayScan({ codes: '80' }), eoi), [241], [[7]], [2]],
  ['unreferenced two-byte table', stream(gray2, mapSegment([0, 1, 0, 2], { width: 2 }), grayScan({ tid: 0 }), eoi),
    lowIndices, [[]], [2]],
];
// Independent CharLS index and extracted-table witnesses for the two main formats.
assert.equal(sha256(cases[0][1]), 'fe78a55aece2854a06b9a28d088f6cfe8fc630e135759026e80508c887d13cfc');
assert.equal(sha256(cases[1][1]), '470f3b821aea0990b763f90f82599f677eb291290640c08413e90affc45a61af');
assert.equal(sha256(cases[4][1]), 'b9c8dae5ca1cec4ae01eeac2cfca55ad99495a04822a5142a62e24935c5a25f3');

const malformed = [
  ['external table required', stream(gray2, grayScan(), eoi), 'UnsupportedFeature'],
  ['unsupported opaque width', stream(gray2, mapSegment([0, 1, 0, 2, 0, 3, 0, 4], { width: 2 }), grayScan(), eoi), 'UnsupportedFeature'],
  ['nonzero Pt', stream(gray2, mapSegment(map), grayScan({ pt: 1 }), eoi), 'InvalidData'],
  ['too few entries', stream(gray2, mapSegment(map.slice(0, 3)), grayScan(), eoi), 'InvalidData'],
  ['too many entries', stream(gray2, mapSegment([...map, 0]), grayScan(), eoi), 'InvalidData'],
  ['missing continuation', stream(gray16, first, highScan, eoi), 'InvalidData'],
  ['orphan continuation', stream(gray16, last, highScan, eoi), 'InvalidData'],
  ['wrong continuation TID', stream(gray16, first, mapSegment(rest, { kind: 3, tid: 8 }), highScan, eoi), 'InvalidData'],
  ['wrong continuation Wt', stream(gray16, first, mapSegment(rest, { kind: 3, width: 2 }), highScan, eoi), 'InvalidData'],
  ['interrupted continuation', stream(gray16, first, hex('fffe0002'), last, highScan, eoi), 'InvalidData'],
  ['short initial segment', stream(gray2, mapSegment(map.slice(0, 2)), mapSegment(map.slice(2), { kind: 3 }), grayScan(), eoi), 'InvalidData'],
  ['truncated continuation', stream(gray16, first, last.subarray(0, -1)), 'Truncated'],
  ['late trailing byte', stream(cases[0][1], hex('20')), 'TrailingData'],
];

const definition = (entries, id = 7) => ({ id, entries: Uint8Array.from(entries) });
const mapping = (selectors, ...definitions) => ({ selectors, definitions });
const scan = (componentIds, mappings, interleave = 0) => ({ componentIds, mappings, interleave });

const preset16 = hex('fff8000d01ffff0012004301140040');
const customPreset16 = hex('fff8000d01fffb0012004301140040');
const indices16 = [0, 65535, 17, 65528, 65529, 65530, 65531];
const rg = { width: 4, height: 1, bits: 2, near: 0 };
const hg = { ...rg, width: 7, bits: 16 };
const mg = { ...rg, components: [9, 42] };
const encodeCases = [
  { name: 'CharLS P2', frame: { ...rg, scans: [scan([1], mapping([7], definition(map)))] },
    indices: lowIndices, expected: cases[0][1], reconstructed: lowMapped, liveCharls: true },
  { name: 'CharLS full P16 continued table', frame: { ...hg, scans: [scan([1], mapping([7], definition(large)))] },
    indices: indices16, expected: stream(gray16, preset16, first, last, highScan, eoi),
    reconstructed: highMapped, liveCharls: true },
  { name: 'HP custom MAXVAL 65531 continued table', frame: { ...hg, maxval: 65531,
    scans: [scan([1], mapping([7], definition(large.subarray(0, 65532))))] },
    indices: [0, 65531, 17, 65528, 65529, 65530, 65531],
    expected: stream(gray16, customPreset16, first, mapSegment(large.subarray(65530, 65532), { kind: 3 }),
      grayScan({ codes: 'a00423855002008000' }), eoi),
    reconstructed: [201, 146, 132, 113, 124, 135, 146] },
  { name: 'Independent baseline index scans with inherited table', frame: { ...mg,
    scans: [scan([9], mapping([7], definition(map))), scan([42], mapping([7]))] },
    indices: [...lowIndices, ...lowIndices], expected: cases[3][1], reconstructed: cases[3][2] },
  { name: 'Independent baseline index scans with table replaced', frame: { ...mg,
    scans: [scan([9], mapping([7], definition(map))), scan([42], mapping([7], definition(replacement)))] },
    indices: [...lowIndices, ...lowIndices], expected: cases[4][1], reconstructed: cases[4][2] },
  { name: 'Joint single-pixel run with a mapped component', frame: { ...mg, width: 1,
    scans: [scan([9, 42], mapping([7, 0], definition(map)), 2)] },
    indices: [0, 0], expected: cases[5][1], reconstructed: cases[5][2] },
  { name: 'Annex H indices with duplicate output bytes', frame: { ...rg, width: 3, height: 4,
    scans: [scan([1], mapping([5], definition([255, 89, 89, 0], 5)))] },
    indices: [0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 3],
    expected: hex('ffd8fff7000b020004000301011100fff80009020501ff595900ffda0008010105000000db95f0ffd9'),
    reconstructed: [255, 255, 89, 89, 89, 89, 89, 89, 0, 0, 0, 0], liveCharls: true },
];

assert.equal(sha256(encodeCases[2].expected), '9498c89b7c0c6b69cf57604b71e4a2773e98bd0feef9a0d396f24aeec25c1e86');

// CharLS Wasm 0.10 decodes indexed entropy. Use a spectral copy for single scans,
// neutralizing only Tmi and taking out the Wt=1 segments before the first SOS.
function indexStream(bytes) {
  const parts = [bytes.subarray(0, 2)];
  for (let offset = 2; offset < bytes.length;) {
    assert.equal(bytes[offset], 255);
    const marker = bytes[offset + 1];
    const end = offset + 2 + bytes.readUInt16BE(offset + 2);
    if (marker === 0xda) {
      const header = Buffer.from(bytes.subarray(offset, end));
      assert.equal(header[4], 1);
      header[6] = 0;
      return stream(...parts, header, bytes.subarray(end));
    }
    if (!(marker === 0xf8 && [2, 3].includes(bytes[offset + 4]))) {
      parts.push(bytes.subarray(offset, end));
    }
    offset = end;
  }
  throw new Error('no SOS found');
}

const oracle = options['with-oracle'] ? await (await import('./oracle.mjs')).createOracle() : null;
if (oracle) {
  const frame = { ...rg, width: 8, bits: 8, near: 3,
    scans: [scan([1], mapping([7], definition(large.subarray(0, 256))))] };
  const indices = [0, 3, 14, 31, 100, 199, 247, 255];
  const bare = Buffer.from(oracle.encode(indices, frame));
  const sos = bare.indexOf(hex('ffda'));
  assert.ok(sos > 0);
  const selected = Buffer.from(bare.subarray(sos));
  selected[6] = 7;
  const expected = stream(bare.subarray(0, sos), mapSegment(large.subarray(0, 256)), selected);
  const reconstructed = Array.from(oracle.decode(bare).pixels, (index) => large[index]);
  encodeCases.push({ name: 'CharLS NEAR=3 index reconstruction', frame, indices, expected, reconstructed, liveCharls: true });
}

function checkIndependentEntropy(coded, item) {
  if (!oracle || !item.liveCharls) return;
  const result = oracle.decode(indexStream(coded));
  const table = item.frame.scans[0].mappings.definitions[0].entries;
  assert.ok(result.pixels.every((value, i) => Math.abs(value - item.indices[i]) <= item.frame.near));
  assert.deepEqual(Array.from(result.pixels, (index) => table[index]), item.reconstructed, item.name);
}

function createNativeRunner(path, distro) {
  const binary = resolve(path);
  if (!distro) return { command: binary, prefix: [], nativePath: (file) => file };
  const prefix = ['--distribution', distro, '--exec'];
  const converted = spawnSync('wsl.exe', [...prefix, 'wslpath', '-a', '-u', binary], { encoding: 'utf8' });
  assert.equal(converted.status, 0, converted.stderr);
  function nativePath(file) {
    const convertedFile = spawnSync('wsl.exe', [...prefix, 'wslpath', '-a', '-u', file], { encoding: 'utf8' });
    assert.equal(convertedFile.status, 0, convertedFile.stderr);
    return convertedFile.stdout.trim();
  }
  return { command: 'wsl.exe', prefix: [...prefix, converted.stdout.trim()], nativePath };
}

function tableMarkers(structure) {
  return structure.markers.filter((marker) => marker.code === 0xf8 && [2, 3].includes(marker.detail)).map((marker) => marker.detail);
}

function assertStructure(structure, selectors, markers, label) {
  assert.deepEqual(structure.scans.map((scan) => scan.mappingSelectors ?? []), selectors, label);
  assert.deepEqual(tableMarkers(structure), markers, label);
}

const cores = await Promise.all(['js', 'wasm-gc'].map(async (name) => [name, await loadCore({ backend: name })]));
const chunks = [1, 7, 4096];
for (const [backend, core] of cores) {
  for (const [name, bytes, expected, selectors, markers] of cases) {
    for (const inputChunkSize of chunks) {
      const label = `${backend} ${name} at ${inputChunkSize} B`;
      const result = await decodePlanarImage(core, bytes, { inputChunkSize });
      assert.deepEqual([...result.samples], expected, label);
      assertStructure(result.structure, selectors, markers, label);
      const report = createVerificationReport({
        host: 'mapping-acceptance', status: 'passed', stages: { decode: 'passed' },
        frame: { ...result.frame, scans: result.scans },
      });
      assert.equal(report.frame.mapping, selectors.some((ids) => ids.some(Boolean)), label);
      if (report.frame.mapping) assert.equal(report.samples.errorBound, null, label);
    }
  }
  for (const [name, bytes, code] of malformed) {
    for (const inputChunkSize of [1, 4096]) {
      await assert.rejects(decodePlanarImage(core, bytes, { inputChunkSize }), { code }, `${backend} ${name}`);
    }
  }
  await assert.rejects(decodePlanarImage(core, cases[1][1], {
    inputChunkSize: 7, limits: { maxMetadataBytes: 65549 },
  }), { code: 'ResourceLimit' }, backend);
  const exactBudget = await decodePlanarImage(core, cases[1][1], { limits: { maxMetadataBytes: 65550 } });
  assert.deepEqual([...exactBudget.samples], highMapped, backend);
  for (const item of encodeCases) {
    for (const size of chunks) {
      const options = { inputChunkSize: size, outputChunkSize: size };
      const encoded = await encodeImage(core, item.frame, Uint16Array.from(item.indices), options);
      const coded = Buffer.from(encoded.bytes);
      assert.deepEqual(coded, item.expected, `${backend} encode ${item.name} at ${size}`);
      assert.deepEqual(encoded.scans.flatMap((s) => s.mappingSelectors ?? []),
        item.frame.scans.flatMap((s) => s.mappings.selectors), item.name);
      checkIndependentEntropy(coded, item);
      const decoded = await decodePlanarImage(core, coded, options);
      assert.deepEqual([...decoded.samples], item.reconstructed, item.name);
    }
  }
  const frame = encodeCases[0].frame;
  const inSamples = Uint16Array.from(lowIndices);
  const variant = (mappings) => ({ ...frame, scans: [scan([1], mappings)] });
  for (const bad of [
    variant(mapping([7])), variant(mapping([7], definition(map, 9))),
    variant(mapping([7], definition(map.slice(0, 3)))),
    variant(mapping([7], { id: 7, entries: [2, 5, -1, 9] })),
    variant(mapping([256], definition(map))), variant(mapping([7, 0], definition(map))),
    { ...frame, pointTransform: 1 },
  ]) {
    await assert.rejects(encodeImage(core, bad, inSamples), { code: 'InvalidArgument' }, backend);
  }
  await assert.rejects(encodeImage(core, frame, Uint16Array.of(4, 3, 1, 2)), { code: 'InvalidArgument' });
  await assert.rejects(encodeImage(core, frame, inSamples, { limits: { maxMetadataBytes: 10 } }), { code: 'ResourceLimit' });
  const caps = { limits: { maxMetadataBytes: 65565 } };
  await assert.rejects(encodeImage(core, encodeCases[1].frame, Uint16Array.from(indices16),
    { limits: { maxMetadataBytes: 65564 } }), { code: 'ResourceLimit' });
  assert.deepEqual(Buffer.from((await encodeImage(core, encodeCases[1].frame, Uint16Array.from(indices16), caps)).bytes),
    encodeCases[1].expected, backend);
  const mapped = await decodePlanarImage(core, cases[0][1]);
  await assert.rejects(encodeImage(core, mapped.frame, Uint16Array.from(lowIndices)), { code: 'UnsupportedFeature' });
  const { mappingSelectors, ...unmappedFrame } = mapped.frame;
  assert.deepEqual(mappingSelectors, [7]);
  await assert.rejects(encodeImage(core, { ...unmappedFrame, scans: mapped.scans }, Uint16Array.from(lowIndices)), { code: 'UnsupportedFeature' });
  const session = core.createDecoder({ inputChunkSize: 64 });
  session.stage(cases[0][1].subarray(0, -2));
  assert.equal(session.step().status, 'RowReady');
  assert.equal(session.step().status, 'NeedInput');
  assert.deepEqual(session.frame.mappingSelectors, [7]);
}

if (options['native-exe']) {
  const { command, prefix, nativePath } = createNativeRunner(options['native-exe'], options['native-wsl']);
  const dir = mkdtempSync(join(tmpdir(), 'moonjls-mapping-'));
  const input = join(dir, 'test.jls');
  const files = [];
  const launch = (args, bytes) => {
    writeFileSync(input, bytes);
    const fd = openSync(input, 'r');
    try {
      const result = spawnSync(command, [...prefix, ...args], { stdio: [fd, 'pipe', 'pipe'], timeout: 45_000 });
      if (result.error) throw result.error;
      return result;
    } finally {
      closeSync(fd);
    }
  };
  try {
    for (const [name, bytes, expected, selectors, markers] of cases) {
      for (const chunk of chunks) {
        const result = launch(['decode', '-', '-', 'raw32-le', String(chunk)], bytes);
        assert.equal(result.status, 0, `${name}: ${result.stderr}`);
        assert.equal(result.stdout.length, 4 * expected.length, name);
        assert.deepEqual(expected.map((_, i) => result.stdout.readUInt32LE(i * 4)), expected, name);
      }
      const inspection = launch(['inspect', '-', '7', '--json'], bytes);
      assert.equal(inspection.status, 0, name);
      assertStructure(JSON.parse(inspection.stdout), selectors, markers, name);
    }
    for (const item of encodeCases) {
      const { frame } = item;
      const flags = ['--comp-ids', (frame.components ?? [1]).join(','),
        '--mapping-selectors', frame.scans.flatMap((s) => s.mappings.selectors).join(',')];
      if (frame.scans[0].interleave) flags.push('--ilv', String(frame.scans[0].interleave));
      if (frame.maxval) flags.push('--maxval', String(frame.maxval));
      for (const [scanIndex, s] of frame.scans.entries()) {
        for (const { id, entries } of s.mappings.definitions) {
          const file = join(dir, `lut-${files.length}.bin`);
          files.push(file);
          writeFileSync(file, entries);
          flags.push('--scan-table', `${scanIndex},${id},${nativePath(file)}`);
        }
      }
      const raw = Buffer.alloc(item.indices.length * (frame.bits > 8 ? 2 : 1));
      for (const [i, value] of item.indices.entries()) {
        if (frame.bits > 8) raw.writeUInt16LE(value, 2 * i);
        else raw[i] = value;
      }
      for (const chunk of chunks) {
        const args = ['encode-planar', frame.width, frame.height, frame.bits, frame.components?.length ?? 1,
          frame.near, '-', '-', 'raw-le', chunk].map(String);
        const encoded = launch([...args, ...flags], raw);
        assert.equal(encoded.status, 0, encoded.stderr.toString());
        assert.deepEqual(encoded.stdout, item.expected, `Native encode ${item.name} at ${chunk}`);
        checkIndependentEntropy(encoded.stdout, item);
        const decoded = launch(['decode', '-', '-', 'raw32-le', String(chunk)], encoded.stdout);
        assert.equal(decoded.status, 0, decoded.stderr.toString());
        assert.deepEqual(item.reconstructed.map((_, i) => decoded.stdout.readUInt32LE(i * 4)), item.reconstructed, item.name);
      }
    }
    const pgm = launch(['decode', '-', '-', 'pgm', '1'], cases[0][1]);
    assert.equal(pgm.status, 0, pgm.stderr.toString());
    assert.deepEqual(pgm.stdout, stream(Buffer.from('P5\n4 1\n255\n'), Buffer.from(lowMapped)));
    for (const [name, bytes, code] of malformed) {
      const result = launch(name === 'unsupported opaque width'
        ? ['decode', '-', '-', 'raw32-le', '7']
        : ['verify', '-', '7', '--json'], bytes);
      assert.equal(result.status, 1, name);
      assert.equal(result.stdout.length, 0, name);
      assert.match(result.stderr.toString(), code === 'TrailingData' ? /trailing bytes after EOI/ : new RegExp(code), name);
    }
  } finally {
    rmSync(input, { force: true });
    for (const file of files) rmSync(file, { force: true });
    rmdirSync(dir);
  }
}

oracle?.close();
console.log(JSON.stringify({
  status: 'passed',
  backends: options['native-exe'] ? ['js', 'wasm-gc', 'native'] : ['js', 'wasm-gc'],
  chunks,
  cases: cases.map(([name, bytes, reconstructed]) => ({ name, sha256: sha256(bytes), reconstructed })),
  malformed: malformed.map(([name, bytes, code]) => ({ name, sha256: sha256(bytes), code })),
  mappingBudgetBytes: 65550,
  encodeBudgetIncludingLse1Bytes: 65565,
  encode: encodeCases.map(({ name, indices, expected, reconstructed, liveCharls }) => ({
    name, inputIndices: indices, sha256: sha256(expected), reconstructed,
    liveCharlsIndexedDecode: oracle && liveCharls ? 'passed' : 'not_used',
  })),
}));
