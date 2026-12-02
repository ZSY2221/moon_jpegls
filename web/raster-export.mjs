import {
  RASTER_EXCHANGE_LIMIT, RASTER_FILE_EXCHANGE_LIMIT, buildRasterSidecar, captureRasterRows,
  rasterExchangeReport, serializeRasterSidecar, validatePhysicalUnit,
} from '../sdk/raster-exchange.mjs';
import { createByteDigest } from './byte-digest.mjs';

function requireExchange(condition, message) {
  if (!condition) throw new Error(message);
}

export function checkRasterProfile(job) {
  const header = job.pgmHeader;
  requireExchange(job.inputFormat === 'pgm' && header && job.pointTransform === 0,
    'Physical budget needs a single-component PGM with Pt=0');
  const fileOutput = job.sinkMode === 'file';
  requireExchange(fileOutput || job.sinkMode === 'buffered', 'Physical exchange requires a retained codestream');
  const limit = fileOutput ? RASTER_FILE_EXCHANGE_LIMIT : RASTER_EXCHANGE_LIMIT;
  requireExchange(job.file.size <= limit && header.width * header.height * 2 <= limit,
    `PGM or canonical reconstruction exceeds the ${limit / 1024 ** 2} MiB exchange limit`);
  return limit;
}

function streamCapture(header) {
  const source = createByteDigest();
  const wire = createByteDigest();
  const reconstruction = createByteDigest();
  const window = new Uint8Array(header.width * 2);
  const view = new DataView(window.buffer);
  let nextRow = 0;
  return {
    byteLength: window.byteLength,
    source,
    wire,
    append(index, samples) {
      requireExchange(index === nextRow && index < header.height && samples.length === header.width,
        'Unexpected reconstructed row during file exchange');
      for (let x = 0; x < header.width; x++) {
        requireExchange(samples[x] <= header.maxval, 'Reconstructed sample exceeds MAXVAL');
        view.setUint16(x * 2, samples[x], true);
      }
      reconstruction.update(window);
      nextRow++;
    },
    finish(sourceBytes, wireBytes) {
      requireExchange(source.bytes === sourceBytes && wire.bytes === wireBytes && wireBytes > 0 &&
        nextRow === header.height && reconstruction.bytes === header.count * 2, 'File exchange byte count is incomplete');
      return { original: source.finish(), codestream: wire.finish(), reconstruction: reconstruction.finish() };
    },
  };
}

/** Pass exact user or pinned fixture decimal strings. */
export function prepareRasterCapture(job, settings, core) {
  const limit = checkRasterProfile(job);
  const header = job.pgmHeader;
  const fileOutput = job.sinkMode === 'file';
  requireExchange(settings.source === 'nasa_fixture' || settings.source === 'user_declared',
    'Physical calibration needs a known source');
  const unit = validatePhysicalUnit(typeof settings.unit === 'string' ? settings.unit.trim() : settings.unit);
  const budget = core.createPhysicalBudget(header.maxval, settings.scale, settings.offset, settings.epsilon);
  return {
    budget, unit, source: settings.source, fileOutput, limit,
    capture: fileOutput ? streamCapture(header) : captureRasterRows(header.width, header.height, header.maxval),
  };
}

function checkedScan(job, result) {
  const { budget } = job.rasterBudget;
  const { frame, structure } = result;
  job.abort.signal.throwIfAborted();
  requireExchange(['encode', 'decode', 'compare'].every((stage) => job.stages[stage] === 'passed'),
    'Physical exchange needs complete encoding, decoding, and integer comparison');
  const scans = structure?.scans;
  const scan = scans?.[0];
  requireExchange(frame && scans?.length === 1 && (frame.componentCount ?? frame.components?.length ?? 1) === 1 &&
    scan.interleave === 0 && scan.pointTransform === 0 && !scan.mappingSelectors?.some((id) => id !== 0),
  'The decoded stream is outside the physical exchange profile');
  requireExchange(frame.width === job.pgmHeader.width && frame.height === job.pgmHeader.height &&
    frame.bits === job.pgmHeader.bits && scan.preset?.maxval === job.pgmHeader.maxval && scan.near === budget.near,
  'The decoded raster geometry or parameters disagree with the input and budget');
  return scan;
}

/** Verify counts before closing the writable file. No sidecar is generated yet. */
export function sealRasterFile(job, result) {
  checkedScan(job, result);
  requireExchange(job.encodedStats?.inputConsumed === job.pgmHeader.count && job.outputBytes === result.jlsBytes,
    'Accepted file bytes disagree with the verified input or codestream');
  return job.rasterBudget.capture.finish(job.file.size, job.outputBytes);
}

/** Called after strict comparison and successful sink close. */
export async function finalizeRasterExport(job, result, artifact, hash, sealed) {
  const { budget, unit, source, capture, fileOutput } = job.rasterBudget;
  const scan = checkedScan(job, result);
  const signal = job.abort.signal;
  const frame = result.frame;
  let fingerprints = sealed;
  if (!fileOutput) {
    requireExchange(artifact instanceof Blob && artifact.size > 0 && artifact.size <= RASTER_EXCHANGE_LIMIT,
      'JPEG-LS output is unavailable or exceeds the 4 MiB browser exchange limit');
    requireExchange(artifact.size === job.outputBytes && artifact.size === result.jlsBytes,
      'JPEG-LS download size disagrees with the verified stream');
    const fingerprint = async (file) => {
      const sha256 = await hash(file);
      signal.throwIfAborted();
      requireExchange(sha256, 'Whole-file SHA-256 is unavailable');
      return { bytes: file.size ?? file.byteLength, sha256 };
    };
    fingerprints = {
      original: job.pgm?.lunar?.pgmSha256 ? { sha256: job.pgm.lunar.pgmSha256, bytes: job.file.size }
        : await fingerprint(job.file),
      codestream: await fingerprint(artifact),
      reconstruction: await fingerprint(capture.take()),
    };
  }
  requireExchange(fingerprints, 'The writable output was not verified');

  const originalSampleBytes = job.pgmHeader.sampleBytes;
  const sidecar = buildRasterSidecar({
    width: frame.width,
    height: frame.height,
    codec: {
      bits: frame.bits, maxval: scan.preset.maxval, near: scan.near,
      pointTransform: scan.pointTransform, mappingSelector: 0,
    },
    calibration: { scale: budget.scale, offset: budget.offset, epsilon: budget.epsilon, unit, source },
    original: {
      format: 'pgm', ...fingerprints.original,
      sampleBytes: originalSampleBytes, byteOrder: originalSampleBytes === 1 ? 'not_applicable' : 'big',
    },
    codestream: fingerprints.codestream,
    reconstruction: fingerprints.reconstruction,
  }, { fileOutput });
  const content = serializeRasterSidecar(sidecar, { fileOutput });
  const blob = new Blob([content], { type: 'application/json' });
  let sidecarSha256;
  if (fileOutput) {
    const digest = createByteDigest();
    digest.update(new TextEncoder().encode(content));
    sidecarSha256 = digest.finish().sha256;
  } else {
    sidecarSha256 = await hash(blob);
  }
  signal.throwIfAborted();
  requireExchange(sidecarSha256, 'Sidecar SHA-256 is unavailable');
  return {
    blob, originalSha256: fingerprints.original.sha256, codestreamSha256: fingerprints.codestream.sha256,
    report: rasterExchangeReport(sidecar, {
      sidecarSha256, budget, verifiedSamples: job.verifiedSamples, maxSampleError: job.observedError, fileOutput,
    }),
  };
}
