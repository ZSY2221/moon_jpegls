import { lunarErrorMeters, lunarFixture, lunarMetadataFor } from '../sdk/lunar.mjs';
import { codecMeasurements, createVerificationReport, reconstructionErrorBound } from '../sdk/verification-report.mjs';
import { hashBlobInWindows } from './byte-digest.mjs';

const hashLimit = 4 * 1024 * 1024;
const buildId = new URL('../', import.meta.url).pathname.match(/\/builds\/([a-f0-9]{64})\/$/)?.[1] ?? null;
let buildInfo;

export async function boundedSha256(data) {
  if (!data || (data.size ?? data.byteLength) > hashLimit || !globalThis.crypto?.subtle) return null;
  try {
    const digest = await crypto.subtle.digest('SHA-256', (data instanceof Blob ? await data.arrayBuffer() : data));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

export async function lunarIdentity(file) {
  if (file.size !== lunarFixture.pgmBytes) return null;
  try {
    return lunarMetadataFor({ sha256: await hashBlobInWindows(file), bytes: file.size, format: 'pgm' });
  } catch {
    return null;
  }
}

export function deployedBuild() {
  buildInfo ??= fetch(new URL('./build-info.json', import.meta.url), { cache: 'no-store' })
    .then((response) => response.ok ? response.json() : null)
    .then((build) => buildId && build?.buildId !== buildId ? null : build)
    .catch(() => null);
  return buildInfo;
}

export function finishWorkbenchReport(job, status, error = null) {
  job.status = status;
  job.reportError = error && { code: typeof error.code === 'string' ? error.code : error.name ?? 'Error', message: error.message };
  job.elapsed ??= job.started === undefined ? null : performance.now() - job.started;
  if (status === 'cancelled') {
    for (const stage of ['encode', 'decode', 'compare']) {
      if (job.stages[stage] === 'incomplete') job.stages[stage] = 'cancelled';
    }
  }
}

export async function workbenchReport(job) {
  const [inputSha, outputSha, build] = await Promise.all([
    job.planeInputSha ?? job.rasterExport?.originalSha256 ?? job.pgm?.lunar?.pgmSha256 ??
      (job.sinkMode === 'file' ? null : boundedSha256(job.file)),
    job.rasterExport?.codestreamSha256 ?? boundedSha256(job.artifact),
    deployedBuild(),
  ]);
  const inputFormat = job.inputFormat ?? (job.decodeOnly ? 'jls' : 'pgm');
  const lunar = lunarMetadataFor({ sha256: inputSha, bytes: job.file.size, format: inputFormat });
  const provenance = lunar ?? job.file.moonjlsMeta?.mappingInput ?? null;
  const outputRetained = job.status === 'passed' && job.sinkMode !== 'bounded';
  const planarBytes = { 'planar-u16le': 2, 'planar-u32le': 4 }[job.outputFormat];
  const firstScan = job.structure?.scans?.[0] ?? job.frame;
  const physical = lunar && firstScan ? {
    unit: 'm',
    quantity: 'codec_added_elevation_error',
    errorBound: lunarErrorMeters(reconstructionErrorBound(firstScan.near, firstScan.pointTransform)),
    maxError: job.observedError === undefined ? null : lunarErrorMeters(job.observedError),
  } : null;
  const report = createVerificationReport({
    runId: job.runId,
    host: 'workbench',
    backend: job.backend,
    status: job.status,
    error: job.reportError,
    source: build?.source ?? null,
    artifact: build?.artifacts?.[job.backend] ?? null,
    input: { name: job.file.name, format: inputFormat, bytes: job.file.size, sha256: inputSha, provenance },
    output: {
      name: job.fileOutputName ?? job.outputName, format: job.outputFormat ?? (job.decodeOnly ? 'pgm' : 'jls'), bytes: job.outputBytes ?? null,
      sha256: outputSha, retained: outputRetained, complete: outputRetained,
      ...(planarBytes ? { layout: 'planar', sampleBytes: planarBytes, endianness: 'little' } : {}),
    },
    frame: job.frame && { ...job.frame, scans: job.structure?.scans ?? job.frame.scans },
    preset: job.preset,
    stages: job.stages,
    samples: { verified: job.verifiedSamples, maxError: job.observedError, codedMaxError: job.observedCodedError },
    physical,
    timing: {
      elapsedMs: job.elapsed,
      boundary: 'From sink open to successful close or failure/cancellation. Includes Worker load and host callbacks. Excludes preflight, host PPM planar conversion, and report hashing.',
    },
    memory: {
      encode: codecMeasurements(job.encodedStats, 'worker'), decode: codecMeasurements(job.stats, 'worker'),
      host: {
        sink: job.sinkMode,
        retainedOutputBytes: job.artifact?.size ?? (job.sinkMode === 'buffered' ? null : 0),
        hostConversionBufferBytes: job.hostConversionBufferBytes ?? 0,
        previewBufferBytes: job.previewBufferBytes ?? 0,
      },
    },
    stream: {
      rowsDecoded: job.stats?.rows ?? null,
      rowsDelivered: job.rowsDelivered,
      provisionalRows: job.status === 'passed' ? 0 : job.rowsDelivered,
      firstRowMs: job.stats?.firstRowMs,
      firstRowInputConsumed: job.stats?.firstRowInputConsumed,
      trailingPolicy: 'reject',
      strictEoi: job.stages.decode === 'not_run' ? null : job.stages.decode === 'passed',
      acknowledgedEvents: job.acknowledgedEvents ?? null,
      peakHostAckMs: job.peakHostAckMs ?? null,
    },
    limits: { maxWidth: 65535, maxHeight: 65535, maxPixels: 100_000_000, maxMetadataBytes: 1_048_576,
      inputChunkSize: job.settings.inputChunkSize, outputChunkSize: job.settings.outputChunkSize },
  });
  report.assetBinding = {
    status: buildId ? (build ? 'version_pinned' : 'metadata_unavailable') : 'unversioned',
    buildId,
    integrity: 'not_run',
  };
  if (job.tableFile) {
    report.externalTable = {
      name: job.tableFile.name, bytes: job.tableFile.size,
      sha256: await boundedSha256(job.tableFile),
      loaded: job.tableState === 'tableLoaded',
    };
  }
  if (job.opaque) report.output.opaqueEntries = job.opaque;
  if (job.rasterExport) {
    report.rasterExchange = job.rasterExport.report;
    report.rasterExchange.hostCaptureBytes = job.rasterCaptureBytes;
    if (job.rasterBudget?.fileOutput) {
      report.rasterExchange.hashScope = 'incremental PGM reads, accepted JLS writes, and canonical U16LE rows';
      report.rasterExchange.savedFileReadback = 'not_run';
    }
  }
  if (job.componentStats?.length > 1) {
    report.samples.components = job.componentStats.map(({ absoluteError, ...component }) => ({
      ...component,
      meanAbsoluteError: component.verified ? absoluteError / component.verified : null,
      unverified: component.total - component.verified,
    }));
  }
  if (job.planePlan) report.planePlan = job.planePlan;
  if (job.planeComparison) report.planeComparison = job.planeComparison;
  return report;
}
