import { RASTER_EXCHANGE_LIMIT } from '../sdk/raster-exchange.mjs';

const width = 80;
const height = 54;
const bits = 12;
const maxval = (1 << bits) - 1;
const planeSamples = width * height;
const planeBytes = planeSamples * 2;
const sensors = [
  { id: 11, name: 'Temperature', scale: '-0.25', offset: '275', unit: 'K', epsilon: '0.74999999999999' },
  { id: 4, name: 'Height', scale: '0.5', offset: '-100', unit: 'm', epsilon: '1.50' },
  { id: 19, name: 'Count', scale: '1.5', offset: '0', unit: 'count', epsilon: '0' },
];
const groups = [[11, 4], [19]];
const reference = { status: 'not_run' };

function check(valid, message) {
  if (!valid) throw new Error(message);
}

function bytesForPlane(samples) {
  const data = new Uint8Array(samples.length * 2);
  const storage = new DataView(data.buffer);
  for (let i = 0; i < samples.length; i++) storage.setUint16(2 * i, samples[i], true);
  return data;
}

export function makeMultiplaneSample() {
  const samples = sensors.map(({ id }, component) => Uint16Array.from({ length: planeSamples }, (_, i) => {
    const x = i % width;
    const y = Math.floor(i / width);
    return (29 * x + 23 * y + 7 * ((x ^ (y + id)) & 31) + component * 1051) & maxval;
  }));
  const originals = samples.map((plane, index) => new File([bytesForPlane(plane)],
    `synthetic-component-${sensors[index].id}.u16le`, { type: 'application/octet-stream' }));
  const file = new File(originals, 'synthetic-sensor-planes.raw', { type: 'application/octet-stream' });
  file.moonjlsMeta = { multiBudgetSource: { samples, originals }, channelRoles: sensors.map(({ id }) => `ID ${id}`),
    composite: false };
  return file;
}

export function openMultiplaneSample(file, core) {
  const { samples, originals } = file.moonjlsMeta.multiBudgetSource;
  const entries = sensors.map(({ id, name, ...physical }) => ({ id, name, physical: { ...physical, source: 'user_declared' },
    budget: core.createPhysicalBudget(maxval, physical.scale, physical.offset, physical.epsilon) }));
  const byId = new Map(entries.map((entry, index) => [entry.id, index]));
  const scans = groups.map((componentIds, index) => ({ componentIds, interleave: index ? 0 : 2, pointTransform: 0,
    near: Math.min(...componentIds.map(id => entries[byId.get(id)].budget.near)) }));
  const frame = { width, height, bits, maxval, components: sensors.map(({ id }) => ({ id })), scans };
  const packed = new Uint16Array(samples.length * planeSamples);
  for (let x = 0; x < planeSamples; x++) {
    packed[x * 2] = samples[0][x];
    packed[x * 2 + 1] = samples[1][x];
  }
  packed.set(samples[2], planeSamples * 2);
  const canonical = new Uint8Array(packed.byteLength);
  const storage = new DataView(canonical.buffer);
  const nextRow = samples.map(() => 0);
  let offset = 0;
  for (const scan of scans) {
    const limiting = scan.componentIds.filter(id => entries[byId.get(id)].budget.near === scan.near);
    for (const id of scan.componentIds) Object.assign(entries[byId.get(id)], { near: scan.near, limiting });
  }
  return {
    entries, frame, originals,
    hostConversionBufferBytes: packed.byteLength,
    captureBytes: canonical.byteLength,
    read(capacity) {
      if (offset === packed.length) return null;
      const next = Math.min(offset + capacity, packed.length);
      const part = packed.slice(offset, next);
      offset = next;
      return part;
    },
    row(y, component) { return samples[component].subarray(y * width, (y + 1) * width); },
    append(y, row, meta) {
      const c = byId.get(meta.componentId);
      check(c !== undefined && meta.componentIndex === c && y === nextRow[c] && y < height &&
        row.length === width && entries[c].near === meta.near && meta.pointTransform === 0,
      'Unexpected component or reconstructed row in multicomponent exchange');
      for (let x = 0; x < width; x++) storage.setUint16(2 * ((c * height + y) * width + x), row[x], true);
      nextRow[c]++;
    },
    closeReference() {},
    async finalize(job, result, artifact, hash) {
      const signal = job.abort.signal;
      const scansRead = result.structure?.scans;
      const decoded = result.frame;
      check(decoded?.width === width && decoded.height === height && decoded.bits === bits &&
        decoded.components?.length === entries.length && decoded.components.every((part, index) =>
          part.id === entries[index].id && (part.hSampling ?? 1) === 1 && (part.vSampling ?? 1) === 1) &&
        nextRow.every(y => y === height) && ['encode', 'decode', 'compare'].every(stage => job.stages[stage] === 'passed'),
      'Incomplete multicomponent verification or different frame');
      check(scansRead?.length === scans.length && scansRead.every((scan, index) => {
        const expected = scans[index];
        return scan.componentIds.length === expected.componentIds.length &&
          scan.componentIds.every((id, c) => id === expected.componentIds[c]) &&
          scan.interleave === expected.interleave && scan.pointTransform === 0 && scan.near === expected.near &&
          scan.preset?.maxval === maxval && !scan.restartInterval && !scan.mappingSelectors?.some(Boolean);
      }), 'Actual scans disagree with the multicomponent budget');
      check(artifact instanceof Blob && artifact.size === job.outputBytes && artifact.size === result.jlsBytes &&
        artifact.size > 0 && artifact.size <= RASTER_EXCHANGE_LIMIT, 'Multicomponent JLS output is unavailable');
      const fingerprint = async (data) => {
        signal.throwIfAborted();
        const sha256 = await hash(data);
        signal.throwIfAborted();
        check(sha256, 'Multicomponent archive SHA-256 is unavailable');
        return { bytes: data.size ?? data.byteLength, sha256 };
      };
      const components = {};
      for (const [index, { id, name, physical, budget, near }] of entries.entries()) {
        const { maxError, verified } = job.componentStats[index];
        check(verified === planeSamples && maxError >= 0 && maxError <= near,
          `Incomplete comparison for component ${id}`);
        const data = canonical.subarray(index * planeBytes, (index + 1) * planeBytes);
        components[id] = { id, name, width, height, samples: planeSamples, calibration: physical,
          original: { format: 'raw-u16le', sampleBytes: 2, byteOrder: 'little', ...await fingerprint(originals[index]) },
          reconstruction: await fingerprint(data), nearLimit: budget.near, actualNear: near,
          physicalErrorBound: budget.physicalError(near),
          originalComparison: { status: 'passed', verifiedSamples: verified, maxSampleError: maxError,
            maxPhysicalError: budget.physicalError(maxError) }, reference };
      }
      const sidecar = { schema: 'moonjls.raster-exchange/v2',
        raster: { width, height, components: entries.length, dtype: 'uint16', layout: 'planar-sof',
          byteOrder: 'little', sampleBytes: 2 },
        codec: { bits, maxval, sofOrder: entries.map(({ id }) => id), scans: scansRead.map((scan) => ({
          componentIds: scan.componentIds, interleave: scan.interleave, pointTransform: scan.pointTransform,
          near: scan.near, preset: scan.preset,
        })) },
        components, codestream: await fingerprint(artifact), reconstruction: await fingerprint(canonical),
      };
      const blob = new Blob([JSON.stringify(sidecar, null, 2) + '\n'], { type: 'application/json' });
      const files = entries.map(({ id }, index) => ({ name: originals[index].name, id,
        blob: originals[index], ...components[id].original }));
      return { blob, codestreamSha256: sidecar.codestream.sha256, files,
        report: { ...sidecar, provenance: 'synthetic / user_declared', sidecar: await fingerprint(blob) } };
    },
  };
}
