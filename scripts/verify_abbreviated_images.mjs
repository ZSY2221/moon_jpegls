import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { decodeStream, encodeImage, inspectStream, loadCore, loadTableStream } from '../sdk/index.mjs';
import { createOracle } from './oracle.mjs';

const { values } = parseArgs({ options: {
  'native-exe': { type: 'string' }, 'native-wsl': { type: 'string' },
  'charls-probe': { type: 'string' }, 'reference-only': { type: 'boolean' },
} });
const chunks = [1, 7, 4096];
const hex = text => Buffer.from(text, 'hex');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const soi = hex('ffd8');
const eoi = hex('ffd9');
const oracle = await createOracle();

function marker(code, payload) {
  const header = Buffer.from([255, code, 0, 0]);
  header.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([header, payload]);
}

function mapSegments({ id, entryBytes, entries }) {
  const quantum = Math.floor(65530 / entryBytes) * entryBytes;
  const result = [];
  for (let at = 0; at < entries.length; at += quantum) {
    result.push(marker(248, Buffer.concat([
      Buffer.of(at === 0 ? 2 : 3, id, entryBytes),
      entries.subarray(at, at + quantum),
    ])));
  }
  return result;
}

function tableStream(tables, rawPreset) {
  const head = [soi];
  if (rawPreset) {
    const buffer = Buffer.alloc(11);
    buffer[0] = 1;
    rawPreset.forEach((value, index) => buffer.writeUInt16BE(value, 1 + 2 * index));
    head.push(marker(248, buffer));
  }
  return Buffer.concat([...head, ...tables.flatMap(mapSegments), eoi]);
}

function scanCode(source, geometry, cid, tid) {
  const indexed = Buffer.from(oracle.encode(Uint16Array.from(source), geometry));
  assert.deepEqual([...oracle.decode(indexed).pixels], source);
  let scan = 2;
  while (indexed[scan + 1] !== 218) scan += 2 + indexed.readUInt16BE(scan + 2);
  const sos = Buffer.from(indexed.subarray(scan, -2));
  assert.deepEqual([...sos.subarray(0, 7)], [255, 218, 0, 8, 1, 1, 0]);
  sos[5] = cid;
  sos[6] = tid;
  return { soiAndFrame: indexed.subarray(0, scan), sos };
}

function lookup(table, indices) {
  if (!table || table.entryBytes === 1) {
    const raw = Buffer.alloc(indices.length * 4);
    indices.forEach((index, at) => raw.writeUInt32LE(table ? table.entries[index] : index, at * 4));
    return raw;
  }
  return Buffer.concat(indices.map(index =>
    table.entries.subarray(index * table.entryBytes, (index + 1) * table.entryBytes)));
}

const palette = { id: 5, entryBytes: 3, entries: hex('ffffffff000000ff000000ff') };
const simple = { id: 7, entryBytes: 1, entries: hex('c9d4dfea') };
const replacement = { ...simple, entries: hex('271c1106') };
const other = { ...replacement, id: 8 };
const opaque = { id: 255, entryBytes: 255, entries: Buffer.alloc(512 * 255) };
for (let index = 0; index < 512; index++) {
  for (let byte = 0; byte < opaque.entryBytes; byte++) {
    opaque.entries[index * opaque.entryBytes + byte] = (11 * index + 37 * byte + 201 + ((index >> 8) * 3)) & 255;
  }
}

const small = { width: 4, height: 1, bits: 2, near: 0 };
const smallIndices = [0, 3, 1, 2];
const annex = { width: 3, height: 4, bits: 2, near: 0 };
const annexIndices = [0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 3];
const annexFull = hex('ffd8fff7000b020004000301011100fff80011020503ffffffff000000ff000000ffffda0008010105000000db95f0ffd9');
assert.equal(hash(annexFull), 'fe257e0f93112d080f7ed158d6e7063d3d63c98ad21831a364b71531f4baacfc');

function oneScan(name, geometry, indices, table, rawPreset = null) {
  const { soiAndFrame, sos } = scanCode(indices, geometry, 1, table.id);
  const scope = tableStream([table], rawPreset);
  return {
    name,
    frame: { ...geometry, scans: [{ componentId: 1, mappings: { selectors: [table.id] } }] },
    indices,
    scope,
    wire: Buffer.concat([soiAndFrame, sos, eoi]),
    rows: Array.from({ length: geometry.height }, (_, y) => ({
      cid: 1, width: geometry.width, wt: table.entryBytes,
      expected: lookup(table, indices.slice(y * geometry.width, (y + 1) * geometry.width)),
    })),
    table,
    widths: [[table.entryBytes]], selectors: [[table.id]], segmentIds: [],
    liveFormat: 'abbreviated',
  };
}

const cases = [
  oneScan('external Wt1', small, smallIndices, simple),
  oneScan('external Annex H.4.5 palette', annex, annexIndices, palette),
  oneScan('external Wt255 continuation', { width: 6, height: 1, bits: 9, near: 0 },
    [0, 511, 17, 255, 256, 510], opaque),
  oneScan('C.4 preset does not override image SOI defaults', small, smallIndices, simple, [2, 0, 0, 0, 64]),
];
const [first, annexCase, opaqueCase] = cases;
assert.equal(hash(first.wire), 'bfd64659d5dbd97bd8a02887fcaf852e37f709f693879d6c02551575e3bd10e9');
assert.equal(hash(first.scope), '5dcfab9401aa8af07fe48a552751e276fe8a37219ce34bb0a8bd8ac47a6c16c5');
const hFrame = 15;
assert.deepEqual(Buffer.concat([annexCase.wire.subarray(0, hFrame), annexCase.scope.subarray(2, -2),
  annexCase.wire.subarray(hFrame)]), annexFull);
assert.deepEqual(mapSegments(opaque).map(seg => seg.readUInt16BE(2)), [65285, 65285]);
assert.equal(hash(Buffer.concat(opaqueCase.rows.map(row => row.expected))),
  '7fc73ed4ff358b8cafd209bb08d0d8bdd9565db809e9d6d30d9007d4edb893aa');

function twoScans(name, beforeFirst, beforeSecond, liveFormat) {
  const firstMap = beforeFirst ?? simple;
  const secondMap = beforeSecond ?? firstMap;
  const a = scanCode(smallIndices, small, 1, firstMap.id);
  const b = scanCode(smallIndices, small, 2, secondMap.id);
  const frame = {
    ...small, components: [1, 2],
    scans: [
      { componentId: 1, mappings: { selectors: [firstMap.id], definitions: beforeFirst ? [beforeFirst] : [] } },
      { componentId: 2, mappings: { selectors: [secondMap.id], definitions: beforeSecond ? [beforeSecond] : [] } },
    ],
  };
  const two = hex('ffd8fff7000e020001000402011100021100');
  return {
    name, frame, indices: [...smallIndices, ...smallIndices], scope: first.scope, table: simple,
    wire: Buffer.concat([two, ...(beforeFirst ? mapSegments(beforeFirst) : []), a.sos,
      ...(beforeSecond ? mapSegments(beforeSecond) : []), b.sos, eoi]),
    rows: [firstMap, secondMap].map((table, i) =>
      ({ cid: i + 1, width: small.width, wt: table.entryBytes, expected: lookup(table, smallIndices) })),
    widths: [[firstMap.entryBytes], [secondMap.entryBytes]], selectors: [[firstMap.id], [secondMap.id]],
    segmentIds: [beforeFirst, beforeSecond].filter(Boolean).map(() => 2),
    liveFormat, noExternalDependency: !!beforeFirst,
  };
}

const mixed = twoScans('external then distinct embedded', null, other, 'abbreviated');
const collision = twoScans('late same-TID shadow', null, replacement, 'interchange');
const early = twoScans('embedded same TID before first SOS', replacement, null, 'interchange');
cases.push(mixed, collision, early);
assert.equal(hash(mixed.wire), 'cff9a9c613169d8161beaa18ca979d0e69ce906c8396092142c037d0ebb11b7c');
assert.equal(hash(collision.wire), '91b6ac2454c39befa73257fa6b976cae3d1077e578f2479b3f6d87c4354e254e');
assert.equal(hash(early.wire), '14dcae5ea1c129377a6827cae4306cf316d2fe3cf6cd3904636c34456fbd5daa');

const base = Buffer.from(oracle.encode(Uint16Array.from(smallIndices), small));
const dqt = Buffer.concat([soi, marker(219, Buffer.of(0, ...Array(64).fill(1))), base.subarray(2)]);
const short = tableStream([{ ...simple, entries: simple.entries.subarray(0, 3) }]);
const withPointTransform = Buffer.from(first.wire);
withPointTransform[24] = 1;

function assertStructure(structure, item) {
  assert.deepEqual(structure.scans.map(scan => scan.mappingSelectors), item.selectors);
  assert.deepEqual(structure.scans.map(scan => scan.mappingEntryBytes), item.widths);
  assert.deepEqual(structure.markers.filter(mark => mark.code === 248 && [2, 3].includes(mark.detail))
    .map(mark => mark.detail), item.segmentIds);
}

function reader(bytes) {
  let at = 0;
  return size => {
    if (at === bytes.length) return null;
    const part = bytes.subarray(at, at + size);
    at += part.length;
    return part;
  };
}

for (const item of cases) assert.deepEqual([...oracle.decode(item.wire).pixels], item.indices, item.name);

if (!values['reference-only']) {
  const cores = await Promise.all(['js', 'wasm-gc'].map(backend => loadCore({ backend })));
  for (const core of cores) {
    for (const item of cases) {
      for (const chunk of chunks) {
        const tableContext = loadTableStream(core, item.scope, { inputChunkSize: chunk });
        const options = { inputChunkSize: chunk, outputChunkSize: chunk, tableContext };
        const encoded = await encodeImage(core, item.frame, Uint16Array.from(item.indices), options);
        assert.deepEqual(Buffer.from(encoded.bytes), item.wire, item.name);
        assert.deepEqual(encoded.scans.map(scan => scan.mappingEntryBytes), item.widths);
        assert.deepEqual([...oracle.decode(encoded.bytes).pixels], item.indices);
        const decoded = [];
        const result = await decodeStream(core, {
          ...options, sampleFormat: 'u32', allowOpaqueMapping: true, read: reader(item.wire),
          onRow(row, _index, _frame, stats, _preset, meta) {
            const expected = item.rows[decoded.length];
            assert.equal(meta.componentId, expected.cid);
            assert.equal(meta.width, expected.width);
            assert.equal(stats.outputQueueBytes, row.byteLength);
            if (expected.wt > 1) {
              assert.ok(row instanceof Uint8Array);
              assert.equal(meta.layout, 'opaque-planar');
              assert.equal(meta.sampleBytes, expected.wt);
              assert.equal(meta.byteStride, expected.width * expected.wt);
              decoded.push(Buffer.from(row));
            } else {
              assert.ok(row instanceof Uint32Array);
              decoded.push(lookup(null, row));
            }
          },
        });
        assert.equal(result.stats.outputProduced, item.indices.length);
        assert.equal(result.stats.outputQueueBytes, 0);
        assert.deepEqual(decoded, item.rows.map(row => row.expected), item.name);
        assertStructure(result.structure, item);
        assert.deepEqual(Buffer.from(tableContext.getTable(item.table.id).entries), item.table.entries);
      }
    }
    const tableContext = loadTableStream(core, first.scope);
    const shortContext = loadTableStream(core, short);
    const inspect = (wire, options = {}) => inspectStream(core, wire, { allowOpaqueMapping: true, ...options });
    await assert.rejects(inspect(first.wire), { code: 'UnsupportedFeature' });
    await assert.rejects(inspect(collision.wire), { code: 'UnsupportedFeature' });
    assertStructure((await inspect(early.wire)).structure, early);
    assert.equal((await inspect(base, { tableContext })).structure.scans[0].mappingSelectors, undefined);
    await assert.rejects(inspect(dqt, { tableContext }), error => error.code !== 'UnsupportedFeature' || !/external|mapping table/i.test(error.message));
    await assert.rejects(inspect(first.wire, { tableContext: shortContext }), { code: 'InvalidData' });
    await assert.rejects(inspect(withPointTransform, { tableContext }), { code: 'InvalidData' });
    await assert.rejects(inspect(Buffer.concat([first.wire, Buffer.of(32)]), { tableContext }), { code: 'TrailingData' });
    await assert.rejects(inspect(first.wire.subarray(0, -1), { tableContext }), { code: 'Truncated' });
    await assert.rejects(inspect(first.wire, { tableContext, limits: { maxMetadataBytes: 3 } }), { code: 'ResourceLimit' });
    await assert.rejects(encodeImage(core, first.frame, Uint16Array.from(first.indices)), { code: 'InvalidArgument' });
    await assert.rejects(encodeImage(core, first.frame, Uint16Array.from(first.indices), { tableContext: shortContext }),
      { code: 'InvalidArgument' });
    await assert.rejects(inspect(first.wire, { tableContext: loadTableStream(cores.find(other => other !== core), first.scope) }),
      { code: 'InvalidArgument' });
  }
}

const distro = values['native-wsl'];
const prefix = distro ? ['--distribution', distro, '--exec'] : [];
function nativePath(path) {
  if (!distro) return path;
  const converted = spawnSync('wsl.exe', [...prefix, 'wslpath', '-a', '-u', path], { encoding: 'utf8' });
  assert.equal(converted.status, 0, converted.stderr);
  return converted.stdout.trim();
}

function runner(binary) {
  const path = nativePath(resolve(binary));
  return args => {
    const strings = args.map(String);
    const result = spawnSync(distro ? 'wsl.exe' : path, distro ? [...prefix, path, ...strings] : strings, { timeout: 60000 });
    if (result.error) throw result.error;
    return result;
  };
}

function stdout(result) {
  assert.equal(result.status, 0, result.stderr.toString());
  return result.stdout;
}

let liveCandidates = 0;
if (values['native-exe'] || values['charls-probe']) {
  const native = values['native-exe'] && runner(values['native-exe']);
  const reference = values['charls-probe'] && runner(values['charls-probe']);
  const temp = mkdtempSync(join(tmpdir(), 'moonjls-c3-'));
  const paths = [];
  function file(name, bytes) {
    const path = join(temp, name);
    paths.push(path);
    writeFileSync(path, bytes);
    return nativePath(path);
  }
  try {
    for (const [i, item] of cases.entries()) {
      const scope = file('context-' + i + '.jls', item.scope);
      const wire = file('image-' + i + '.jls', item.wire);
      const { frame } = item;
      let candidate = item.wire;
      if (native) {
        const isWide = frame.bits > 8;
        const raw = Buffer.alloc((isWide ? 2 : 1) * item.indices.length);
        item.indices.forEach((n, j) => isWide ? raw.writeUInt16LE(n, 2 * j) : (raw[j] = n));
        const indexFile = file('indices-' + i + '.bin', raw);
        const flags = ['--mapping-selectors', frame.scans.flatMap(scan => scan.mappings.selectors).join(','), '--table-stream', scope];
        for (const [position, scan] of frame.scans.entries()) {
          for (const table of scan.mappings.definitions ?? []) {
            const data = file('table-' + i + '-' + position + '.bin', table.entries);
            flags.push('--scan-wide-table', [position, table.id, table.entryBytes, data].join(','));
          }
        }
        for (const chunk of chunks) {
          candidate = stdout(native(['encode-planar', frame.width, frame.height, frame.bits, frame.components?.length ?? 1,
            frame.near, indexFile, '-', 'raw-le', chunk, ...flags]));
          assert.deepEqual(candidate, item.wire, item.name);
          assert.deepEqual([...oracle.decode(candidate).pixels], item.indices, item.name);
          const actual = stdout(native(['decode', wire, '-', 'mapped-bytes', chunk, '--table-stream', scope]));
          assert.deepEqual(actual, Buffer.concat(item.rows.map(row => row.expected)), item.name);
        }
        assertStructure(JSON.parse(stdout(native(['inspect', wire, '7', '--json', '--table-stream', scope]))), item);
        if (item.noExternalDependency) {
          assertStructure(JSON.parse(stdout(native(['inspect', wire, '7', '--json']))), item);
        } else {
          const bad = native(['inspect', wire, '7', '--json']);
          assert.equal(bad.status, 1);
          assert.match(bad.stderr.toString(), /UnsupportedFeature/);
        }
      }
      if (reference) {
        const probe = JSON.parse(stdout(reference([native ? file('candidate-' + i + '.jls', candidate) : wire])));
        assert.deepEqual(probe.indices, item.indices);
        assert.deepEqual(probe.selectors, item.selectors.flat());
        assert.equal(probe.format, item.liveFormat);
        liveCandidates++;
      }
    }
  } finally {
    for (const path of paths) rmSync(path, { force: true });
    rmdirSync(temp);
  }
}

oracle.close();
console.log(JSON.stringify({
  status: 'passed',
  backends: values['reference-only'] ? [] : (values['native-exe'] ? ['js', 'wasm-gc', 'native'] : ['js', 'wasm-gc']),
  chunks,
  reference: {
    charlsWasm: '0.10.0 indices',
    charlsDevelopment: '36255a43fb95179d6466f61df2f604ae0b6a3d4d',
    liveCandidates: values['native-exe'] ? liveCandidates : 0,
    liveFixtureProbes: values['native-exe'] ? 0 : liveCandidates,
    hp: 'reference_unsupported',
    annexHReconstitutedSha256: hash(annexFull),
    duplicateTidBoundary: 'CharLS reports interchange when an external first use is followed by an embedded definition of the same TID.',
  },
  cases: cases.map(item => ({
    name: item.name, imageSha256: hash(item.wire), tableStreamSha256: hash(item.scope),
    deliveredSha256: hash(Buffer.concat(item.rows.map(row => row.expected))),
    samples: item.indices.length, selectors: item.selectors, entryBytes: item.widths,
  })),
}));
