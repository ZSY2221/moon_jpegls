import { lunarMetadataFor } from './lunar.mjs';

export const RASTER_EXCHANGE_LIMIT = 4 * 1024 * 1024;
export const RASTER_FILE_EXCHANGE_LIMIT = 128 * 1024 * 1024;
export const RASTER_SIDECAR_FORMAT = 'moonjls.raster-exchange/v1';

const pgmHeaderLimit = 64 * 1024;
const digestPattern = /^[0-9a-f]{64}$/u;
const decimalPattern = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/u;
const renderedErrorPattern = /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/u;

function require(test, message) {
  if (!test) throw new TypeError(message);
}

function record(value, label) {
  require(value !== null && typeof value === 'object' && !Array.isArray(value), 'Missing or invalid ' + label);
  return value;
}

function integer(value, low, high, label) {
  require(Number.isSafeInteger(value) && value >= low && value <= high, 'Invalid ' + label);
  return value;
}

function digest(value, label) {
  require(typeof value === 'string' && value.length === 64 && digestPattern.test(value), 'Invalid ' + label + ' SHA-256');
  return value;
}

function fingerprint(value, label, limit) {
  const data = record(value, label);
  return {
    bytes: integer(data.bytes, 1, limit, label + ' byte count'),
    sha256: digest(data.sha256, label),
  };
}

function rasterDescriptor(value, limit = RASTER_EXCHANGE_LIMIT) {
  const raster = record(value, 'raster representation');
  const width = integer(raster.width, 1, 65535, 'width');
  const height = integer(raster.height, 1, 65535, 'height');
  require(width * height * 2 <= limit, 'Reconstructed raster exceeds the exchange limit');
  require(raster.dtype === 'uint16' && raster.layout === 'row-major' &&
    raster.byteOrder === 'little' && raster.components === 1, 'Unsupported raster representation');
  return { width, height, dtype: raster.dtype, layout: raster.layout, byteOrder: raster.byteOrder, components: 1 };
}

function codecDescriptor(value) {
  const codec = record(value, 'codec description');
  const bits = integer(codec.bits, 2, 16, 'coded precision');
  const maxval = integer(codec.maxval, 1, 2 ** bits - 1, 'MAXVAL');
  const near = integer(codec.near, 0, Math.min(255, Math.floor(maxval / 2)), 'NEAR');
  require(codec.pointTransform === 0 && codec.mappingSelector === 0, 'Unsupported raster exchange profile');
  return { bits, maxval, near, pointTransform: 0, mappingSelector: 0 };
}

function sourceDescriptor(value, raster, codec, limit) {
  const original = record(value, 'original representation');
  const file = fingerprint(original, 'original', limit);
  const { format, byteOrder, sampleBytes } = original;
  const pgm = format === 'pgm';
  require(pgm || format === 'raw-u16le' || format === 'raw-u16be', 'Unsupported original raster format');
  const expectedBytes = pgm && codec.maxval < 256 ? 1 : 2;
  const expectedOrder = expectedBytes === 1 ? 'not_applicable' : format === 'raw-u16le' ? 'little' : 'big';
  require(expectedBytes === sampleBytes && expectedOrder === byteOrder, 'Original sample representation disagrees with format');
  const extraBytes = file.bytes - raster.width * raster.height * sampleBytes;
  require(pgm ? extraBytes > 0 && extraBytes <= pgmHeaderLimit : extraBytes === 0,
    'Original size disagrees with raster representation');
  return { ...file, format, byteOrder, sampleBytes };
}

function decimalString(value, label) {
  require(typeof value === 'string' && value.length <= 48 && value.trim() === value && decimalPattern.test(value), 'Invalid ' + label);
  return value;
}

export function validatePhysicalUnit(unit) {
  require(typeof unit === 'string' && unit.trim() === unit && unit.length > 0 && unit.length <= 32 &&
    !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(unit) && !/^(?:unknown|unspecified|未知)$/iu.test(unit), 'Invalid physical unit');
  return unit;
}

function calibrationDescriptor(value, original, raster, codec) {
  const data = record(value, 'calibration');
  const { source } = data;
  const unit = validatePhysicalUnit(data.unit);
  require(source === 'nasa_fixture' || source === 'user_declared', 'Invalid calibration source');
  const scale = decimalString(data.scale, 'scale');
  const offset = decimalString(data.offset, 'offset');
  const epsilon = decimalString(data.epsilon, 'epsilon');
  if (source === 'nasa_fixture') {
    const nasa = lunarMetadataFor(original);
    require(nasa && raster.width === nasa.width && raster.height === nasa.height &&
      codec.bits === nasa.bits && codec.maxval === 65535 &&
      scale === '0.5' && offset === '-10000' && unit === nasa.elevationUnit,
      'NASA calibration disagrees with the pinned original');
  }
  return { scale, offset, epsilon, unit, source };
}

/** Check the sidecar structure. Budget semantics and codestream checks run in the consumer. */
export function validateRasterSidecar(input, { fileOutput = false } = {}) {
  const sidecar = record(input, 'raster sidecar');
  const limit = fileOutput ? RASTER_FILE_EXCHANGE_LIMIT : RASTER_EXCHANGE_LIMIT;
  require(sidecar.schema === RASTER_SIDECAR_FORMAT, 'Unknown raster sidecar version');
  const raster = rasterDescriptor(sidecar.raster, limit);
  const codec = codecDescriptor(sidecar.codec);
  const original = sourceDescriptor(sidecar.original, raster, codec, limit);
  const calibration = calibrationDescriptor(sidecar.calibration, original, raster, codec);
  const codestream = fingerprint(sidecar.codestream, 'JPEG-LS', limit);
  const reconstruction = fingerprint(sidecar.reconstruction, 'reconstructed raster', limit);
  require(reconstruction.bytes === raster.width * raster.height * 2, 'Reconstruction size disagrees with raster geometry');
  return { schema: RASTER_SIDECAR_FORMAT, raster, codec, calibration, original, codestream, reconstruction };
}

/** Build from decoded geometry and real file fingerprints. */
export function buildRasterSidecar({ width, height, codec, calibration, original, codestream, reconstruction }, options) {
  return validateRasterSidecar({
    schema: RASTER_SIDECAR_FORMAT,
    raster: { width, height, dtype: 'uint16', layout: 'row-major', byteOrder: 'little', components: 1 },
    codec, calibration, original, codestream, reconstruction,
  }, options);
}

export function serializeRasterSidecar(sidecar, options) {
  return JSON.stringify(validateRasterSidecar(sidecar, options), null, 2) + '\n';
}

/**
 * Retain canonical reconstruction bytes for a bounded browser digest. Works
 * independently of the host typed array's byte order. take() transfers ownership.
 */
export function captureRasterRows(width, height, maxval) {
  const raster = rasterDescriptor({ width, height, dtype: 'uint16', layout: 'row-major', byteOrder: 'little', components: 1 });
  integer(maxval, 1, 65535, 'MAXVAL');
  const byteLength = raster.width * raster.height * 2;
  let bytes = new Uint8Array(byteLength);
  let view = new DataView(bytes.buffer);
  let nextRow = 0;
  return {
    byteLength,
    append(index, samples) {
      require(view && nextRow < height && index === nextRow && samples instanceof Uint16Array && samples.length === width,
        'Unexpected reconstructed raster row');
      let offset = nextRow * width * 2;
      for (const sample of samples) {
        require(sample <= maxval, 'Reconstructed sample exceeds MAXVAL');
        view.setUint16(offset, sample, true);
        offset += 2;
      }
      nextRow += 1;
    },
    take() {
      require(view && nextRow === height, 'Reconstructed raster is incomplete or was already retrieved');
      const result = bytes;
      bytes = null;
      view = null;
      return result;
    },
  };
}

/**
 * Build the optional verification-report extension. The budget object is from
 * the MoonBit codec. This layer never converts a physical decimal to Number.
 */
export function rasterExchangeReport(sidecar, { sidecarSha256, budget, verifiedSamples, maxSampleError, fileOutput }) {
  const { raster, codec, calibration } = validateRasterSidecar(sidecar, { fileOutput });
  const sha256 = digest(sidecarSha256, 'raster sidecar');
  require(verifiedSamples === raster.width * raster.height, 'Raster exchange requires a complete integer comparison');
  integer(maxSampleError, 0, codec.near, 'observed sample error');
  require(budget && budget.maxval === codec.maxval && budget.near === codec.near &&
    budget.scale === calibration.scale && budget.offset === calibration.offset && budget.epsilon === calibration.epsilon,
  'Physical budget disagrees with the sidecar');
  const maxError = budget.physicalError(maxSampleError);
  const errorBound = budget.physicalError(codec.near);
  require(typeof maxError === 'string' && maxError.trim() === maxError && renderedErrorPattern.test(maxError) &&
    typeof errorBound === 'string' && errorBound.trim() === errorBound && renderedErrorPattern.test(errorBound), 'Invalid exact error from the codec');
  return {
    sidecar: { schema: RASTER_SIDECAR_FORMAT, sha256 },
    physical: {
      quantity: 'codec_added_error', unit: calibration.unit, scale: calibration.scale,
      offset: calibration.offset, epsilon: calibration.epsilon, source: calibration.source,
      errorBound, maxError,
    },
  };
}
