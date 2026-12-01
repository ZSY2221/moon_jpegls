import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  buildRasterSidecar, captureRasterRows, rasterExchangeReport,
  serializeRasterSidecar, validateRasterSidecar,
} from './raster-exchange.mjs';
import { lunarFixture } from './lunar.mjs';
import { finalizeRasterExport, prepareRasterCapture } from '../web/raster-export.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const file = (bytes) => ({ bytes: bytes.length, sha256: sha256(bytes) });
const codec = { bits: 12, maxval: 4095, near: 3, pointTransform: 0, mappingSelector: 0 };
const calibration = { scale: '-0.5', offset: '2', epsilon: '1.5', unit: 'count', source: 'user_declared' };
const pixels = Uint8Array.of(0, 0, 255, 15);
const header = new TextEncoder().encode('P5\n2 1\n4095\n');
const original = Uint8Array.of(...header, 0, 0, 15, 255);
const codestream = Uint8Array.of(255, 216, 255, 217);
const fields = {
  width: 2, height: 1, codec, calibration,
  original: { format: 'pgm', sampleBytes: 2, byteOrder: 'big', ...file(original) },
  codestream: file(codestream),
  reconstruction: file(pixels),
};

test('a sidecar records different byte layouts and fingerprints of the three files', () => {
  const built = buildRasterSidecar(fields);
  const serialized = serializeRasterSidecar(built);
  assert.deepEqual(validateRasterSidecar(JSON.parse(serialized)), built);
  assert.equal(built.original.byteOrder, 'big');
  assert.equal(built.raster.byteOrder, 'little');
  assert.equal(built.calibration.scale, '-0.5');
  assert.notEqual(built.original.sha256, built.reconstruction.sha256);
  assert.throws(() => buildRasterSidecar({ ...fields, calibration: { ...calibration, epsilon: 1.5 } }), /epsilon/u);
  assert.throws(() => buildRasterSidecar({ ...fields, codec: { ...codec, near: 256 } }), /NEAR/u);
  assert.throws(() => buildRasterSidecar({ ...fields, codec: { ...codec, pointTransform: 1 } }), /profile/u);
  assert.throws(() => buildRasterSidecar({ ...fields, codec: { ...codec, mappingSelector: 7 } }), /profile/u);
  assert.throws(() => buildRasterSidecar({ ...fields, original: { ...fields.original, byteOrder: 'little' } }), /representation/u);
  assert.throws(() => buildRasterSidecar({ ...fields, reconstruction: { ...fields.reconstruction, bytes: 3 } }), /geometry/u);
  assert.throws(() => validateRasterSidecar({ ...built, codestream: { ...built.codestream, sha256: 'unknown' } }), /SHA-256/u);
  assert.throws(() => validateRasterSidecar({
    ...built, codestream: { ...built.codestream, sha256: built.codestream.sha256 + '\n' },
  }), /SHA-256/u);
  assert.throws(() => buildRasterSidecar({ ...fields, calibration: { ...calibration, epsilon: '1.5\n' } }), /epsilon/u);
  assert.throws(() => buildRasterSidecar({ ...fields, calibration: { ...calibration, unit: 'unknown' } }), /unit/u);
});

test('NASA calibration requires the real pinned file identity and published parameters', () => {
  const nasaFields = {
    ...fields, width: lunarFixture.width, height: lunarFixture.height,
    codec: { ...codec, bits: 16, maxval: 65535 },
    calibration: { scale: '0.5', offset: '-10000', epsilon: '1.5', unit: 'm', source: 'nasa_fixture' },
    original: { ...fields.original, bytes: lunarFixture.pgmBytes, sha256: lunarFixture.pgmSha256 },
    reconstruction: { ...fields.reconstruction, bytes: lunarFixture.width * lunarFixture.height * 2 },
  };
  assert.equal(buildRasterSidecar(nasaFields).calibration.source, 'nasa_fixture');
  assert.throws(() => buildRasterSidecar({
    ...nasaFields, width: nasaFields.height, height: nasaFields.width,
  }), /pinned original/u);
  assert.throws(() => buildRasterSidecar({
    ...nasaFields, original: { ...nasaFields.original, sha256: 'a'.repeat(64) },
  }), /pinned original/u);
  assert.throws(() => buildRasterSidecar({
    ...nasaFields, calibration: { ...nasaFields.calibration, offset: '0' },
  }), /pinned original/u);
});

test('row capture is exact, sequential and bounded', () => {
  const capture = captureRasterRows(2, 1, 4095);
  assert.throws(() => capture.take(), /incomplete/u);
  assert.throws(() => capture.append(1, Uint16Array.of(0, 4095)), /row/u);
  assert.throws(() => capture.append(0, Uint16Array.of(0, 4096)), /MAXVAL/u);
  capture.append(0, Uint16Array.of(0, 4095));
  assert.deepEqual(capture.take(), pixels);
  assert.throws(() => capture.take(), /already/u);
  assert.throws(() => captureRasterRows(2048, 2048, 65535), /limit/u);
});

test('report uses exact MoonBit strings and requires all original samples to be compared', () => {
  const sidecar = buildRasterSidecar(fields);
  const budget = { ...calibration, maxval: 4095, near: 3, physicalError: (sample) => sample === 3 ? '1.5' : '0.5' };
  const sidecarSha256 = sha256(serializeRasterSidecar(sidecar));
  const report = rasterExchangeReport(sidecar, { sidecarSha256, budget, verifiedSamples: 2, maxSampleError: 1 });
  assert.equal(report.sidecar.sha256, sidecarSha256);
  assert.equal(report.physical.maxError, '0.5');
  assert.equal(report.physical.errorBound, '1.5');
  assert.throws(() => rasterExchangeReport(sidecar, { sidecarSha256, budget, verifiedSamples: 1, maxSampleError: 0 }), /complete/u);
  assert.throws(() => rasterExchangeReport(sidecar, { sidecarSha256, budget, verifiedSamples: 2, maxSampleError: 4 }), /observed/u);
});

const hash = async (value) => sha256(value instanceof Blob ? new Uint8Array(await value.arrayBuffer()) : value);
const createMockRun = () => {
  const job = {
    file: new Blob([original]), inputFormat: 'pgm', pointTransform: 0, sinkMode: 'buffered', outputBytes: codestream.length,
    pgmHeader: { width: 2, height: 1, bits: 12, maxval: 4095, sampleBytes: 2 },
    stages: { encode: 'passed', decode: 'passed', compare: 'passed' },
    abort: new AbortController(), verifiedSamples: 2, observedError: 1,
  };
  const mockCore = {
    createPhysicalBudget(maxval, scale, offset, epsilon) {
      return { maxval, scale, offset, epsilon, near: 3, physicalError: (sample) => sample === 3 ? '1.5' : '0.5' };
    },
  };
  job.rasterBudget = prepareRasterCapture(job, calibration, mockCore);
  job.rasterBudget.capture.append(0, Uint16Array.of(0, 4095));
  return job;
};
const strictResult = {
  jlsBytes: codestream.length,
  frame: { width: 2, height: 1, bits: 12, componentCount: 1 },
  structure: { scans: [{ near: 3, interleave: 0, pointTransform: 0, preset: { maxval: 4095 } }] },
};

test('workbench exporter links exact bytes only after all terminal stages', async () => {
  const job = createMockRun();
  const exported = await finalizeRasterExport(job, strictResult, new Blob([codestream]), hash);
  assert.equal(exported.report.sidecar.sha256, await hash(exported.blob));
  assert.deepEqual(JSON.parse(await exported.blob.text()), buildRasterSidecar(fields));
  const incomplete = createMockRun();
  incomplete.stages.decode = 'incomplete';
  await assert.rejects(finalizeRasterExport(incomplete, strictResult, new Blob([codestream]), hash), /complete/u);
});

test('workbench exporter stops hashing promptly after cancellation', async () => {
  const job = createMockRun();
  let calls = 0;
  await assert.rejects(finalizeRasterExport(job, strictResult, new Blob([codestream]), async (value) => {
    calls += 1;
    job.abort.abort();
    return hash(value);
  }), { name: 'AbortError' });
  assert.equal(calls, 1);
});
