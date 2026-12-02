const states = ['NeedInput', 'NeedOutput', 'RowReady', 'Done'];
const errors = [null, 'InvalidData', 'UnsupportedFeature', 'ResourceLimit', 'Truncated', 'InvalidArgument', 'Cancelled'];
const maximumCapacity = 1024 * 1024;
const usualChunk = 32 * 1024;

export class CodecError extends Error {
  constructor(code, message, progress = undefined, location = undefined) {
    super(message);
    this.name = 'CodecError';
    this.code = code;
    this.progress = progress;
    if (location) this.location = location;
  }
}

function integer(value, label, minimum, maximum = 0x7fffffff) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new CodecError('InvalidArgument', `${label} must be an integer in ${minimum}..${maximum}`);
  }
  return value;
}

function capacities(options) {
  return {
    inputChunkSize: integer(options.inputChunkSize ?? usualChunk, 'inputChunkSize', 1, maximumCapacity),
    outputChunkSize: integer(options.outputChunkSize ?? usualChunk, 'outputChunkSize', 1, maximumCapacity),
  };
}

function limits(options) {
  const fields = ['maxWidth', 'maxHeight', 'maxPixels', 'maxMetadataBytes'];
  return fields.map((name) => options.limits?.[name] === undefined
    ? -1 : integer(options.limits[name], name, 0));
}

function normalizePresetObj(thresholds) {
  if (thresholds === undefined) return {};
  if (typeof thresholds !== 'object' || thresholds === null || Array.isArray(thresholds)) {
    throw new CodecError('InvalidArgument', 'preset must be an object');
  }
  return thresholds;
}

function requestedPreset(frame) {
  const thresholds = normalizePresetObj(frame.preset);
  return [
    integer(frame.maxval ?? 0, 'maxval', 0, 65535),
    ...['t1', 't2', 't3', 'reset'].map((field) => integer(thresholds[field] ?? 0, field, 0, 65535)),
  ];
}

function ceilDiv(num, den) {
  return Math.floor((num + den - 1) / den);
}

export function componentDimensions(frame) {
  const comps = frame?.components ?? [{ id: 1, hSampling: 1, vSampling: 1 }];
  let maxH = 1;
  let maxV = 1;
  for (const c of comps) {
    const h = c.hSampling ?? 1;
    const v = c.vSampling ?? 1;
    if (h > maxH) maxH = h;
    if (v > maxV) maxV = v;
  }
  const widths = comps.map((c) => {
    const h = c.hSampling ?? 1;
    return h === maxH ? frame.width : ceilDiv(frame.width * h, maxH);
  });
  const heights = comps.map((c) => {
    const v = c.vSampling ?? 1;
    return v === maxV ? frame.height : ceilDiv(frame.height * v, maxV);
  });
  const offsets = [];
  let total = 0;
  for (let i = 0; i < comps.length; i++) {
    offsets.push(total);
    total += widths[i] * heights[i];
  }
  return { maxH, maxV, widths, heights, offsets, total };
}

function normalizeMultiEncode(frame, metadataLimit) {
  let mappingBudget = metadataLimit < 0 ? 1_048_576 : metadataLimit;
  const rawComps = frame.components ?? [1];
  const components = Array.from(rawComps, (entry, idx) => {
    const obj = typeof entry === 'number' ? { id: entry } : entry;
    if (!obj || typeof obj !== 'object') {
      throw new CodecError('InvalidArgument', `components[${idx}] must be an object or component ID`);
    }
    const id = integer(obj.id, `components[${idx}].id`, 0, 255);
    const hSampling = integer(obj.hSampling ?? 1, `components[${idx}].hSampling`, 1, 4);
    const vSampling = integer(obj.vSampling ?? 1, `components[${idx}].vSampling`, 1, 4);
    return Object.freeze({ id, hSampling, vSampling });
  });
  const baseNear = integer(frame.near ?? 0, 'near', 0, 255);
  const frameIlv = integer(frame.interleave ?? 0, 'interleave', 0, 2);
  const framePt = integer(frame.pointTransform ?? 0, 'pointTransform', 0, 15);
  const frameRestart = integer(frame.restartInterval ?? 0, 'restartInterval', 0, 0xffffffff);
  const rawScans = frame.scans ?? (frameIlv > 0
    ? [{ componentIds: components.map((comp) => comp.id), interleave: frameIlv, near: baseNear, pointTransform: framePt }]
    : components.map((comp) => ({ componentId: comp.id })));
  if (!Array.isArray(rawScans)) {
    throw new CodecError('InvalidArgument', 'frame.scans must be an array');
  }
  const scans = Array.from(rawScans, (scan, idx) => {
    const obj = typeof scan === 'number' ? { componentId: scan } : scan;
    if (!obj || typeof obj !== 'object') {
      throw new CodecError('InvalidArgument', `scans[${idx}] must be an object`);
    }
    if (obj.mappingSelectors !== undefined) {
      throw new CodecError('UnsupportedFeature', 'Encoding requires explicit mappings and coding-domain indices');
    }
    const rawIds = obj.componentIds ?? [obj.componentId];
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      throw new CodecError('InvalidArgument', `scans[${idx}] must specify componentIds or componentId`);
    }
    const componentIds = Array.from(rawIds, (cid, cIdx) => integer(cid, `scans[${idx}].componentIds[${cIdx}]`, 0, 255));
    const defaultIlv = componentIds.length > 1 ? (frameIlv > 0 ? frameIlv : 1) : 0;
    const interleave = integer(obj.interleave ?? defaultIlv, `scans[${idx}].interleave`, 0, 2);
    const pointTransform = integer(obj.pointTransform ?? framePt, `scans[${idx}].pointTransform`, 0, 15);
    const restartInterval = integer(obj.restartInterval ?? frameRestart, `scans[${idx}].restartInterval`, 0, 0xffffffff);
    const near = integer(obj.near ?? baseNear, `scans[${idx}].near`, 0, 255);
    const presetSource = {
      maxval: obj.maxval ?? frame.maxval,
      preset: obj.preset ?? frame.preset,
    };
    const presetValues = requestedPreset(presetSource);
    let mappings;
    if (obj.mappings !== undefined) {
      const { selectors, definitions = [] } = obj.mappings ?? {};
      if (!Array.isArray(selectors) || !Array.isArray(definitions)
        || (selectors.length !== 0 && selectors.length !== componentIds.length)) {
        throw new CodecError('InvalidArgument', 'Mapping selectors must align with SOS components and definitions must be an array');
      }
      mappings = {
        selectors: Object.freeze(Array.from(selectors, (tid) => integer(tid, 'table selector', 0, 255))),
        definitions: Array.from(definitions, (definition) => {
          const { id, entryBytes = 1, entries } = definition ?? {};
          if (!(entries instanceof Uint8Array) && !Array.isArray(entries)) {
            throw new CodecError('InvalidArgument', 'Mapping entries must be an array of unsigned bytes');
          }
          const tid = integer(id, 'table ID', 1, 255);
          const width = integer(entryBytes, 'table entry byte width', 1, 255);
          const count = integer(entries.length, 'table byte count', width, 65536 * width);
          if (count % width !== 0) throw new CodecError('InvalidArgument', 'Mapping table must contain whole entries');
          mappingBudget -= count + 7 * Math.ceil(count / (Math.floor(65530 / width) * width));
          if (mappingBudget < 0) throw new CodecError('ResourceLimit', 'metadata segment budget');
          return {
            id: tid,
            entryBytes: width,
            entries: entries instanceof Uint8Array ? entries
              : Uint8Array.from(entries, (byte) => integer(byte, 'table entry', 0, 255)),
          };
        }),
      };
    }
    return { componentIds, interleave, near, pointTransform, restartInterval, presetValues, mappings };
  });
  return { components: Object.freeze(components), scans };
}

function readErrorLocation(bindings, port) {
  if (!bindings.decoder_error_int || !bindings.decoder_error_int(port, 0)) return undefined;
  return Object.freeze({
    scanIndex: bindings.decoder_error_int(port, 1),
    componentId: bindings.decoder_error_int(port, 2),
    marker: bindings.decoder_error_int(port, 3),
    offset: bindings.decoder_error_offset ? bindings.decoder_error_offset(port) : -1,
  });
}

function readScanRecord(bindings, port, scanIndex) {
  const g = (field) => bindings.decoder_scan_int(port, scanIndex, field);
  const o = (which) => bindings.decoder_scan_offset ? bindings.decoder_scan_offset(port, scanIndex, which) : -1;
  const compCount = bindings.decoder_scan_comp_count ? bindings.decoder_scan_comp_count(port, scanIndex) : 1;
  const componentIndices = bindings.decoder_scan_comp_field
    ? Object.freeze(Array.from({ length: compCount }, (_, slot) => bindings.decoder_scan_comp_field(port, scanIndex, slot, 0)))
    : Object.freeze([g(1)]);
  const componentIds = bindings.decoder_scan_comp_field
    ? Object.freeze(Array.from({ length: compCount }, (_, slot) => bindings.decoder_scan_comp_field(port, scanIndex, slot, 1)))
    : Object.freeze([g(2)]);
  const mappingSelectors = bindings.decoder_scan_mapping_selector
    && Array.from({ length: compCount }, (_, slot) => bindings.decoder_scan_mapping_selector(port, scanIndex, slot));
  const mappingEntryBytes = mappingSelectors?.some(Boolean) && bindings.decoder_scan_mapping_entry_bytes
    ? Object.freeze(Array.from({ length: compCount }, (_, slot) => bindings.decoder_scan_mapping_entry_bytes(port, scanIndex, slot)))
    : undefined;
  const restartInterval = bindings.decoder_scan_restart_interval?.(port, scanIndex) ?? 0;
  return Object.freeze({
    scanIndex: g(0),
    componentIndex: g(1),
    componentId: g(2),
    componentIndices,
    componentIds,
    ...(mappingSelectors?.some((tid) => tid > 0) ? { mappingSelectors: Object.freeze(mappingSelectors) } : {}),
    ...(mappingEntryBytes ? { mappingEntryBytes } : {}),
    near: g(3),
    interleave: g(4),
    pointTransform: g(5),
    ...(restartInterval ? {
      restartInterval, restartCount: bindings.decoder_scan_restart_count(port, scanIndex),
    } : {}),
    preset: Object.freeze({ maxval: g(6), t1: g(7), t2: g(8), t3: g(9), reset: g(10) }),
    rows: g(11),
    completed: g(12) === 1,
    headerOffset: o(0),
    entropyOffset: o(1),
    endOffset: o(2),
  });
}

function readStructure(bindings, port, frameInfo, previous) {
  if (!frameInfo || !bindings.decoder_scan_count || !bindings.decoder_structure_offset) return null;
  const scanCount = bindings.decoder_scan_count(port);
  const scans = Object.freeze(Array.from({ length: scanCount }, (_, i) => readScanRecord(bindings, port, i)));
  const markerCount = bindings.decoder_marker_count ? bindings.decoder_marker_count(port) : 0;
  // The decoder appends records. Retain prior snapshots and reuse their records.
  let markers = previous?.markers;
  if (markers?.length !== markerCount) {
    const next = markers ? [...markers] : [];
    for (let i = next.length; i < markerCount; i++) {
      next.push(Object.freeze({
        code: bindings.decoder_marker_int(port, i, 0),
        length: bindings.decoder_marker_int(port, i, 1),
        scanIndex: bindings.decoder_marker_int(port, i, 2),
        detail: bindings.decoder_marker_int(port, i, 3),
        offset: bindings.decoder_marker_offset(port, i),
      }));
    }
    markers = Object.freeze(next);
  }
  const lastMarker = markers.at(-1);
  return Object.freeze({
    soiOffset: previous?.soiOffset ?? bindings.decoder_structure_offset(port, 0),
    sofOffset: previous?.sofOffset ?? bindings.decoder_structure_offset(port, 1),
    sofLength: previous?.sofLength ?? bindings.decoder_structure_offset(port, 2),
    eoiOffset: lastMarker ? (lastMarker.code === 0xd9 ? lastMarker.offset : -1) : bindings.decoder_structure_offset(port, 3),
    frame: frameInfo,
    scans,
    markers,
  });
}

function resolvedFrame(frame, read, port) {
  if (!read) return { frame: Object.freeze({ ...frame }), preset: null };
  const [maxval, t1, t2, t3, reset, custom] = Array.from({ length: 6 }, (_, field) => read(port, frame.near, field));
  const { maxval: _requestedMaxval, preset: _requestedThresholds, ...resolved } = frame;
  if (maxval !== 2 ** frame.bits - 1) resolved.maxval = maxval;
  if (custom) resolved.preset = Object.freeze({ t1, t2, t3, reset });
  return { frame: Object.freeze(resolved), preset: Object.freeze({ maxval, t1, t2, t3, reset }) };
}

async function wasmBytes(url) {
  if (url.protocol === 'file:' && globalThis.process?.versions?.node) {
    return (await import('node:fs/promises')).readFile(url);
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not fetch MoonJLS Wasm GC (${response.status})`);
  return response.arrayBuffer();
}

const WASM_IMPORT_OPTIONS = { builtins: ['js-string'], importedStringConstants: '_' };
const INV_2_32 = 1 / 4294967296;
const DEFERRED_HEIGHT_STAGES = [null, 'awaiting-height', 'caching-first-scan', 'replaying-first-scan'];

function plannerObject(value, fields, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some((key) => !fields.includes(key))) {
    throw new CodecError('InvalidArgument', `Invalid ${label}; expected ${fields.join(', ')}`);
  }
  return value;
}

function plannerArray(value, minimum, maximum, label) {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) {
    throw new CodecError('InvalidArgument', `${label} requires ${minimum}..${maximum} entries`);
  }
  return value;
}

function normalizePlannerRequest(request) {
  const { width, height, bits, maxval, components, manual } = plannerObject(request,
    ['width', 'height', 'bits', 'maxval', 'components', 'manual'], 'planner request');
  const maximum = plannerArray(components, 2, 4, 'Planner components').length;
  return {
    width: integer(width, 'Width', 1),
    height: integer(height, 'Height', 1),
    bits: integer(bits, 'Precision', 2, 16),
    maxval: integer(maxval, 'MAXVAL', 1, 65535),
    components: components.map((component) => {
      const { id, scale, offset, epsilon } = plannerObject(component,
        ['id', 'scale', 'offset', 'epsilon'], 'planner component');
      integer(id, 'Component ID', 0, 255);
      if (![scale, offset, epsilon].every((value) => typeof value === 'string' && value.length > 0 && value.length <= 48)) {
        throw new CodecError('InvalidArgument', `Component ${id} requires decimal strings of 1..48 characters`);
      }
      return { id, scale, offset, epsilon };
    }),
    ...(manual === undefined ? {} : { manual: plannerArray(manual, 1, maximum, 'Manual scans').map((scan) => {
      const { componentIds, interleave } = plannerObject(scan, ['componentIds', 'interleave'], 'manual scan');
      return {
        componentIds: plannerArray(componentIds, 1, maximum, 'Scan component IDs')
          .map((id) => integer(id, 'Scan component ID', 0, 255)),
        interleave: integer(interleave, 'Interleave', 0, 2),
      };
    }) }),
  };
}

export async function loadCore({ backend = 'wasm-gc', url, module: compiledModule, bytes } = {}) {
  if (backend !== 'js' && backend !== 'wasm-gc') {
    throw new CodecError('InvalidArgument', `Unknown backend ${backend}`);
  }
  const start = performance.now();
  let bindings;
  if (backend === 'js') {
    const asset = url === undefined ? new URL('./generated/core.mjs', import.meta.url) : new URL(url, import.meta.url);
    bindings = await import(asset.href);
  } else if (compiledModule instanceof WebAssembly.Module) {
    bindings = (await WebAssembly.instantiate(compiledModule, {})).exports;
  } else {
    const raw = bytes ?? await wasmBytes(url === undefined ? new URL('./generated/core.wasm', import.meta.url) : new URL(url, import.meta.url));
    bindings = (await WebAssembly.instantiate(raw, {}, WASM_IMPORT_OPTIONS)).instance.exports;
  }
  return {
    backend,
    loadMs: performance.now() - start,
    createEncoder(frame, options = {}) { return new Session(bindings, frame, options, backend); },
    createDecoder(options = {}) { return new Session(bindings, null, options, backend); },
    createTableLoader(options = {}) { return new TableLoadSession(bindings, options); },
    planRasterScans(request) {
      if (typeof bindings.raster_scan_plans !== 'function') {
        throw new CodecError('UnsupportedFeature', 'This core does not expose raster scan planning');
      }
      const result = JSON.parse(bindings.raster_scan_plans(JSON.stringify(normalizePlannerRequest(request))));
      if (!Array.isArray(result)) throw new CodecError(result.code, result.message);
      return result;
    },
    createPhysicalBudget(maxval, scale, offset, epsilon) {
      integer(maxval, 'MAXVAL', 1, 65535);
      if (![scale, offset, epsilon].every((value) => typeof value === 'string')) {
        throw new CodecError('InvalidArgument', 'Scale, offset and budget must be decimal strings');
      }
      if (typeof bindings.physical_budget_new !== 'function') {
        throw new CodecError('UnsupportedFeature', 'This core does not expose physical budgets');
      }
      const port = bindings.physical_budget_new(maxval, scale, offset, epsilon);
      const near = bindings.physical_budget_near(port);
      if (near < 0) throw new CodecError('InvalidArgument', bindings.physical_budget_message(port));
      return Object.freeze({
        near, maxval, scale, offset, epsilon,
        physicalError(sampleError) {
          return bindings.physical_budget_error(port, integer(sampleError, 'Sample error', 0, maxval));
        },
        physicalValue(sample) {
          return bindings.physical_budget_value(port, integer(sample, 'Sample', 0, maxval));
        },
      });
    },
  };
}

// The core retains immutable table snapshots. JS owns each copied table returned by getTable.
const tableHandles = new WeakMap();

function tableHandle(bindings, context) {
  const entry = tableHandles.get(context);
  if (!entry || entry.bindings !== bindings) {
    throw new CodecError('InvalidArgument', 'Table context belongs to a different loaded codec');
  }
  return entry.handle;
}

function wrapTableContext(bindings, handle) {
  const tables = [];
  for (let id = 1; id <= 255; id++) {
    const entryBytes = bindings.table_context_info(handle, id, 0);
    if (entryBytes) tables.push(Object.freeze({
      id, entryBytes, entryCount: bindings.table_context_info(handle, id, 1),
    }));
  }
  const keys = ['maxval', 't1', 't2', 't3', 'reset'];
  const fields = keys.map((_, i) => bindings.table_context_preset(handle, i));
  const context = Object.freeze({
    tables: Object.freeze(tables),
    rawPreset: fields[0] < 0 ? null : Object.freeze(Object.fromEntries(keys.map((key, i) => [key, fields[i]]))),
    retainedTableBytes: bindings.table_context_retained_bytes(handle),
    getTable(id) {
      const meta = tables.find(table => table.id === id);
      if (!meta) return undefined;
      const entries = Uint8Array.from({ length: meta.entryBytes * meta.entryCount },
        (_, i) => bindings.table_context_byte(handle, id, i));
      return { ...meta, entries };
    },
  });
  tableHandles.set(context, { bindings, handle });
  return context;
}

class TableLoadSession {
  #bindings;
  #port;
  #capacity;
  #context = null;

  constructor(bindings, options) {
    if (!bindings.table_loader_new) {
      throw new CodecError('UnsupportedFeature', 'Codec artifact does not support table specification streams');
    }
    this.#bindings = bindings;
    const { inputChunkSize } = capacities(options);
    this.#capacity = inputChunkSize;
    const args = [inputChunkSize, ...limits(options)];
    if (options.base === undefined) {
      this.#port = bindings.table_loader_new(...args);
    } else {
      this.#port = bindings.table_loader_new_with_base(tableHandle(bindings, options.base), ...args);
    }
  }

  get context() { return this.#context; }

  step(chunk) {
    if (chunk !== null && (!(chunk instanceof Uint8Array) || chunk.length > this.#capacity)) {
      throw new CodecError('InvalidArgument', `Expected at most ${this.#capacity} table stream bytes`);
    }
    const b = this.#bindings;
    const port = this.#port;
    const length = chunk?.length ?? 0;
    for (let i = 0; i < length; i++) b.table_loader_set(port, i, chunk[i]);
    const status = b.table_loader_step(port, length, chunk === null ? 1 : 0);
    const consumed = b.table_loader_consumed(port);
    if (status < 0) {
      throw new CodecError(errors[-status], b.table_loader_message(port), { consumed, produced: 0 });
    }
    if (status === 3) this.#context ??= wrapTableContext(b, b.table_loader_context(port));
    return { status: states[status], consumed };
  }

  cancel() { this.#bindings.table_loader_cancel(this.#port); }
}

export function loadTableStream(core, bytes, options = {}) {
  if (!(bytes instanceof Uint8Array)) throw new CodecError('InvalidArgument', 'Expected Uint8Array input');
  if (!core.createTableLoader) throw new CodecError('UnsupportedFeature', 'Codec does not support table specification streams');
  const loader = core.createTableLoader(options);
  const { inputChunkSize } = capacities(options);
  for (let offset = 0; offset < bytes.length; offset += inputChunkSize) {
    loader.step(bytes.subarray(offset, offset + inputChunkSize));
  }
  loader.step(null);
  return loader.context;
}

function decodedSampleArray(format = 'u16') {
  if (format === 'u16') return Uint16Array;
  if (format === 'u32') return Uint32Array;
  throw new CodecError('InvalidArgument', 'sampleFormat must be u16 or u32');
}

class Session {
  #bindings;
  #backend;
  #port;
  #frame;
  #frameInfo = null;
  #components = null;
  #scans = null;
  #currentScan = null;
  #structure = null;
  #rowMeta = null;
  #preset = null;
  #encoding;
  #DecodedSamples;
  #capacity;
  #outputCapacity;
  #offset = 0;
  #length = 0;
  #eof = false;
  #status = 'NeedInput';

  constructor(bindings, frame, options, backend = 'wasm-gc') {
    this.#bindings = bindings;
    this.#backend = backend;
    this.#encoding = frame !== null;
    this.#frame = frame;
    const { inputChunkSize, outputChunkSize } = capacities(options);
    this.#capacity = inputChunkSize;
    this.#outputCapacity = outputChunkSize;
    const budget = limits(options);
    const tables = options.tableContext;
    const handle = tables === undefined ? undefined : tableHandle(bindings, tables);
    if (this.#encoding) {
      if (frame.mappingSelectors !== undefined) {
        throw new CodecError('UnsupportedFeature', 'Encoding requires explicit mappings and coding-domain indices');
      }
      const frameValues = ['width', 'height', 'bits'].map((key) => integer(frame[key], key, 0));
      const near = integer(frame.near ?? 0, 'near', 0, 255);
      const deferHeight = options.deferHeight ?? false;
      if (typeof deferHeight !== 'boolean') throw new CodecError('InvalidArgument', 'deferHeight must be a boolean');
      if (frame.components !== undefined || frame.scans !== undefined || (frame.pointTransform ?? 0) !== 0
        || frame.restartInterval !== undefined || handle !== undefined || deferHeight) {
        if (frame.components !== undefined && (!Array.isArray(frame.components) || frame.components.length === 0)) {
          throw new CodecError('InvalidArgument', 'frame.components must be a non-empty array');
        }
        const multi = normalizeMultiEncode(frame, budget[3]);
        if (!bindings.encoder_builder_new) {
          throw new CodecError('UnsupportedFeature', 'Codec artifact does not support multi-component encoding');
        }
        if (handle !== undefined && !bindings.encoder_builder_build_with_tables) {
          throw new CodecError('UnsupportedFeature', 'Codec artifact does not support abbreviated image encoding');
        }
        const builder = bindings.encoder_builder_new(...frameValues, inputChunkSize, outputChunkSize, ...budget);
        if (deferHeight) {
          if (!bindings.encoder_builder_defer_height) {
            throw new CodecError('UnsupportedFeature', 'Codec artifact does not support deferred height encoding');
          }
          bindings.encoder_builder_defer_height(builder);
        }
        for (const c of multi.components) {
          bindings.encoder_builder_component(builder, c.id, c.hSampling, c.vSampling);
        }
        for (const s of multi.scans) {
          if (bindings.encoder_builder_scan_begin) {
            bindings.encoder_builder_scan_begin(builder, s.interleave, s.near, s.pointTransform, ...s.presetValues);
            for (const cid of s.componentIds) {
              bindings.encoder_builder_scan_component(builder, cid);
            }
          } else {
            if (s.componentIds.length !== 1 || s.interleave !== 0 || s.pointTransform !== 0) {
              throw new CodecError('UnsupportedFeature', 'Codec artifact does not support interleaved scans or point transform');
            }
            bindings.encoder_builder_scan(builder, s.componentIds[0], s.near, ...s.presetValues);
          }
          if (s.restartInterval) {
            if (!bindings.encoder_builder_restart_interval) {
              throw new CodecError('UnsupportedFeature', 'Codec artifact does not support restart intervals');
            }
            bindings.encoder_builder_restart_interval(builder, s.restartInterval >>> 16, s.restartInterval & 0xffff);
          }
          if (s.mappings) {
            if (!bindings.encoder_builder_mapping_begin || !bindings.encoder_builder_mapping_entry
              || !bindings.encoder_builder_mapping_selector) {
              throw new CodecError('UnsupportedFeature', 'Codec artifact does not support embedded mapping encoding');
            }
            for (const tid of s.mappings.selectors) bindings.encoder_builder_mapping_selector(builder, tid);
            for (const { id, entryBytes, entries } of s.mappings.definitions) {
              if (entryBytes !== 1 && !bindings.encoder_builder_mapping_begin_width) {
                throw new CodecError('UnsupportedFeature', 'Codec artifact does not support multi-byte mapping encoding');
              }
              const allocated = entryBytes === 1
                ? bindings.encoder_builder_mapping_begin(builder, id, entries.length)
                : bindings.encoder_builder_mapping_begin_width(builder, id, entryBytes, entries.length);
              if (!allocated) {
                throw new CodecError('ResourceLimit', 'metadata segment budget');
              }
              for (let i = 0; i < entries.length; i++) {
                bindings.encoder_builder_mapping_entry(builder, i, entries[i]);
              }
            }
          }
        }
        this.#port = handle === undefined
          ? bindings.encoder_builder_build(builder)
          : bindings.encoder_builder_build_with_tables(builder, handle);
        const code = bindings.encoder_status(this.#port);
        if (code < 0) throw new CodecError(errors[-code], bindings.encoder_message(this.#port));
        this.#components = multi.components;
        this.#frameInfo = Object.freeze({ width: frameValues[0], height: frameValues[1], bits: frameValues[2], components: multi.components });
        const reportScanPresets = bindings.encoder_scan_preset && multi.scans.some((scan) => scan.pointTransform || scan.mappings);
        const activeTableWidths = new Map(tables?.tables.map(table => [table.id, table.entryBytes]));
        this.#scans = Object.freeze(multi.scans.map((s, scanIndex) => {
          for (const table of s.mappings?.definitions ?? []) activeTableWidths.set(table.id, table.entryBytes);
          const mappingSelectors = s.mappings?.selectors.some(Boolean) ? s.mappings.selectors : undefined;
          const componentIndices = Object.freeze(s.componentIds.map((cid) => multi.components.findIndex((c) => c.id === cid)));
          const componentIds = Object.freeze([...s.componentIds]);
          const preset = reportScanPresets && resolvedFrame({ bits: frameValues[2], near: s.near },
            (port, near, field) => bindings.encoder_scan_preset(port, scanIndex, near, field), this.#port).preset;
          return Object.freeze({
            scanIndex,
            componentIndex: componentIndices[0],
            componentId: componentIds[0],
            componentIndices,
            componentIds,
            near: s.near,
            interleave: s.interleave,
            pointTransform: s.pointTransform,
            ...(s.restartInterval ? { restartInterval: s.restartInterval } : {}),
            ...(mappingSelectors ? {
              mappingSelectors,
              mappingEntryBytes: Object.freeze(mappingSelectors.map(tid => activeTableWidths.get(tid) ?? 0)),
            } : {}),
            ...(preset ? { preset } : {}),
          });
        }));
        const first = this.#scans[0];
        const resolved = resolvedFrame({
          width: frameValues[0], height: frameValues[1], bits: frameValues[2], near: first.near,
          ...(first.pointTransform ? { pointTransform: first.pointTransform } : {}),
          ...(first.mappingSelectors ? { mappingSelectors: first.mappingSelectors } : {}),
          ...(first.interleave ? { interleave: first.interleave } : {}),
        }, bindings.encoder_preset, this.#port);
        this.#frame = multi.components.length > 1
          ? Object.freeze({ ...resolved.frame, components: multi.components, scans: this.#scans })
          : resolved.frame;
        this.#preset = resolved.preset;
      } else {
        if (frame.interleave === 2) {
          throw new CodecError('InvalidArgument', 'Sample interleave requires multiple frame components');
        }
        const preset = requestedPreset(frame);
        const args = [...frameValues, near, inputChunkSize, outputChunkSize, ...budget];
        if (bindings.encoder_new_with_preset) {
          this.#port = bindings.encoder_new_with_preset(...args, ...preset);
        } else {
          if (preset.some(Boolean)) throw new CodecError('UnsupportedFeature', 'Codec artifact does not support custom presets');
          this.#port = bindings.encoder_new(...args);
        }
        const code = bindings.encoder_status(this.#port);
        if (code < 0) throw new CodecError(errors[-code], bindings.encoder_message(this.#port));
        const resolved = resolvedFrame(frame, bindings.encoder_preset, this.#port);
        this.#frame = resolved.frame;
        this.#preset = resolved.preset;
        this.#components = Object.freeze([Object.freeze({ id: 1, hSampling: 1, vSampling: 1 })]);
        this.#frameInfo = Object.freeze({ width: frameValues[0], height: frameValues[1], bits: frameValues[2], components: this.#components });
        this.#scans = Object.freeze([Object.freeze({ scanIndex: 0, componentIndex: 0, componentId: 1, near, interleave: 0, pointTransform: 0 })]);
      }
    } else {
      this.#DecodedSamples = decodedSampleArray(options.sampleFormat);
      const opaque = options.allowOpaqueMapping;
      const allowHeightRedefinition = options.allowHeightRedefinition ?? false;
      if (typeof allowHeightRedefinition !== 'boolean') {
        throw new CodecError('InvalidArgument', 'allowHeightRedefinition must be a boolean');
      }
      if (opaque && (!bindings.decoder_new_with_mapping || !bindings.decoder_opaque_byte || !bindings.decoder_row_mapping_entry_bytes)) {
        throw new CodecError('UnsupportedFeature', 'Codec artifact does not support opaque mapping output');
      }
      if (allowHeightRedefinition) {
        const factory = handle !== undefined
          ? bindings.decoder_new_with_tables_and_height_redefinition
          : bindings.decoder_new_with_height_redefinition;
        if (!factory) throw new CodecError('UnsupportedFeature', 'Codec artifact does not support DNL height redefinition');
        const args = [inputChunkSize, ...budget, opaque ? 1 : 0];
        this.#port = handle === undefined ? factory(...args) : factory(handle, ...args);
      } else if (handle !== undefined) {
        if (!bindings.decoder_new_with_tables) {
          throw new CodecError('UnsupportedFeature', 'Codec artifact does not support abbreviated image decoding');
        }
        this.#port = bindings.decoder_new_with_tables(handle, inputChunkSize, ...budget, opaque ? 1 : 0);
      } else if (opaque) {
        this.#port = bindings.decoder_new_with_mapping(inputChunkSize, ...budget, 1);
      } else {
        this.#port = bindings.decoder_new(inputChunkSize, ...budget);
      }
    }
  }

  get frame() { return this.#frame; }
  get frameInfo() { return this.#frameInfo; }
  get components() { return this.#components; }
  get scans() { return this.#scans; }
  get currentScan() { return this.#currentScan; }
  get structure() { return this.#structure; }
  get rowMeta() { return this.#rowMeta; }
  get preset() { return this.#preset; }
  get remaining() { return this.#length - this.#offset; }
  get coreWorkspaceBytes() {
    return this.#encoding
      ? this.#bindings.encoder_workspace(this.#port)
      : this.#bindings.decoder_workspace(this.#port);
  }

  get deferredHeightStage() {
    return this.#encoding ? null
      : DEFERRED_HEIGHT_STAGES[this.#bindings.decoder_deferred_height_stage?.(this.#port) ?? 0];
  }

  get bridgeBufferBytes() {
    return this.#encoding ? this.#capacity * 4 + this.#outputCapacity : this.#capacity + this.#length;
  }

  #refreshDecodeMetadata(status) {
    const bindings = this.#bindings;
    const port = this.#port;
    const width = bindings.decoder_frame(port, 0);
    if (width === 0) return;
    const height = bindings.decoder_frame(port, 1);
    const bits = bindings.decoder_frame(port, 2);
    const near = bindings.decoder_current_scan ? bindings.decoder_current_scan(port, 3) : bindings.decoder_frame(port, 3);
    const activeNear = near >= 0 ? near : bindings.decoder_frame(port, 3);
    const activePt = bindings.decoder_current_scan ? Math.max(0, bindings.decoder_current_scan(port, 7)) : 0;
    if (this.#components === null) {
      const compCount = bindings.decoder_component_count ? bindings.decoder_component_count(port) : 1;
      const comps = bindings.decoder_component_field
        ? Array.from({ length: compCount }, (_, i) => Object.freeze({
            id: bindings.decoder_component_field(port, i, 0),
            hSampling: bindings.decoder_component_field(port, i, 1),
            vSampling: bindings.decoder_component_field(port, i, 2),
          }))
        : [Object.freeze({ id: 1, hSampling: 1, vSampling: 1 })];
      this.#components = Object.freeze(comps);
      this.#frameInfo = Object.freeze({ width, height, bits, components: this.#components });
    }
    const deliverMetadata = status === 'RowReady' || status === 'Done';
    const st = deliverMetadata ? readStructure(bindings, port, this.#frameInfo, this.#structure) : null;
    const scanIndex = bindings.decoder_current_scan ? bindings.decoder_current_scan(port, 0) : -1;
    const activeScan = st?.scans[scanIndex] ?? this.#scans?.[scanIndex];
    const baseFrame = {
      width,
      height,
      bits,
      near: activeNear,
      ...(activePt ? { pointTransform: activePt } : {}),
      ...(activeScan?.mappingSelectors ? { mappingSelectors: activeScan.mappingSelectors } : {}),
      ...(this.#components.length > 1 ? { components: this.#components } : {}),
    };
    const resolved = resolvedFrame(baseFrame, bindings.decoder_preset, port);
    this.#frame = resolved.frame;
    this.#preset = resolved.preset;

    if (deliverMetadata) {
      const sampleBytes = this.#DecodedSamples.BYTES_PER_ELEMENT;
      const endianness = sampleBytes === 4 ? 'host-u32' : 'host-u16';
      if (st) {
        this.#structure = st;
        this.#scans = st.scans;
      }
      if (bindings.decoder_current_scan) {
        if (scanIndex >= 0) {
          this.#currentScan = activeScan ?? null;
          if (status === 'RowReady') {
            const componentIndex = bindings.decoder_current_scan(port, 1);
            const slot = this.#currentScan?.componentIndices?.indexOf(componentIndex);
            const mappingSelector = this.#currentScan?.mappingSelectors?.[slot];
            const stride = bindings.decoder_current_row_width ? bindings.decoder_current_row_width(port) : width;
            const compHeight = bindings.decoder_component_field ? bindings.decoder_component_field(port, componentIndex, 4) : height;
            const entryBytes = bindings.decoder_row_mapping_entry_bytes?.(port) ?? 0;
            this.#rowMeta = Object.freeze({
              scanIndex,
              componentIndex,
              componentId: bindings.decoder_current_scan(port, 2),
              rowIndex: bindings.decoder_current_scan(port, 4),
              height: compHeight > 0 ? compHeight : height,
              near: activeNear,
              interleave: bindings.decoder_current_scan(port, 6),
              pointTransform: activePt,
              ...(mappingSelector ? { mappingSelector } : {}),
              preset: this.#preset,
              width: stride,
              stride,
              ...(entryBytes > 1
                ? { layout: 'opaque-planar', entryBytes, byteStride: stride * entryBytes, sampleBytes: entryBytes, endianness: 'table-order' }
                : { layout: 'planar', sampleBytes, endianness }),
            });
          }
        }
      } else if (status === 'RowReady') {
        this.#rowMeta = Object.freeze({
          scanIndex: 0, componentIndex: 0, componentId: 1, rowIndex: null, height,
          near: activeNear, interleave: 0, pointTransform: 0,
          preset: this.#preset, layout: 'planar', width, stride: width, sampleBytes, endianness,
        });
      }
    }
  }

  stage(input) {
    if (this.#status !== 'NeedInput' || this.remaining !== 0 || this.#eof) {
      throw new CodecError('InvalidArgument', 'The current input must be consumed before staging another chunk');
    }
    const expected = this.#encoding ? Uint16Array : Uint8Array;
    if (input !== null && (!(input instanceof expected) || input.length > this.#capacity)) {
      throw new CodecError('InvalidArgument', `Expected at most ${this.#capacity} ${expected.name} elements`);
    }
    this.#offset = 0;
    this.#length = input?.length ?? 0;
    this.#eof = input === null;
    const bindings = this.#bindings;
    const length = this.#length;
    if (this.#encoding) {
      let i = 0;
      const set8 = bindings.encoder_set8;
      if (set8) {
        const port = this.#port;
        for (; i + 15 < length; i += 16) {
          set8(
            port, i,
            input[i] | (input[i + 1] << 16),
            input[i + 2] | (input[i + 3] << 16),
            input[i + 4] | (input[i + 5] << 16),
            input[i + 6] | (input[i + 7] << 16),
            input[i + 8] | (input[i + 9] << 16),
            input[i + 10] | (input[i + 11] << 16),
            input[i + 12] | (input[i + 13] << 16),
            input[i + 14] | (input[i + 15] << 16),
          );
        }
      }
      const set = bindings.encoder_set;
      for (; i < length; i++) set(this.#port, i, input[i]);
    } else {
      let i = 0;
      const set8 = bindings.decoder_set8;
      if (set8) {
        const port = this.#port;
        for (; i + 31 < length; i += 32) {
          set8(
            port, i,
            input[i] | (input[i + 1] << 8) | (input[i + 2] << 16) | (input[i + 3] << 24),
            input[i + 4] | (input[i + 5] << 8) | (input[i + 6] << 16) | (input[i + 7] << 24),
            input[i + 8] | (input[i + 9] << 8) | (input[i + 10] << 16) | (input[i + 11] << 24),
            input[i + 12] | (input[i + 13] << 8) | (input[i + 14] << 16) | (input[i + 15] << 24),
            input[i + 16] | (input[i + 17] << 8) | (input[i + 18] << 16) | (input[i + 19] << 24),
            input[i + 20] | (input[i + 21] << 8) | (input[i + 22] << 16) | (input[i + 23] << 24),
            input[i + 24] | (input[i + 25] << 8) | (input[i + 26] << 16) | (input[i + 27] << 24),
            input[i + 28] | (input[i + 29] << 8) | (input[i + 30] << 16) | (input[i + 31] << 24),
          );
        }
      }
      const set = bindings.decoder_set;
      for (; i < length; i++) set(this.#port, i, input[i]);
      bindings.decoder_load(this.#port, length);
    }
    this.#status = 'Staged';
  }

  step() {
    const bindings = this.#bindings;
    const port = this.#port;
    const eof = this.#eof ? 1 : 0;
    const code = this.#encoding
      ? bindings.encoder_step(port, this.#offset, this.remaining, eof)
      : bindings.decoder_step(port, this.#offset, this.remaining, eof);
    const consumed = this.#encoding ? bindings.encoder_consumed(port) : bindings.decoder_consumed(port);
    const produced = this.#encoding ? bindings.encoder_produced(port) : 0;
    this.#offset += consumed;
    if (code < 0) {
      this.#status = 'Error';
      const message = this.#encoding ? bindings.encoder_message(port) : bindings.decoder_message(port);
      const loc = !this.#encoding ? readErrorLocation(bindings, port) : undefined;
      throw new CodecError(errors[-code], message, { consumed, produced }, loc);
    }
    this.#status = states[code];
    this.#rowMeta = null;
    if (!this.#encoding) {
      this.#refreshDecodeMetadata(this.#status);
    } else if (bindings.encoder_scan_index) {
      const scanIndex = bindings.encoder_scan_index(port);
      if (scanIndex >= 0 && this.#scans?.[scanIndex] && bindings.encoder_preset) {
        const s = this.#scans[scanIndex];
        const near = s.near;
        const resolved = resolvedFrame({ width: this.#frameInfo.width, height: this.#frameInfo.height, bits: this.#frameInfo.bits, near }, bindings.encoder_preset, port);
        this.#preset = resolved.preset;
      }
    }
    let chunk;
    if (produced > 0) {
      chunk = new Uint8Array(produced);
      let i = 0;
      if (this.#backend === 'wasm-gc' && bindings.encoder_pack6) {
        const pack6 = bindings.encoder_pack6;
        for (; i + 5 < produced; i += 6) {
          const d = pack6(port, i);
          const lo = d | 0;
          const hi = ((d - (lo >>> 0)) * INV_2_32) | 0;
          chunk[i] = lo & 255;
          chunk[i + 1] = (lo >>> 8) & 255;
          chunk[i + 2] = (lo >>> 16) & 255;
          chunk[i + 3] = lo >>> 24;
          chunk[i + 4] = hi & 255;
          chunk[i + 5] = hi >>> 8;
        }
      } else if (bindings.encoder_word) {
        const word = bindings.encoder_word;
        for (; i + 3 < produced; i += 4) {
          const w = word(port, i);
          chunk[i] = w & 255;
          chunk[i + 1] = (w >>> 8) & 255;
          chunk[i + 2] = (w >>> 16) & 255;
          chunk[i + 3] = w >>> 24;
        }
      }
      const getByte = bindings.encoder_byte;
      for (; i < produced; i++) chunk[i] = getByte(port, i);
    } else if (this.#rowMeta?.layout === 'opaque-planar') {
      chunk = new Uint8Array(this.#rowMeta.byteStride);
      for (let i = 0; i < chunk.length; i++) chunk[i] = bindings.decoder_opaque_byte(port, i);
    } else if (!this.#encoding && this.#status === 'RowReady') {
      const width = this.#rowMeta?.stride ?? (bindings.decoder_current_row_width ? bindings.decoder_current_row_width(port) : this.#frame.width);
      chunk = new this.#DecodedSamples(width);
      let i = 0;
      const narrow = this.#DecodedSamples === Uint16Array;
      const transformed = this.#rowMeta?.pointTransform > 0;
      if (narrow && !transformed && bindings.decoder_pack3) {
        const pack3 = bindings.decoder_pack3;
        for (; i + 2 < width; i += 3) {
          const d = pack3(port, i);
          const lo = d | 0;
          chunk[i] = lo & 0xffff;
          chunk[i + 1] = lo >>> 16;
          chunk[i + 2] = ((d - (lo >>> 0)) * INV_2_32) | 0;
        }
      } else if (narrow && !transformed && bindings.decoder_pair) {
        const pair = bindings.decoder_pair;
        for (; i + 1 < width; i += 2) {
          const p = pair(port, i);
          chunk[i] = p & 0xffff;
          chunk[i + 1] = p >>> 16;
        }
      }
      const getSample = bindings.decoder_sample;
      if (narrow && transformed) {
        for (; i < width; i++) {
          const sample = getSample(port, i);
          if (sample > 65535) {
            this.#status = 'Error';
            throw new CodecError('UnsupportedFeature', 'Point transform reconstruction exceeds Uint16 output range', { consumed, produced: 0 });
          }
          chunk[i] = sample;
        }
      } else {
        for (; i < width; i++) chunk[i] = getSample(port, i);
      }
    }
    const elements = this.#rowMeta?.layout === 'opaque-planar' ? this.#rowMeta.width : (chunk?.length ?? 0);
    return { status: this.#status, consumed, produced: elements, chunk, rowMeta: this.#rowMeta ?? undefined };
  }

  cancel() {
    const cancel = this.#encoding ? this.#bindings.encoder_cancel : this.#bindings.decoder_cancel;
    cancel(this.#port);
  }
}

function checkedAbort(signal, session) {
  if (signal?.aborted) {
    session.cancel();
    throw new CodecError('Cancelled', 'Operation cancelled');
  }
}

function interruptible(invoke, signal) {
  if (!signal) return invoke();
  if (signal.aborted) throw new CodecError('Cancelled', 'Operation cancelled');
  const value = invoke();
  if (!value || typeof value.then !== 'function') return value;
  return new Promise((resolve, reject) => {
    const cancel = () => reject(new CodecError('Cancelled', 'Operation cancelled'));
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    Promise.resolve(value).then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}

async function stream(core, options, encoding, prepareRead) {
  let start = performance.now();
  const session = encoding ? core.createEncoder(options.frame, options) : core.createDecoder(options);
  const { inputChunkSize } = capacities(options);
  const stats = {
    inputUnit: encoding ? 'samples' : 'bytes',
    outputUnit: encoding ? 'bytes' : 'samples',
    inputConsumed: 0, outputProduced: 0, rows: 0,
    coreWorkspaceBytes: 0, bridgeBufferPeakBytes: 0,
    inputQueueBytes: 0, outputQueueBytes: 0, inputPeakBytes: 0, outputPeakBytes: 0,
    firstRowInputConsumed: null, firstRowMs: null, elapsedMs: 0,
  };
  const snapshot = () => ({ ...stats, elapsedMs: performance.now() - start });
  const wait = (callback) => interruptible(callback, options.signal);
  const elementBytes = encoding ? 2 : 1;
  const recordBuffers = () => {
    stats.inputQueueBytes = session.remaining * elementBytes;
    stats.coreWorkspaceBytes = Math.max(stats.coreWorkspaceBytes, session.coreWorkspaceBytes);
    stats.bridgeBufferPeakBytes = Math.max(stats.bridgeBufferPeakBytes, session.bridgeBufferBytes);
  };
  let lastScanCompleted = -1;
  try {
    let read = (size) => options.read(size);
    if (prepareRead) {
      const packingStart = performance.now();
      read = prepareRead(session);
      // The stream timer excludes host conversion.
      start += performance.now() - packingStart;
    }
    for (;;) {
      checkedAbort(options.signal, session);
      const next = session.step();
      stats.inputConsumed += next.consumed;
      stats.outputProduced += next.produced;
      const deferredStage = session.deferredHeightStage;
      if (deferredStage || stats.deferredHeightStage !== undefined) stats.deferredHeightStage = deferredStage;
      recordBuffers();
      stats.outputQueueBytes = next.chunk?.byteLength ?? 0;
      stats.outputPeakBytes = Math.max(stats.outputPeakBytes, stats.outputQueueBytes);
      if (next.status === 'RowReady') {
        if (stats.rows === 0) {
          stats.firstRowInputConsumed = stats.inputConsumed;
          stats.firstRowMs = performance.now() - start;
        }
        stats.rows++;
      }
      if (next.chunk !== undefined) {
        if (encoding) await wait(() => options.onBytes(next.chunk, snapshot(), session.preset));
        else if (options.onRow) {
          const meta = next.rowMeta ?? next.metadata;
          const rowIndex = meta?.rowIndex ?? (stats.rows - 1);
          await wait(() => options.onRow(next.chunk, rowIndex, session.frame, snapshot(), session.preset, meta));
        }
      }
      if (!encoding && options.onScanComplete && session.scans) {
        while (lastScanCompleted + 1 < session.scans.length && session.scans[lastScanCompleted + 1].completed) {
          lastScanCompleted++;
          await wait(() => options.onScanComplete(session.scans[lastScanCompleted], snapshot(), session.structure));
        }
      }
      checkedAbort(options.signal, session);
      stats.outputQueueBytes = 0;
      if (options.onProgress) await wait(() => options.onProgress(snapshot(), session.frame, session.preset, session.structure));
      if (next.status === 'Done') {
        if (!encoding && options.trailing !== 'allow') {
          if (session.remaining !== 0) throw new CodecError('TrailingData', 'Unexpected data after EOI');
          let tail;
          do {
            checkedAbort(options.signal, session);
            tail = await wait(() => options.read(1));
          } while (tail !== null && tail.length === 0);
          if (tail !== null) throw new CodecError('TrailingData', 'Unexpected data after EOI');
        }
        return {
          frame: session.frame,
          frameInfo: session.frameInfo ?? undefined,
          components: session.components ?? undefined,
          scans: session.scans ?? undefined,
          structure: session.structure ?? undefined,
          preset: session.preset,
          stats: snapshot(),
        };
      }
      if (next.status === 'NeedInput') {
        const chunk = await wait(() => read(inputChunkSize));
        checkedAbort(options.signal, session);
        session.stage(chunk);
        recordBuffers();
        stats.inputPeakBytes = Math.max(stats.inputPeakBytes, chunk?.byteLength ?? 0);
      }
    }
  } catch (error) {
    session.cancel();
    throw error;
  }
}

export function encodeStream(core, options) { return stream(core, options, true); }
export function decodeStream(core, options) { return stream(core, options, false); }

function readArray(array) {
  let offset = 0;
  return (size) => {
    if (offset === array.length) return null;
    const start = offset;
    offset = Math.min(offset + size, array.length);
    return array.subarray(start, offset);
  };
}

async function collectEncoded(core, options, prepareRead) {
  const chunks = [];
  const result = await stream(core, {
    ...options, onBytes: (chunk) => chunks.push(chunk),
  }, true, prepareRead);
  const bytes = new Uint8Array(result.stats.outputProduced);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return { ...result, bytes };
}

export async function encodeImage(core, frame, samples, options = {}) {
  if (!(samples instanceof Uint16Array)) throw new CodecError('InvalidArgument', 'Expected Uint16Array samples');
  return collectEncoded(core, { ...options, frame, read: readArray(samples) });
}

function packPlanes(frame, scans, input, dims) {
  const samples = new Uint16Array(dims.total);
  let outOffset = 0;
  for (const scan of scans) {
    const indices = scan.componentIndices ?? [scan.componentIndex];
    if (scan.interleave === 0) {
      const plane = input[indices[0]];
      samples.set(plane, outOffset);
      outOffset += plane.length;
    } else if (scan.interleave === 1) {
      const mcuRows = ceilDiv(frame.height, dims.maxV);
      for (let m = 0; m < mcuRows; m++) {
        for (const ci of indices) {
          const width = dims.widths[ci];
          const verticalSampling = frame.components[ci].vSampling;
          const firstRow = m * verticalSampling;
          const rowEnd = Math.min(firstRow + verticalSampling, dims.heights[ci]);
          for (let y = firstRow; y < rowEnd; y++) {
            const start = y * width;
            samples.set(input[ci].subarray(start, start + width), outOffset);
            outOffset += width;
          }
        }
      }
    } else {
      const first = indices[0];
      const planeSize = dims.widths[first] * dims.heights[first];
      for (let sample = 0; sample < planeSize; sample++) {
        for (const ci of indices) samples[outOffset++] = input[ci][sample];
      }
    }
  }
  return samples;
}

export async function encodePlanarImage(core, frame, input, options = {}) {
  if (frame === null || typeof frame !== 'object' || Array.isArray(frame)) {
    throw new CodecError('InvalidArgument', 'Expected a frame object');
  }
  const interleave = integer(frame.interleave ?? 0, 'interleave', 0, 2);
  if (interleave > 0 && frame.components === undefined && frame.scans === undefined) {
    throw new CodecError('InvalidArgument', 'Interleaved scans require multiple components');
  }
  if (!(input instanceof Uint16Array) && !Array.isArray(input)) {
    throw new CodecError('InvalidArgument', 'Expected planar Uint16Array or array of per-component Uint16Array planes');
  }
  let hostConversionBufferBytes = 0;
  const result = await collectEncoded(core, { ...options, frame }, (session) => {
    // The encoder validates the frame and normalizes every scan before packing.
    const info = session.frameInfo;
    const dims = componentDimensions(info);
    if (input instanceof Uint16Array) {
      if (input.length !== dims.total) {
        throw new CodecError('InvalidArgument', `Expected ${dims.total} samples, received ${input.length}`);
      }
      return readArray(input);
    }
    if (input.length !== info.components.length || !dims.widths.every((width, i) =>
      input[i] instanceof Uint16Array && input[i].length === width * dims.heights[i])) {
      throw new CodecError('InvalidArgument', 'Expected one Uint16Array plane of the declared size per component');
    }
    const samples = packPlanes(info, session.scans, input, dims);
    hostConversionBufferBytes = samples.byteLength;
    return readArray(samples);
  });
  return { ...result, hostConversionBufferBytes };
}

export async function decodeImage(core, bytes, options = {}) {
  if (options.allowOpaqueMapping) {
    throw new CodecError('InvalidArgument', 'Use decodeStream for opaque mapping rows');
  }
  if (!(bytes instanceof Uint8Array)) throw new CodecError('InvalidArgument', 'Expected Uint8Array input');
  const DecodedSamples = decodedSampleArray(options.sampleFormat);
  let samples;
  let dims;
  const result = await decodeStream(core, {
    ...options, read: readArray(bytes), onRow: (row, index, frame, _stats, _preset, meta) => {
      if (!dims) {
        dims = componentDimensions(frame);
        samples = new DecodedSamples(dims.total);
      }
      const compIdx = meta?.componentIndex ?? 0;
      const rowIdx = meta?.rowIndex ?? index;
      samples.set(row, dims.offsets[compIdx] + rowIdx * dims.widths[compIdx]);
    },
  });
  return { ...result, samples };
}

export async function decodePlanarImage(core, bytes, options = {}) {
  const result = await decodeImage(core, bytes, options);
  const dims = componentDimensions(result.frameInfo ?? result.frame);
  const planes = dims.widths.map((cw, c) =>
    result.samples.subarray(dims.offsets[c], dims.offsets[c] + cw * dims.heights[c]));
  return { ...result, planes };
}

export async function inspectStream(core, bytes, options = {}) {
  if (!(bytes instanceof Uint8Array)) throw new CodecError('InvalidArgument', 'Expected Uint8Array input');
  const sampleFormat = options.onRow ? 'u16' : 'u32';
  return decodeStream(core, { sampleFormat, ...options, read: readArray(bytes) });
}
