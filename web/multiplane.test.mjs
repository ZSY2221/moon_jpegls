import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { encodeStream, inspectStream, loadCore } from '../sdk/index.mjs';
import { makeMultiplaneSample, openMultiplaneSample } from './multiplane-sample.mjs';
import { loadMultiplaneInputs, openMultiplane } from './multiplane.mjs';

const output = process.env.MOONJLS_MULTIPLANE_NODE_OUTPUT;
const data = async (value) => value instanceof Blob ? Buffer.from(await value.arrayBuffer()) : value;
const sha = async (value) => createHash('sha256').update(await data(value)).digest('hex');

async function exerciseExchange(core, opened, chunkSize) {
  const job = { abort: new AbortController(), stages: { encode: 'passed', decode: 'passed', compare: 'passed' },
    componentStats: opened.entries.map(() => ({ verified: 0, maxError: 0 })) };
  const wire = [];
  const encoded = await encodeStream(core, { frame: opened.frame, read: opened.read,
    onBytes: (bytes) => wire.push(bytes), inputChunkSize: chunkSize, outputChunkSize: 21 });
  const artifact = new Blob(wire, { type: 'image/jls' });
  job.outputBytes = artifact.size;
  const decoded = await inspectStream(core, await data(artifact), { trailing: 'reject', inputChunkSize: 23,
    onRow(row, y, _frame, _stats, _preset, meta) {
      opened.append(y, row, meta);
      const source = opened.row(y, meta.componentIndex);
      const info = job.componentStats[meta.componentIndex];
      for (let i = 0; i < row.length; i++) info.maxError = Math.max(info.maxError, Math.abs(row[i] - source[i]));
      info.verified += row.length;
    } });
  const result = { ...decoded, jlsBytes: encoded.stats.outputProduced };
  const archive = await opened.finalize(job, result, artifact, sha);
  return { artifact, archive, sidecar: JSON.parse(await archive.blob.text()) };
}

const physical = Object.freeze({ source: 'user_declared', scale: '-0.25', offset: '12.500', epsilon: '0', unit: 'count' });
const geometry = Object.freeze({ width: 3, height: 2, bits: 12, maxval: 4095 });

function rawFile(name, samples, littleEndian) {
  const raw = new Uint8Array(samples.length * 2);
  const view = new DataView(raw.buffer);
  samples.forEach((sample, i) => view.setUint16(i * 2, sample, littleEndian));
  return new File([raw], name);
}

function pgmFile(name, { width, height, maxval }, raster) {
  return new File([`P5\n# test fixture\n${width} ${height}\n${maxval}\n`, raster], name);
}

function mixedInputs() {
  const values = [[16, 4095, 1, 1073, 28, 140], [2, 25, 256, 512, 89, 3000],
    [44, 501, 244, 1024, 1500, 99], [123, 1576, 29, 670, 901, 48]];
  const pgmRaster = new Uint8Array([0, 16, 15, 255, 0, 1, 4, 49, 0, 28, 0, 140]);
  const files = [pgmFile('原图 \"空间\".pgm', geometry, pgmRaster), rawFile('little.raw', values[1], true),
    rawFile('big.raw', values[2], false), rawFile('fourth.raw', values[3], true)];
  const formats = ['pgm', 'raw-u16le', 'raw-u16be', 'raw-u16le'];
  return { values, entries: [11, 4, 193, 29].map((id, index) => ({
    id, file: files[index], format: formats[index], name: '相同名称', physical: { ...physical },
  })) };
}

function losslessPlan(groups) {
  const scans = groups.map(([componentIds, interleave]) =>
    ({ componentIds, interleave, near: 0, pointTransform: 0, limitingComponentIds: componentIds }));
  return { id: 'test-plan', scans, components: scans.flatMap(({ componentIds }) => componentIds.map((id) =>
    ({ id, nearLimit: 0, actualNear: 0, physicalErrorBound: '0' }))) };
}

for (const backend of ['js', 'wasm-gc']) {
  test(`${backend} verifies and exports the exact mixed-scan demonstration`, async () => {
    const file = makeMultiplaneSample();
    const core = await loadCore({ backend });
    const opened = await openMultiplaneSample(file, core);
    const { artifact, archive, sidecar } = await exerciseExchange(core, opened, 1024);
    assert.deepEqual(sidecar.codec.sofOrder, [11, 4, 19]);
    assert.deepEqual(sidecar.codec.scans.map(({ near }) => near), [2, 0]);
    assert.deepEqual(sidecar.codec.sofOrder.map(id => sidecar.components[id].nearLimit), [2, 3, 0]);
    assert.deepEqual(sidecar.codec.sofOrder.map(id => sidecar.components[id].originalComparison.maxSampleError), [2, 2, 0]);
    assert.equal(sidecar.codestream.sha256, await sha(artifact));
    assert.equal(archive.report.sidecar.sha256, await sha(archive.blob));
    if (output) {
      const folder = join(output, backend);
      await mkdir(folder, { recursive: true });
      for (const { name, blob } of [...archive.files, { name: 'planes.jls', blob: artifact },
        { name: 'planes.raster.json', blob: archive.blob }]) {
        await writeFile(join(folder, name), await data(blob), { flag: 'wx' });
      }
    }
  });

  test(`${backend} imports PGM and both RAW byte orders with stable SOF identities`, async () => {
    const { entries, values } = mixedInputs();
    const core = await loadCore({ backend });
    const cases = [
      { order: [0, 1], groups: [[[4], 0], [[11], 0]], chunkSize: 1 },
      { order: [2, 1, 0], groups: [[[193, 4], 1], [[11], 0]], chunkSize: 7 },
      { order: [2, 0, 3, 1], groups: [[[193, 11, 29, 4], 2]], chunkSize: 4096 },
    ];
    for (const { order, groups, chunkSize } of cases) {
      const input = order.map((index) => entries[index]);
      const snapshot = await loadMultiplaneInputs(input, geometry);
      const plan = losslessPlan(groups);
      const opened = openMultiplane(snapshot, core, plan);
      assert.equal(snapshot.sourceSampleBytes, order.length * 12);
      assert.equal(snapshot.sourceBytes, input.reduce((total, entry) => total + entry.file.size, 0));
      assert.deepEqual(snapshot.entries.map(({ id }) => id), input.map(({ id }) => id));
      for (const [at, index] of order.entries()) {
        assert.deepEqual([...opened.row(0, at), ...opened.row(1, at)], values[index]);
      }
      const { artifact, archive, sidecar } = await exerciseExchange(core, opened, chunkSize);
      assert.deepEqual(sidecar.codec.sofOrder, input.map(({ id }) => id));
      assert.deepEqual(sidecar.codec.scans.map(({ componentIds, interleave }) => [componentIds, interleave]), groups);
      assert.equal(archive.report.inputSha256, snapshot.inputSha256);
      assert.equal(sidecar.codestream.sha256, await sha(artifact));
      for (const [index, { id, file, format }] of input.entries()) {
        const component = sidecar.components[id];
        assert.equal(component.original.sha256, await sha(file));
        assert.equal(component.original.format, format);
        assert.equal(component.originalComparison.verifiedSamples, 6);
        assert.equal(component.originalComparison.maxSampleError, 0);
        assert.equal(component.calibration.offset, physical.offset);
        assert.equal(archive.files[index].blob, file);
      }
    }
  });
}

test('rejects invalid identities, ambiguous layouts, incompatible geometry and truncated input before encoding', async () => {
  const { entries } = mixedInputs();
  const options = { ...geometry };
  await assert.rejects(loadMultiplaneInputs([entries[0]], options), /two to four/u);
  await assert.rejects(loadMultiplaneInputs([entries[0], entries[0]], options), /Duplicate component ID/u);
  await assert.rejects(loadMultiplaneInputs([entries[0], { ...entries[1], id: 256 }], options), /Component ID/u);
  await assert.rejects(loadMultiplaneInputs(entries), /Width/u);
  await assert.rejects(loadMultiplaneInputs([entries[0], { ...entries[1], format: 'raw-u16' }], options), /Unknown input format/u);
  await assert.rejects(loadMultiplaneInputs([entries[0], entries[1]], { ...options, width: 2 }), /PGM geometry/u);
  await assert.rejects(loadMultiplaneInputs([entries[0], entries[1]], { ...options, maxval: 3000 }), /PGM geometry/u);
  for (const bytes of [11, 13, 14]) {
    const file = new File([new Uint8Array(bytes)], 'wrong-size.raw');
    await assert.rejects(loadMultiplaneInputs([entries[0], { ...entries[1], file }], options), /RAW byte length/u);
  }
  const corrupt = rawFile('too-large.raw', [0, 3, 5, 6, 4096, 9], true);
  await assert.rejects(loadMultiplaneInputs([entries[0], { ...entries[1], file: corrupt }], options),
    /Component 4 sample 4 exceeds MAXVAL/u);
});

test('caps aggregate source and canonical bytes and freezes validated metadata in SOF order', async () => {
  const { entries } = mixedInputs();
  const excessive = new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'large.raw');
  await assert.rejects(loadMultiplaneInputs(entries.slice(1, 3).map((entry) => ({ ...entry, file: excessive })), geometry),
    /combined input files/u);
  const raster = new Uint8Array(1024 * 1025);
  const pgm = pgmFile('narrow-eight-bit.pgm', { width: 1024, height: 1025, maxval: 255 }, raster);
  await assert.rejects(loadMultiplaneInputs(entries.slice(0, 2).map((entry) => ({ ...entry, file: pgm, format: 'pgm' }))),
    /Canonical planes/u);

  const snapshot = await loadMultiplaneInputs(entries, geometry);
  const reordered = await loadMultiplaneInputs([...entries].reverse(), geometry);
  assert.notEqual(snapshot.inputSha256, reordered.inputSha256);
  entries[0].physical.epsilon = '8.0';
  entries[0].id = 80;
  assert.equal(snapshot.entries[0].physical.epsilon, '0');
  assert.equal(snapshot.entries[0].id, 11);
  assert.equal(snapshot.entries[0].original.sha256, await sha(snapshot.originals[0]));
});

test('infers geometry for PGM-only input and cancels an in-flight original read', async () => {
  const small = { width: 2, height: 2, maxval: 255 };
  const input = [7, 31].map((id) => ({
    id, name: `Plane ${id}`, physical, format: 'pgm',
    file: pgmFile(`c${id}.pgm`, small, Uint8Array.of(0, id, 90, 255)),
  }));
  const snapshot = await loadMultiplaneInputs(input);
  assert.deepEqual([snapshot.width, snapshot.height, snapshot.bits, snapshot.maxval], [2, 2, 8, 255]);
  assert.deepEqual(snapshot.entries.map(({ original }) => [original.sampleBytes, original.byteOrder]),
    [[1, 'not_applicable'], [1, 'not_applicable']]);

  let started;
  const reading = new Promise((resolve) => { started = resolve; });
  let release;
  const readingHeld = new Promise((resolve) => { release = resolve; });
  class DelayedFile extends File {
    async arrayBuffer() {
      started();
      await readingHeld;
      return super.arrayBuffer();
    }
  }
  const delayed = new DelayedFile([input[1].file], input[1].file.name);
  const controller = new AbortController();
  const loading = loadMultiplaneInputs([input[0], { ...input[1], file: delayed }], { signal: controller.signal });
  await reading;
  controller.abort();
  release();
  await assert.rejects(loading, { name: 'AbortError' });
});
