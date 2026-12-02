import { CodecError } from '../sdk/index.mjs';
import { RASTER_EXCHANGE_LIMIT, validatePhysicalUnit } from '../sdk/raster-exchange.mjs';
import { createByteDigest } from './byte-digest.mjs';
import { readPgmHeader } from './pgm.mjs';

const loadedPlanes = new WeakMap();
const unsignedRaw = new Set(['raw-u16le', 'raw-u16be']);

function check(condition, message, code = 'InvalidArgument') {
  if (!condition) throw new CodecError(code, message);
}

function integer(value, min, max, name) {
  check(Number.isSafeInteger(value) && value >= min && value <= max, `${name} must be in ${min}..${max}`);
  return value;
}

function checkGeometry(width, height, bits, maxval) {
  integer(width, 1, 65535, 'Width');
  integer(height, 1, 65535, 'Height');
  integer(bits, 2, 16, 'Precision');
  integer(maxval, 1, 2 ** bits - 1, 'MAXVAL');
  return { width, height, bits, maxval };
}

function calibration(value) {
  check(value?.source === 'user_declared', 'Multicomponent exchange requires user-declared calibration');
  const unit = validatePhysicalUnit(value.unit);
  const { scale, offset, epsilon } = value;
  for (const [label, decimal] of Object.entries({ scale, offset, epsilon })) {
    check(typeof decimal === 'string' && decimal.length > 0 && decimal.length <= 48 &&
      decimal.trim() === decimal, `${label} must be an exact decimal string`);
  }
  return Object.freeze({ scale, offset, epsilon, unit, source: 'user_declared' });
}

function sha256(bytes) {
  const digest = createByteDigest();
  digest.update(bytes);
  return digest.finish().sha256;
}

/** Freeze metadata in SOF order and retain validated unsigned samples privately. */
export async function loadMultiplaneInputs(entries, options = {}) {
  const { width, height, bits, maxval, signal, provenance = 'user_declared' } = options;
  signal?.throwIfAborted();
  check(Array.isArray(entries) && entries.length >= 2 && entries.length <= 4, 'Select two to four component files');
  const ids = new Set();
  let sourceBytes = 0;
  const inputs = entries.map((entry) => {
    const id = integer(entry?.id, 0, 255, 'Component ID');
    check(!ids.has(id), `Duplicate component ID ${id}`);
    ids.add(id);
    const { file, name, format, physical } = entry;
    check(file instanceof Blob && typeof file.name === 'string' && file.size > 0,
      `Select a nonempty file for component ${id}`);
    check(format === 'pgm' || unsignedRaw.has(format), `Unknown input format for component ${id}`);
    check(typeof name === 'string' && name.length >= 1 && [...name].length <= 80 && name.trim() === name &&
      !/[\p{C}\p{Zl}\p{Zp}\p{Zs}]/u.test(name.replaceAll(' ', '')),
    `Component ${id} needs a printable name of at most 80 characters`);
    sourceBytes += file.size;
    check(Number.isSafeInteger(sourceBytes) && sourceBytes <= RASTER_EXCHANGE_LIMIT,
      'The combined input files exceed the 4 MiB workbench limit', 'ResourceLimit');
    return { id, name, file, format, physical: calibration(physical) };
  });

  const raw = inputs.some(({ format }) => unsignedRaw.has(format));
  const declared = raw || [width, height, bits, maxval].some((field) => field !== undefined);
  let geometry = declared ? checkGeometry(width, height, bits, maxval) : undefined;
  const descriptors = [];
  // Validate every file length and the combined canonical size before allocating samples.
  for (const { id, file, format } of inputs) {
    if (format === 'pgm') {
      const header = await readPgmHeader(file);
      signal?.throwIfAborted();
      geometry ??= checkGeometry(header.width, header.height, header.bits, header.maxval);
      check(header.width === geometry.width && header.height === geometry.height &&
        header.maxval === geometry.maxval && header.bits === geometry.bits,
      `PGM geometry, precision or MAXVAL differs for component ${id}`);
      descriptors.push({
        offset: header.position, sampleBytes: header.sampleBytes,
        byteOrder: header.sampleBytes === 1 ? 'not_applicable' : 'big',
      });
    } else {
      check(file.size === geometry.width * geometry.height * 2,
        `RAW byte length differs from the declared geometry for component ${id}`, 'InvalidData');
      descriptors.push({ offset: 0, sampleBytes: 2, byteOrder: format === 'raw-u16le' ? 'little' : 'big' });
    }
  }
  const count = geometry.width * geometry.height;
  const sourceSampleBytes = count * inputs.length * 2;
  check(sourceSampleBytes <= RASTER_EXCHANGE_LIMIT,
    'Canonical planes exceed the 4 MiB workbench limit', 'ResourceLimit');

  const records = [];
  const planes = [];
  for (const [index, input] of inputs.entries()) {
    const { file, id, format } = input;
    const { offset, sampleBytes, byteOrder } = descriptors[index];
    const bytes = new Uint8Array(await file.arrayBuffer());
    signal?.throwIfAborted();
    check(bytes.length === offset + count * sampleBytes, `Input file length changed for component ${id}`, 'InvalidData');
    const plane = new Uint16Array(count);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < count; i++) {
      const sample = sampleBytes === 1 ? bytes[offset + i] : view.getUint16(offset + i * 2, byteOrder === 'little');
      if (sample > geometry.maxval) {
        throw new CodecError('InvalidData', `Component ${id} sample ${i} exceeds MAXVAL`);
      }
      plane[i] = sample;
    }
    const original = Object.freeze({ format, bytes: bytes.length, sha256: sha256(bytes), sampleBytes, byteOrder });
    planes.push(plane);
    records.push(Object.freeze({ ...input, original, samples: count }));
  }
  const identity = { ...geometry, provenance,
    components: records.map(({ id, name, file, physical, original }) => ({ id, name, filename: file.name, physical, original })) };
  const snapshot = Object.freeze({
    ...geometry, provenance, sourceBytes, sourceSampleBytes,
    inputSha256: sha256(new TextEncoder().encode(JSON.stringify(identity))),
    entries: Object.freeze(records),
    originals: Object.freeze(records.map(({ file }) => file)),
  });
  loadedPlanes.set(snapshot, planes);
  return snapshot;
}

export function multiplanePlannerInput(snapshot, manual) {
  const { width, height, bits, maxval, entries } = snapshot;
  return {
    width, height, bits, maxval,
    components: entries.map(({ id, physical: { scale, offset, epsilon } }) => ({ id, scale, offset, epsilon })),
    ...(manual === undefined ? {} : { manual }),
  };
}

function scanReader(scans, planesById, width, planeSamples, total) {
  let remaining = total;
  let scanIndex = 0;
  let offset = 0;
  let peak = 0;
  const groups = scans.map(({ interleave, componentIds }) => ({
    interleave, planes: componentIds.map((id) => planesById.get(id)),
  }));
  return {
    get peak() { return peak; },
    read(capacity) {
      if (remaining === 0) return null;
      integer(capacity, 1, 1024 * 1024, 'Input chunk capacity');
      const result = new Uint16Array(Math.min(capacity, remaining));
      remaining -= result.length;
      peak = Math.max(peak, result.byteLength);
      let written = 0;
      while (written < result.length) {
        const { planes, interleave } = groups[scanIndex];
        const groupSize = planeSamples * planes.length;
        const length = Math.min(result.length - written, groupSize - offset);
        if (interleave === 0) {
          result.set(planes[0].subarray(offset, offset + length), written);
        } else if (interleave === 1) {
          const stride = width * planes.length;
          for (let consumed = 0; consumed < length;) {
            const position = offset + consumed;
            const withinRow = position % width;
            const channel = Math.floor((position % stride) / width);
            const sample = Math.floor(position / stride) * width + withinRow;
            const count = Math.min(width - withinRow, length - consumed);
            result.set(planes[channel].subarray(sample, sample + count), written + consumed);
            consumed += count;
          }
        } else {
          let sample = Math.floor(offset / planes.length);
          let channel = offset % planes.length;
          for (let i = 0; i < length; i++) {
            result[written + i] = planes[channel++][sample];
            if (channel === planes.length) {
              channel = 0;
              sample++;
            }
          }
        }
        written += length;
        offset += length;
        if (offset === groupSize) {
          scanIndex++;
          offset = 0;
        }
      }
      return result;
    },
  };
}

/** Each candidate owns an independent stream reader and reconstruction capture. */
export function openMultiplane(snapshot, core, plan) {
  const samples = loadedPlanes.get(snapshot);
  check(samples && plan && Array.isArray(plan.scans) && Array.isArray(plan.components), 'A snapshot and scan plan are required');
  const { width, height, bits, maxval, originals, sourceSampleBytes, inputSha256, provenance } = snapshot;
  const planeSamples = width * height;
  const planeBytes = planeSamples * 2;
  const byId = new Map(snapshot.entries.map(({ id }, index) => [id, index]));
  const planesById = new Map(snapshot.entries.map(({ id }, index) => [id, samples[index]]));
  const nearById = new Map();
  const scans = plan.scans.map(({ componentIds, interleave, near, pointTransform, limitingComponentIds }, scanIndex) => {
    integer(interleave, 0, 2, 'Interleave');
    integer(near, 0, Math.min(255, Math.floor(maxval / 2)), 'NEAR');
    check(pointTransform === 0 && Array.isArray(componentIds) &&
      (interleave === 0 ? componentIds.length === 1 : componentIds.length >= 2) && Array.isArray(limitingComponentIds),
    'Unexpected physical exchange scan');
    const ids = [...componentIds];
    const limiting = Object.freeze([...limitingComponentIds]);
    for (const id of ids) {
      check(byId.has(id) && !nearById.has(id), 'Unknown or repeated scan component ID');
      nearById.set(id, { near, scanIndex, limiting });
    }
    return { componentIds: ids, interleave, near, pointTransform };
  });
  check(nearById.size === samples.length && plan.components.length === samples.length, 'The scan plan must cover every plane');
  const constraints = new Map(plan.components.map((record) => [record.id, record]));
  const entries = snapshot.entries.map(({ id, name, physical }) => {
    const constraint = constraints.get(id);
    const { near, limiting } = nearById.get(id);
    const budget = core.createPhysicalBudget(maxval, physical.scale, physical.offset, physical.epsilon);
    check(constraint?.nearLimit === budget.near && constraint.actualNear === near && near <= budget.near &&
      budget.physicalError(near) === constraint.physicalErrorBound, `Invalid scan budget for component ${id}`);
    return { id, name, physical, budget, near, limiting };
  });
  for (const scan of scans) {
    const members = scan.componentIds.map((id) => entries[byId.get(id)]);
    const minimum = Math.min(...members.map(({ budget }) => budget.near));
    const limiting = members.filter(({ budget }) => budget.near === minimum).map(({ id }) => id);
    check(scan.near === minimum && limiting.length === members[0].limiting.length &&
      limiting.every((id, index) => id === members[0].limiting[index]), 'The scan plan differs from the v2 shared budget');
  }
  const frame = { width, height, bits, maxval, components: entries.map(({ id }) => ({ id })), scans };
  const reader = scanReader(scans, planesById, width, planeSamples, planeSamples * entries.length);
  const canonical = new Uint8Array(sourceSampleBytes);
  const storage = new DataView(canonical.buffer);
  const nextRow = samples.map(() => 0);
  const reference = { status: 'not_run' };
  return {
    entries, frame, originals, inputSha256, sourceSampleBytes,
    get hostConversionBufferBytes() { return reader.peak; },
    captureBytes: canonical.byteLength,
    read: reader.read,
    row(y, component) {
      check(Number.isInteger(y) && y >= 0 && y < height &&
        Number.isInteger(component) && component >= 0 && component < samples.length, 'Unexpected original row');
      return samples[component].subarray(y * width, (y + 1) * width);
    },
    append(y, row, meta) {
      const c = byId.get(meta.componentId);
      const expected = nearById.get(meta.componentId);
      check(c !== undefined && meta.componentIndex === c && y === nextRow[c] && y < height &&
        (meta.scanIndex === undefined || meta.scanIndex === expected.scanIndex) &&
        row.length === width && expected.near === meta.near && meta.pointTransform === 0,
      'Unexpected component or reconstructed row in multicomponent exchange', 'InvalidData');
      for (let x = 0; x < width; x++) {
        if (row[x] > maxval) {
          throw new CodecError('InvalidData', `Component ${meta.componentId} reconstruction exceeds MAXVAL`);
        }
        storage.setUint16(2 * ((c * height + y) * width + x), row[x], true);
      }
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
        nextRow.every((y) => y === height) && ['encode', 'decode', 'compare'].every((stage) => job.stages[stage] === 'passed'),
      'Incomplete multicomponent verification or different frame', 'InvalidData');
      check(scansRead?.length === scans.length && scansRead.every((scan, index) => {
        const expected = scans[index];
        return scan.componentIds.length === expected.componentIds.length &&
          scan.componentIds.every((id, c) => id === expected.componentIds[c]) &&
          scan.interleave === expected.interleave && scan.pointTransform === 0 && scan.near === expected.near &&
          scan.preset?.maxval === maxval && !scan.restartInterval && !scan.mappingSelectors?.some(Boolean);
      }), 'Actual scans disagree with the multicomponent budget', 'InvalidData');
      check(artifact instanceof Blob && artifact.size === job.outputBytes && artifact.size === result.jlsBytes &&
        artifact.size > 0 && artifact.size <= RASTER_EXCHANGE_LIMIT, 'Multicomponent JLS output is unavailable');
      const fingerprint = async (data) => {
        signal.throwIfAborted();
        const sha256 = await hash(data);
        signal.throwIfAborted();
        check(typeof sha256 === 'string' && /^[0-9a-f]{64}$/u.test(sha256), 'Multicomponent archive SHA-256 is unavailable');
        return { bytes: data.size ?? data.byteLength, sha256 };
      };
      const components = {};
      for (const [index, { id, name, physical, budget, near }] of entries.entries()) {
        const { maxError, verified } = job.componentStats[index];
        check(verified === planeSamples && Number.isInteger(maxError) && maxError >= 0 && maxError <= near,
          `Incomplete comparison for component ${id}`, 'InvalidData');
        const data = canonical.subarray(index * planeBytes, (index + 1) * planeBytes);
        components[id] = {
          id, name, width, height, samples: planeSamples, calibration: physical,
          original: snapshot.entries[index].original,
          reconstruction: await fingerprint(data), nearLimit: budget.near, actualNear: near,
          physicalErrorBound: budget.physicalError(near),
          originalComparison: {
            status: 'passed', verifiedSamples: verified, maxSampleError: maxError,
            maxPhysicalError: budget.physicalError(maxError),
          }, reference,
        };
      }
      const sidecar = {
        schema: 'moonjls.raster-exchange/v2',
        raster: { width, height, components: entries.length, dtype: 'uint16', layout: 'planar-sof',
          byteOrder: 'little', sampleBytes: 2 },
        codec: { bits, maxval, sofOrder: entries.map(({ id }) => id), scans: scansRead.map((scan) => ({
          componentIds: scan.componentIds, interleave: scan.interleave, pointTransform: scan.pointTransform,
          near: scan.near, preset: scan.preset,
        })) },
        components, codestream: await fingerprint(artifact), reconstruction: await fingerprint(canonical),
      };
      const blob = new Blob([JSON.stringify(sidecar, null, 2) + '\n'], { type: 'application/json' });
      const names = new Set();
      const files = entries.map(({ id }, index) => {
        const blob = originals[index];
        let name = blob.name;
        while (names.has(name.normalize('NFC').toLowerCase())) name = `component-${id}-${name}`;
        names.add(name.normalize('NFC').toLowerCase());
        return { name, id, blob, ...components[id].original };
      });
      return {
        blob, codestreamSha256: sidecar.codestream.sha256, files,
        report: { ...sidecar, provenance, planId: plan.id, inputSha256, sidecar: await fingerprint(blob) },
      };
    },
  };
}
