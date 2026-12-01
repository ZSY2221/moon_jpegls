import {
  RASTER_EXCHANGE_LIMIT, buildRasterSidecar, captureRasterRows,
  rasterExchangeReport, serializeRasterSidecar, validatePhysicalUnit,
} from '../sdk/raster-exchange.mjs';

function requireExchange(condition, message) {
  if (!condition) throw new Error(message);
}

/** Call before opening the output sink. Pass exact user / pinned fixture strings. */
export function prepareRasterCapture(job, settings, core) {
  const header = job.pgmHeader;
  requireExchange(job.inputFormat === 'pgm' && header && job.pointTransform === 0,
    'Physical budget needs a single-component PGM with Pt=0');
  requireExchange(job.sinkMode === 'buffered',
    'The physical exchange needs buffered output to hash all archived files');
  requireExchange(job.file.size <= RASTER_EXCHANGE_LIMIT,
    'PGM exceeds the 4 MiB browser exchange limit');
  requireExchange(settings.source === 'nasa_fixture' || settings.source === 'user_declared',
    'Physical calibration needs a known source');
  const unit = validatePhysicalUnit(typeof settings.unit === 'string' ? settings.unit.trim() : settings.unit);
  const budget = core.createPhysicalBudget(header.maxval, settings.scale, settings.offset, settings.epsilon);
  return {
    budget, unit, source: settings.source,
    capture: captureRasterRows(header.width, header.height, header.maxval),
  };
}

/**
 * Call after strict EOF/sample comparison and sink close. hash accepts Blob or
 * Uint8Array and returns a lower-case whole-file SHA-256, or null if unavailable.
 */
export async function finalizeRasterExport(job, result, artifact, hash) {
  const { budget, unit, source, capture } = job.rasterBudget;
  const { frame, structure } = result;
  const signal = job.abort.signal;
  signal.throwIfAborted();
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
  requireExchange(artifact instanceof Blob && artifact.size > 0 && artifact.size <= RASTER_EXCHANGE_LIMIT,
    'JPEG-LS output is unavailable or exceeds the 4 MiB browser exchange limit');
  requireExchange(artifact.size === job.outputBytes && artifact.size === result.jlsBytes,
    'JPEG-LS download size disagrees with the verified stream');

  // Hash sequentially so at most one full input to Web Crypto is outstanding.
  const originalSha256 = job.pgm?.lunar?.pgmSha256 ?? await hash(job.file);
  signal.throwIfAborted();
  const codestreamSha256 = await hash(artifact);
  signal.throwIfAborted();
  requireExchange(originalSha256 && codestreamSha256, 'Whole-file SHA-256 is unavailable');

  const reconstructed = capture.take();
  const reconstructionSha256 = await hash(reconstructed);
  signal.throwIfAborted();
  requireExchange(reconstructionSha256, 'Reconstruction SHA-256 is unavailable');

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
      format: 'pgm', bytes: job.file.size, sha256: originalSha256,
      sampleBytes: originalSampleBytes, byteOrder: originalSampleBytes === 1 ? 'not_applicable' : 'big',
    },
    codestream: { bytes: artifact.size, sha256: codestreamSha256 },
    reconstruction: { bytes: reconstructed.byteLength, sha256: reconstructionSha256 },
  });
  const blob = new Blob([serializeRasterSidecar(sidecar)], { type: 'application/json' });
  const sidecarSha256 = await hash(blob);
  signal.throwIfAborted();
  requireExchange(sidecarSha256, 'Sidecar SHA-256 is unavailable');
  return {
    blob, originalSha256, codestreamSha256,
    report: rasterExchangeReport(sidecar, {
      sidecarSha256, budget, verifiedSamples: job.verifiedSamples, maxSampleError: job.observedError,
    }),
  };
}
