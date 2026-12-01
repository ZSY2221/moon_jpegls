import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { cpus, freemem, platform, release, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: Object.fromEntries(['repository', 'output', 'cases', 'backends', 'chunks', 'warmup', 'repeats', 'batch']
    .map(name => [name, { type: 'string' }])),
});
assert.ok(values.output, 'provide a new --output receipt path');
const repository = resolve(values.repository ?? fileURLToPath(new URL('../..', import.meta.url)));
const output = resolve(values.output);
const warmup = Number(values.warmup ?? 2);
const repeats = Number(values.repeats ?? 5);
const batch = Number(values.batch ?? 24);
const chunks = (values.chunks ?? '7,4096').split(',').map(Number);
const backends = (values.backends ?? 'js,wasm-gc').split(',');
assert.ok(Number.isInteger(warmup) && warmup >= 0);
assert.ok(Number.isInteger(repeats) && repeats >= 1);
assert.ok(Number.isInteger(batch) && batch >= 1 && batch <= 128);
assert.ok(chunks.every(size => Number.isInteger(size) && size >= 1 && size <= 65536));
assert.ok(backends.every(backend => ['js', 'wasm-gc'].includes(backend)));
const selected = (values.cases ?? [
  'restart_fill_known_height_control', 'restart_fill_h16_dnl',
  'restart_fill_late_lse4', 'first_subsampled_component_restart_h24_dnl',
  'external_opaque_ri1_h32_dnl', 'extended_width_65536',
].join(',')).split(',');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const source = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' }).trim();
const sourceRevision = source();
const inputs = [
  'sdk/index.mjs', 'sdk/generated/core.mjs', 'sdk/generated/core.wasm',
  'scripts/m5-cross-feature-references.json', 'scripts/verify_extended_dimensions.mjs',
  'scripts/oracle.mjs',
];
function assertCleanInputs() {
  const status = execFileSync('git', ['status', '--porcelain', '--', 'core', 'cmd/bridge', 'sdk', ...inputs], {
    cwd: repository, encoding: 'utf8',
  }).trim();
  assert.equal(status, '', 'candidate core, bridge, SDK and fixtures must have no tracked differences');
}
async function fingerprints() {
  return Object.fromEntries(await Promise.all(inputs.map(async path => [path, hash(await readFile(join(repository, path)))])));
}
assertCleanInputs();
const artifactHashes = await fingerprints();
const sdk = await import(pathToFileURL(join(repository, 'sdk/index.mjs')).href);
const manifestFile = 'scripts/m5-cross-feature-references.json';
const manifest = JSON.parse(await readFile(join(repository, manifestFile), 'utf8'));

function manifestCase(id, wire, expectation, reference, scope) {
  const bytes = Buffer.from(wire, 'hex');
  const expected = expectation.withRedefinition ?? expectation;
  const table = scope ? Buffer.from(scope, 'hex') : null;
  const rowLayout = table ? 'opaque' : 'scalar';
  const rows = [];
  if (table) {
    const decoded = Buffer.from(expected.opaqueHex, 'hex');
    const stride = expected.width * expected.entryBytes;
    assert.equal(decoded.length, stride * expected.height);
    for (let index = 0; index < expected.height; index++) {
      rows.push({ component: 0, index, width: expected.width, data: decoded.subarray(index * stride, (index + 1) * stride) });
    }
  } else {
    for (const [component, plane] of expected.planes.entries()) {
      assert.equal(plane.length % expected.width, 0);
      for (let offset = 0; offset < plane.length; offset += expected.width) {
        rows.push({ component, index: offset / expected.width, width: expected.width,
          data: new Uint16Array(plane.slice(offset, offset + expected.width)) });
      }
    }
  }
  return { id, bytes, table, expected, rows, rowLayout, reference, origin: manifestFile,
    allowHeightRedefinition: Boolean(expectation.withRedefinition) };
}

const cases = [];
for (const id of selected) {
  if (id === 'extended_width_65536') {
    const { createOracle } = await import(pathToFileURL(join(repository, 'scripts/oracle.mjs')).href);
    const oracle = await createOracle();
    const width = 65536;
    const raw = Uint16Array.from({ length: width }, (_, i) => (i * 17 + (i >>> 5)) & 3);
    try {
      const frame = { width, height: 1, bits: 2, near: 0 };
      const bytes = Buffer.from(oracle.encode(raw, frame));
      const rebuild = oracle.decode(bytes);
      assert.deepEqual(rebuild.frame, frame);
      assert.deepEqual(rebuild.pixels, raw);
      const prior = JSON.parse(await readFile(join(repository, 'reports/part1-20261130/geometry-and-markers.json'), 'utf8'));
      const frozen = Object.values(prior).find(section => section?.cases?.some?.(item =>
        item.width === width && item.height === 1 && item.referenceSha256));
      const receipt = frozen?.cases.find(item => item.width === width && item.height === 1 && item.referenceSha256);
      assert.equal(hash(bytes), receipt?.referenceSha256 ?? '6e0485d0b9cb83db062ad259e6a7385268a3f393c1632e744a5013c7345d76f3');
      cases.push({
        id, bytes, expected: { width, height: 1, intervals: [[0, 0]], heightSource: 'LSE4' },
        rows: [{ component: 0, index: 0, width, data: raw }], rowLayout: 'scalar', table: null,
        limits: { maxWidth: 100000, maxHeight: 65535 }, single: true,
        reference: { outcome: 'decoded_live', tool: '@team-charls/charls-wasm 0.10.0', reconstructedSamples: raw.length },
        origin: 'scripts/verify_extended_dimensions.mjs, frozen geometry-and-markers receipt',
      });
    } finally {
      oracle.close();
    }
    continue;
  }
  const fixture = manifest.fixtures.find(item => item.id === id);
  assert.ok(fixture && !fixture.expectation.error, `unknown timed positive case ${id}`);
  const reference = {
    outcome: fixture.charlsWasm0100.outcome === 'decoded' ? 'archived_decoded' : 'reference_unsupported',
    tool: '@team-charls/charls-wasm 0.10.0',
    diagnostic: fixture.charlsWasm0100.diagnostic,
    sampleExpectation: 'Checked-in independently derived T.87 fixture',
  };
  const item = manifestCase(id, fixture.wire, fixture.expectation, reference, fixture.tableContext);
  assert.equal(hash(item.bytes), fixture.sha256, id);
  if (item.table) assert.equal(hash(item.table), fixture.tableContextSha256, id);
  cases.push(item);
}

function reader(bytes) {
  let offset = 0;
  let reads = 0;
  return {
    read(size) {
      reads++;
      if (offset === bytes.length) return null;
      const first = offset;
      offset = Math.min(offset + size, bytes.length);
      return bytes.subarray(first, offset);
    },
    get calls() { return reads; },
  };
}

function checkTerminal(result, item, rows) {
  const { expected, bytes } = item;
  assert.equal(rows, item.rows.length);
  assert.equal(result.frameInfo.width, expected.width);
  assert.equal(result.frameInfo.height, expected.height);
  assert.equal(result.stats.rows, rows);
  assert.equal(result.stats.outputProduced, item.rows.reduce((total, row) => total + row.width, 0));
  assert.equal(result.stats.inputConsumed, bytes.length);
  assert.equal(result.stats.inputQueueBytes, 0);
  assert.equal(result.stats.outputQueueBytes, 0);
  assert.equal(result.structure.eoiOffset, bytes.length - 2);
  assert.deepEqual(result.structure.scans.map(scan => [scan.restartInterval ?? 0, scan.restartCount ?? 0]), expected.intervals);
  if (expected.heightSource) {
    const code = expected.heightSource === 'DNL' ? 0xdc : 0xf8;
    assert.ok(result.structure.markers.some(marker => marker.code === code && (code !== 0xf8 || marker.detail === 4)));
  }
}

async function decode(core, item, chunk, tableContext, bytes = item.bytes) {
  const source = reader(bytes);
  let rows = 0;
  const result = await sdk.decodeStream(core, {
    inputChunkSize: chunk, tableContext, allowOpaqueMapping: Boolean(item.table),
    allowHeightRedefinition: item.allowHeightRedefinition, limits: item.limits,
    read: source.read,
    onRow(row, index, _frame, stats, _preset, metadata) {
      const expected = item.rows[rows++];
      assert.ok(expected, 'unexpected extra row');
      assert.equal(index, expected.index);
      assert.equal(metadata.componentIndex, expected.component);
      assert.equal(metadata.width, expected.width);
      assert.equal(stats.outputQueueBytes, row.byteLength);
      assert.equal(row.length, expected.data.length);
      if (item.rowLayout === 'opaque') {
        assert.ok(row instanceof Uint8Array);
        assert.equal(metadata.layout, 'opaque-planar');
        assert.equal(metadata.sampleBytes, item.expected.entryBytes);
        assert.equal(metadata.byteStride, row.byteLength);
      } else {
        assert.ok(row instanceof Uint16Array);
      }
      for (let i = 0; i < row.length; i++) {
        if (row[i] !== expected.data[i]) throw new Error(`${item.id}: mismatch at row ${index}, offset ${i}`);
      }
    },
  });
  checkTerminal(result, item, rows);
  return { ...result.stats, reads: source.calls };
}

function distribution(values) {
  const ordered = [...values].sort((a, b) => a - b);
  const center = ordered.length >> 1;
  const median = ordered.length % 2 ? ordered[center] : (ordered[center - 1] + ordered[center]) / 2;
  return { min: ordered[0], median, max: ordered.at(-1) };
}

async function measured(core, item, chunk, scope, images) {
  const times = [];
  const started = performance.now();
  for (let image = 0; image < images; image++) times.push(await decode(core, item, chunk, scope));
  const wallMs = performance.now() - started;
  const counters = [
    'inputConsumed', 'outputProduced', 'rows', 'coreWorkspaceBytes', 'bridgeBufferPeakBytes',
    'inputPeakBytes', 'outputPeakBytes', 'inputQueueBytes', 'outputQueueBytes',
    'firstRowInputConsumed', 'reads',
  ];
  return {
    images, batchWallMs: wallMs, wallPerImageMs: wallMs / images,
    firstRowMs: distribution(times.map(entry => entry.firstRowMs)),
    telemetry: Object.fromEntries(counters.map(name => [name, Math.max(...times.map(entry => entry[name]))])),
  };
}

const started = new Date().toISOString();
const report = {
  schema: 1, status: 'running', startedUtc: started, sourceRevision, artifactHashes,
  command: [process.execPath, ...process.argv.slice(1)], harnessSha256: hash(await readFile(fileURLToPath(import.meta.url))),
  environment: { node: process.version, v8: process.versions.v8, platform: platform(), release: release(),
    cpu: cpus()[0]?.model, logicalCpuCount: cpus().length, totalMemoryBytes: totalmem(),
    availableMemoryBytesAtStart: freemem() },
  protocol: { warmup, repeats, batch, chunks, backends,
    timing: 'Direct stream decode from preloaded input to checked row callbacks and strict EOF. C.4 load once outside wall timing; fixture creation, asset load and suffix check outside timing. No full-image host assembly.',
    counters: 'Buffer payload metrics from SDK; whole-process RSS is outside the per-case statistics.',
    caveat: 'Tiny cases measure stream setup and feature paths; throughput is not representative of a workload.',
    independentFixtureSource: manifest.source,
  },
  load: {}, records: [],
};

await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
async function save() {
  const scratch = output + '.tmp';
  await writeFile(scratch, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  await rename(scratch, output);
}

try {
  for (const backend of backends) {
    const core = await sdk.loadCore({ backend });
    report.load[backend] = { loadMs: core.loadMs };
    for (const item of cases) {
      for (const chunk of chunks) {
        const tableStart = performance.now();
        const tableContext = item.table ? sdk.loadTableStream(core, item.table, { inputChunkSize: chunk }) : undefined;
        const tableContextLoadMs = item.table ? performance.now() - tableStart : null;
        const trailing = Buffer.concat([item.bytes, Buffer.of(0x41)]);
        await assert.rejects(() => decode(core, item, chunk, tableContext, trailing), { code: 'TrailingData' });
        const images = item.single ? 1 : batch;
        const record = {
          backend, id: item.id, origin: item.origin, chunk,
          inputBytes: item.bytes.length, inputSha256: hash(item.bytes),
          tableContextSha256: item.table ? hash(item.table) : null,
          tableContextLoadMs, independentReference: item.reference, strictTrailing: 'passed',
          decodedWidth: item.expected.width, decodedHeight: item.expected.height, warmups: [], trials: [],
        };
        report.records.push(record);
        for (let i = 0; i < warmup; i++) record.warmups.push(await measured(core, item, chunk, tableContext, images));
        for (let i = 0; i < repeats; i++) record.trials.push(await measured(core, item, chunk, tableContext, images));
        record.wallPerImageMs = distribution(record.trials.map(trial => trial.wallPerImageMs));
        record.firstRowMedianMsPerBatch = distribution(record.trials.map(trial => trial.firstRowMs.median));
        await save();
      }
    }
  }
  assert.equal(source(), sourceRevision, 'candidate source revision changed during measurement');
  assertCleanInputs();
  assert.deepEqual(await fingerprints(), artifactHashes, 'runtime or fixture changed during measurement');
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = { message: error.message, stack: error.stack };
  throw error;
} finally {
  report.finishedUtc = new Date().toISOString();
  report.processLifetimePeakRssBytes = process.resourceUsage().maxRSS * 1024;
  await save();
}
console.log(JSON.stringify({ status: report.status, output, records: report.records.length }));
