import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { decodeImage, decodeStream, encodeImage, inspectStream, loadCore } from '../sdk/index.mjs';
import { createOracle } from './oracle.mjs';

const { values } = parseArgs({ options: {
  'native-exe': { type: 'string' }, 'native-wsl': { type: 'string' },
} });
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const hex = s => Buffer.from(s, 'hex');
const oracle = await createOracle();
const chunks = [1, 7, 4096];
const standard = hex('ffd8fff7000b020004000301011100fff80011020503ffffffff000000ff000000ffffda0008010105000000db95f0ffd9');

function generatedTable(wt, bits, id = 7) {
  const entries = Buffer.alloc((2 ** bits) * wt);
  for (let i = 0; i < 2 ** bits; i++) {
    for (let b = 0; b < wt; b++) {
      entries[i * wt + b] = (i * 11 + b * 37 + 201 + (i >> 8) * 3) & 255;
    }
  }
  return { id, entryBytes: wt, entries };
}

// Given an independently encoded index scan, add only the specified wire table bytes and SOS selectors.
function scanParts(bare, tables, selectors) {
  let offset = 2;
  while (bare[offset + 1] !== 0xda) offset += 2 + bare.readUInt16BE(offset + 2);
  const sos = Buffer.from(bare.subarray(offset, -2));
  for (const [i, id] of selectors.entries()) {
    assert.equal(sos[6 + i * 2], 0);
    sos[6 + i * 2] = id;
  }
  const segments = [];
  const markers = [];
  for (const { id, entryBytes: wt, entries } of tables) {
    const capacity = Math.floor(65530 / wt) * wt;
    for (let i = 0; i < entries.length; i += capacity) {
      const slice = entries.subarray(i, i + capacity);
      const marker = Buffer.from([255, 248, 0, 0, i ? 3 : 2, id, wt]);
      marker.writeUInt16BE(5 + slice.length, 2);
      segments.push(5 + slice.length);
      markers.push(marker, slice);
    }
  }
  return { header: bare.subarray(0, offset), sos, markers, segments };
}

const defaultPreset16 = hex('fff8000d01ffff0012004301140040');
const eoi = hex('ffd9');
const testCases = [];
for (const scenario of [
  { name: 'Annex H.4.5 Wt3', bits: 2, width: 3, height: 4, wt: 3, tid: 5,
    indices: [0,0,1,1,1,2,2,2,3,3,3,3], entries: hex('ffffffff000000ff000000ff') },
  { name: 'Wt2 duplicate table entries', bits: 2, wt: 2, tid: 7, indices: [0,3,1,2],
    entries: hex('00ff123412348001') },
  { name: 'P16 Wt2 across LSE3', bits: 16, wt: 2, tid: 17,
    indices: [0,65535,17,32764,32765,65529,65530] },
  { name: 'P16 Wt3 whole-entry LSE3', bits: 16, wt: 3, tid: 5,
    indices: [0,65535,17,21842,21843,43685,43686,65528,65529] },
  { name: 'P9 Wt255 whole-entry LSE3', bits: 9, wt: 255, tid: 255,
    indices: [0,511,17,255,256,510] },
  { name: 'P8 Wt3 with NEAR=3 indices', bits: 8, wt: 3, tid: 9, near: 3,
    indices: [0,3,14,31,100,199,247,255] },
]) {
  const { bits, wt, tid, indices, height = 1, width = indices.length, near = 0 } = scenario;
  const t = scenario.entries ? { id: tid, entryBytes: wt, entries: scenario.entries } : generatedTable(wt, bits, tid);
  const geometry = { width, height, bits, near };
  const frame = { ...geometry, scans: [{ componentId: 1, mappings: { selectors: [tid], definitions: [t] } }] };
  const bare = Buffer.from(oracle.encode(indices, geometry));
  const decodedIndices = Array.from(oracle.decode(bare).pixels);
  assert.ok(decodedIndices.every((value, i) => Math.abs(value - indices[i]) <= near));
  if (near > 0) assert.notDeepEqual(decodedIndices, indices);
  const { header, sos, markers, segments } = scanParts(bare, [t], [tid]);
  const canonical = Buffer.concat([header, ...markers, sos, eoi]);
  if (scenario.name.startsWith('Annex')) assert.deepEqual(canonical, standard);
  if (bits === 16) assert.equal(header.length, 15);
  const expected = Buffer.concat([header, bits === 16 ? defaultPreset16 : Buffer.alloc(0), ...markers, sos, eoi]);
  const rows = Array.from({ length: height }, (_, y) => ({
    componentId: 1, width, wt, bytes: Buffer.concat(decodedIndices.slice(y * width, (y + 1) * width)
      .map(i => t.entries.subarray(i * wt, (i + 1) * wt))),
  }));
  testCases.push({ name: scenario.name, frame, indices, decodedIndices, expected, canonical, rows, segments,
    tableHashes: [sha256(t.entries)], widths: [[wt]], live: true });
}

const table2 = generatedTable(2, 2, 7);
const table3 = generatedTable(3, 2, 7);
const table255 = generatedTable(255, 2, 255);
const small = { width: 4, height: 1, bits: 2, near: 0 };
const two = [0,3,1,2];
const independent = Buffer.from(oracle.encode(two, small));
const a = scanParts(independent, [table2], [7]);
const b = scanParts(independent, [table3], [7]);
b.sos[5] = 2;
const twoComponents = hex('ffd8fff7000e020001000402011100021100');
const rawLookup = (table, indices) => Buffer.concat(indices.map(i =>
  table.entries.subarray(i * table.entryBytes, (i + 1) * table.entryBytes)));
testCases.push({
  name: 'same TID replacement changes entry width', frame: { ...small, components: [1,2], scans: [
    { componentId: 1, mappings: { selectors: [7], definitions: [table2] } },
    { componentId: 2, mappings: { selectors: [7], definitions: [table3] } },
  ] }, indices: [...two, ...two],
  expected: Buffer.concat([twoComponents, ...a.markers, a.sos, ...b.markers, b.sos, eoi]),
  rows: [{ componentId: 1, width: 4, wt: 2, bytes: rawLookup(table2, two) },
    { componentId: 2, width: 4, wt: 3, bytes: rawLookup(table3, two) }],
  segments: [...a.segments, ...b.segments], tableHashes: [sha256(table2.entries), sha256(table3.entries)], widths: [[2],[3]], duplicateTidReferenceError: 37,
});

const geometry = { width: 2, height: 1, bits: 2, near: 0 };
const mixed = [0,3,2,1,2,3];
const mixedComponents = [1,2,3];
const mixedBase = Buffer.from(oracle.encode(mixed, { ...geometry, components: 3, interleave: 2 }));
const m = scanParts(mixedBase, [table2, table255], [7,255,0]);
testCases.push({
  name: 'ILV2 mixed Wt2 Wt255 and scalar', frame: { ...geometry, components: mixedComponents, scans: [
    { componentIds: mixedComponents, interleave: 2, mappings: { selectors: [7,255,0], definitions: [table2,table255] } },
  ] }, indices: mixed, nativeIndices: [0,1,3,2,2,3], expected: Buffer.concat([m.header, ...m.markers, m.sos, eoi]),
  rows: [{ componentId: 1, width: 2, wt: 2, bytes: rawLookup(table2, [0,1]) },
    { componentId: 2, width: 2, wt: 255, bytes: rawLookup(table255, [3,2]) },
    { componentId: 3, width: 2, wt: 0, bytes: hex('0200000003000000') }],
  segments: m.segments, tableHashes: [sha256(table2.entries), sha256(table255.entries)], widths: [[2,255,0]], live: true,
});

assert.equal(sha256(standard), 'fe257e0f93112d080f7ed158d6e7063d3d63c98ad21831a364b71531f4baacfc');
for (const [i, hash] of [
  [2,'54a00abb1f843852a3e35e69287bf180e4c81e04160ee0cd15e7995fda4fe24b'],
  [3,'0607a7ef92d3a1515732abc6121106703b49fb822cfd8a33d14acfcb31391352'],
  [4,'351dab10c0f95b9e9c4513cd8b9a38b9cd0c7d08c52e06690eb9635707d8d66c'],
]) assert.equal(sha256(testCases[i].canonical), hash);

function checkIndexed(candidate, item) {
  if (item.live) {
    assert.deepEqual(Array.from(oracle.decode(candidate).pixels), item.decodedIndices ?? item.indices, item.name);
  } else if (item.duplicateTidReferenceError) {
    assert.throws(() => oracle.decode(candidate), { code: item.duplicateTidReferenceError });
  }
}

function reportWidth(structure, item) {
  assert.deepEqual(structure.scans.map(s => s.mappingEntryBytes), item.widths);
  assert.deepEqual(structure.markers.filter(x => x.code === 248 && [2,3].includes(x.detail))
    .map(x => x.length - 2), item.segments);
}

function readChunks(bytes) {
  let at = 0;
  return size => {
    if (at === bytes.length) return null;
    const part = bytes.subarray(at, at + size);
    at += part.length;
    return part;
  };
}

function scalarBytes(row) {
  const bytes = Buffer.alloc(row.length * 4);
  row.forEach((value, i) => bytes.writeUInt32LE(value, i * 4));
  return bytes;
}

for (const backend of ['js','wasm-gc']) {
  const core = await loadCore({ backend });
  for (const item of testCases) {
    for (const chunk of chunks) {
      const opts = { inputChunkSize: chunk, outputChunkSize: chunk };
      const encoded = await encodeImage(core, item.frame, Uint16Array.from(item.indices), opts);
      assert.deepEqual(Buffer.from(encoded.bytes), item.expected, `${backend}/${item.name}/${chunk}`);
      assert.deepEqual(encoded.scans.map(s => s.mappingEntryBytes), item.widths);
      checkIndexed(encoded.bytes, item);
      const actual = [];
      const status = await decodeStream(core, {
        ...opts, allowOpaqueMapping: true, sampleFormat: 'u32', read: readChunks(item.expected),
        onRow(row, _index, _frame, stats, _preset, meta) {
          const expected = item.rows[actual.length];
          assert.equal(meta.componentId, expected.componentId);
          assert.equal(meta.width, expected.width);
          assert.equal(stats.outputQueueBytes, row.byteLength);
          if (expected.wt) {
            assert.ok(row instanceof Uint8Array);
            assert.equal(meta.layout, 'opaque-planar');
            assert.equal(meta.sampleBytes, expected.wt);
            assert.equal(meta.byteStride, expected.width * expected.wt);
            assert.equal(meta.endianness, 'table-order');
          } else {
            assert.ok(row instanceof Uint32Array);
            assert.equal(meta.layout, 'planar');
          }
          actual.push(expected.wt ? Buffer.from(row) : scalarBytes(row));
        },
      });
      assert.equal(status.stats.outputProduced, item.indices.length);
      assert.equal(status.stats.outputQueueBytes, 0);
      assert.deepEqual(actual, item.rows.map(r => r.bytes));
      reportWidth(status.structure, item);
    }
  }
  await assert.rejects(decodeImage(core, standard), { code: 'UnsupportedFeature' });
  await assert.rejects(decodeImage(core, standard, { allowOpaqueMapping: true }), { code: 'InvalidArgument' });
  const inspect = (bytes, options = {}) => inspectStream(core, bytes, { allowOpaqueMapping: true, ...options });
  await assert.rejects(inspect(Buffer.concat([standard, Buffer.of(0)])), { code: 'TrailingData' });
  await assert.rejects(inspect(standard.subarray(0, standard.length - 4)), { code: 'Truncated' });
  const badW = Buffer.from(standard);
  badW[21] = 5;
  await assert.rejects(inspect(badW), { code: 'InvalidData' });
  const item = testCases[3];
  const mismatchedContinuation = Buffer.from(item.expected);
  const continuation = 30 + item.segments[0] + 2;
  assert.deepEqual([...mismatchedContinuation.subarray(continuation, continuation + 2)], [255,248]);
  mismatchedContinuation[continuation + 6] = 1;
  await assert.rejects(inspect(mismatchedContinuation), { code: 'InvalidData' });
  const cap = item.segments.reduce((s,n) => s+n+2, 15);
  await assert.rejects(inspect(item.expected, { limits: { maxMetadataBytes: cap - 1 } }), { code: 'ResourceLimit' });
  reportWidth((await inspect(item.expected, { limits: { maxMetadataBytes: cap } })).structure, item);
  await assert.rejects(encodeImage(core, item.frame, Uint16Array.from(item.indices),
    { limits: { maxMetadataBytes: cap - 1 } }), { code: 'ResourceLimit' });
  const invalid = { ...item.frame, scans: [{ componentId: 1,
    mappings: { selectors: [7], definitions: [{ id: 7, entryBytes: 3, entries: [1,2,3,4] }] } }] };
  await assert.rejects(encodeImage(core, invalid, Uint16Array.from(item.indices)), { code: 'InvalidArgument' });
}

if (values['native-exe']) {
  const binary = resolve(values['native-exe']);
  const distro = values['native-wsl'];
  const prefix = distro ? ['--distribution',distro,'--exec'] : [];
  function nativePath(path) {
    if (!distro) return path;
    const result = spawnSync('wsl.exe', [...prefix,'wslpath','-a','-u',path], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  const command = distro ? 'wsl.exe' : binary;
  const baseArgs = distro ? [...prefix,nativePath(binary)] : [];
  function run(args, input) {
    const child = spawnSync(command, [...baseArgs, ...args.map(String)], { input, timeout: 90000 });
    if (child.error) throw child.error;
    assert.equal(child.status, 0, child.stderr.toString());
    return child.stdout;
  }
  const temp = mkdtempSync(join(tmpdir(), 'moonjls-opaque-mapping-'));
  const files = new Set();
  try {
    for (const item of testCases) {
      const { frame } = item;
      const indices = item.nativeIndices ?? item.indices;
      const wide = frame.bits > 8;
      const raw = Buffer.alloc(indices.length * (wide ? 2 : 1));
      indices.forEach((n,i) => wide ? raw.writeUInt16LE(n,2*i) : (raw[i]=n));
      const flags = ['--mapping-selectors', frame.scans.flatMap(s => s.mappings.selectors).join(',')];
      if (frame.scans[0].interleave) flags.push('--ilv', frame.scans[0].interleave);
      for (const [idx, s] of frame.scans.entries()) {
        for (const table of s.mappings.definitions) {
          const path = join(temp, `entries-${idx}-${table.id}.bin`);
          files.add(path);
          writeFileSync(path, table.entries);
          flags.push('--scan-wide-table', `${idx},${table.id},${table.entryBytes},${nativePath(path)}`);
        }
      }
      for (const chunk of chunks) {
        const coded = run(['encode-planar',frame.width,frame.height,frame.bits,frame.components?.length ?? 1,
          frame.near,'-','-','raw-le',chunk,...flags],raw);
        assert.deepEqual(coded,item.expected,item.name);
        checkIndexed(coded,item);
        assert.deepEqual(run(['decode','-','-','mapped-bytes',chunk],coded),Buffer.concat(item.rows.map(row=>row.bytes)));
      }
      reportWidth(JSON.parse(run(['inspect','-','7','--json'],item.expected)),item);
    }
  } finally {
    for (const file of files) rmSync(file, { force: true });
    rmdirSync(temp);
  }
}

oracle.close();
console.log(JSON.stringify({
  status: 'passed', backends: values['native-exe'] ? ['js','wasm-gc','native'] : ['js','wasm-gc'], chunks,
  cases: testCases.map(item => ({ name: item.name, encodedSha256: sha256(item.expected), segments: item.segments,
    tableHashes: item.tableHashes, reconstructedSha256: sha256(Buffer.concat(item.rows.map(row=>row.bytes))),
    samples: item.indices.length, near: item.frame.near,
    liveCharlsIndices: item.live ? 'passed' : 'reference_unsupported',
    ...(item.duplicateTidReferenceError ? { charlsError: item.duplicateTidReferenceError } : {}) })),
}));
