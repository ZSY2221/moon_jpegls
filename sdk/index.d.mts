export type Backend = 'js' | 'wasm-gc';
export type DecodeSampleFormat = 'u16' | 'u32';
export type DecodedSamples<Format extends DecodeSampleFormat = 'u16'> =
  Format extends 'u32' ? Uint32Array : Uint16Array;
export type DecodeSampleOptions<Format extends DecodeSampleFormat = 'u16'> =
  (Format extends 'u32' ? { sampleFormat: 'u32' } : { sampleFormat?: 'u16' }) & {
    /** Stage the first scan of a positive-height frame to permit DNL redefinition. */
    allowHeightRedefinition?: boolean;
  };
type RowFormat<Output> = Output extends Uint32Array ? 'u32' : 'u16';
export type Status = 'NeedInput' | 'NeedOutput' | 'RowReady' | 'Done';
export type ErrorCode = 'InvalidData' | 'UnsupportedFeature' | 'ResourceLimit' | 'Truncated'
  | 'InvalidArgument' | 'Cancelled' | 'TrailingData' | 'RuntimeError';

export interface Preset {
  readonly maxval: number;
  readonly t1: number;
  readonly t2: number;
  readonly t3: number;
  readonly reset: number;
}

export interface ComponentSpec {
  readonly id: number;
  readonly hSampling?: number;
  readonly vSampling?: number;
}

export interface EmbeddedMappingDefinition {
  readonly id: number;
  /** Bytes per entry. Defaults to 1. */
  readonly entryBytes?: number;
  /** Whole entries in index order, with opaque bytes within each entry. */
  readonly entries: Uint8Array | readonly number[];
}

export interface ScanMappings {
  /** SOS component order. Zero denotes identity; an empty list selects identity throughout. */
  readonly selectors: readonly number[];
  /** Emitted before the SOS. An existing ID may be replaced. */
  readonly definitions?: readonly EmbeddedMappingDefinition[];
}

export interface ScanSpec {
  readonly componentId?: number;
  readonly componentIds?: readonly number[];
  /** 0: one component per scan, 1: line-interleaved, 2: sample-interleaved. */
  readonly interleave?: number;
  /** SOS Pt (0–15). Input samples remain in the original domain. */
  readonly pointTransform?: number;
  /** MCUs per restart interval. Zero disables restarts in this scan. */
  readonly restartInterval?: number;
  /** NEAR in the entropy-coded sample domain. */
  readonly near?: number;
  /** Samples for mapped components are coded indices. NEAR applies to these indices. */
  readonly mappings?: ScanMappings;
  readonly maxval?: number;
  readonly preset?: Partial<Omit<Preset, 'maxval'>>;
}

export interface ScanInfo {
  readonly scanIndex: number;
  readonly componentIndex: number;
  readonly componentId: number;
  readonly componentIndices?: readonly number[];
  readonly componentIds?: readonly number[];
  /** SOS mapping selectors in component order. Zero denotes identity. */
  readonly mappingSelectors?: readonly number[];
  /** Bytes per entry selected for each SOS component. Zero denotes identity. */
  readonly mappingEntryBytes?: readonly number[];
  readonly near: number;
  readonly interleave: number;
  readonly pointTransform: number;
  readonly restartInterval?: number;
  readonly restartCount?: number;
  readonly preset?: Preset;
  readonly rows?: number;
  readonly completed?: boolean;
  readonly headerOffset?: number;
  readonly entropyOffset?: number;
  readonly endOffset?: number;
}

export interface MarkerRecord {
  readonly code: number;
  readonly offset: number;
  readonly length: number;
  readonly scanIndex: number;
  readonly detail: number;
}

export interface FrameInfo {
  readonly width: number;
  readonly height: number;
  readonly bits: number;
  readonly components: readonly ComponentSpec[];
}

export interface StreamStructure {
  readonly soiOffset: number;
  readonly sofOffset: number;
  readonly sofLength: number;
  readonly eoiOffset: number;
  readonly frame: FrameInfo;
  readonly scans: readonly ScanInfo[];
  readonly markers: readonly MarkerRecord[];
}

export interface ErrorLocation {
  readonly scanIndex: number;
  readonly componentId: number;
  /** Observed marker code, or 0 when no code was read. */
  readonly marker: number;
  /** Zero-based offset of the marker prefix or error position. */
  readonly offset: number;
}

export interface RowMeta<Format extends DecodeSampleFormat = 'u16'> {
  readonly scanIndex: number;
  readonly componentIndex: number;
  readonly componentId: number;
  readonly rowIndex: number | null;
  readonly height?: number;
  /** NEAR in the entropy-coded sample domain. */
  readonly near: number;
  readonly interleave?: number;
  readonly pointTransform?: number;
  /** Nonzero SOS table ID when this row contains mapped samples. */
  readonly mappingSelector?: number;
  readonly preset: Preset | null;
  readonly layout: 'planar';
  readonly width?: number;
  readonly stride: number;
  readonly sampleBytes: Format extends 'u32' ? 4 : 2;
  readonly endianness: Format extends 'u32' ? 'host-u32' : 'host-u16';
}

export interface OpaqueRowMeta extends Omit<RowMeta, 'sampleBytes' | 'endianness' | 'layout' | 'width'> {
  readonly layout: 'opaque-planar';
  readonly width: number;
  readonly entryBytes: number;
  readonly sampleBytes: number;
  readonly byteStride: number;
  readonly endianness: 'table-order';
}

export interface Frame {
  readonly width: number;
  readonly height: number;
  readonly bits: number;
  /** NEAR in the entropy-coded sample domain. */
  readonly near: number;
  readonly interleave?: number;
  /** SOS Pt (0–15). Per-scan Pt takes precedence when supplied. */
  readonly pointTransform?: number;
  /** Default MCUs per restart interval. Individual scans can override it. */
  readonly restartInterval?: number;
  /** Mapping selectors of the active decoded scan, present when used. */
  readonly mappingSelectors?: readonly number[];
  /** Effective MAXVAL in the entropy-coded sample domain. */
  readonly maxval?: number;
  readonly preset?: Partial<Omit<Preset, 'maxval'>>;
  readonly components?: readonly (ComponentSpec | number)[];
  readonly scans?: readonly (ScanSpec | number)[];
}

export interface Limits {
  maxWidth?: number;
  maxHeight?: number;
  maxPixels?: number;
  /** Cumulative wire bytes of APPn, COM, LSE1, LSE2/3 and supported DRI. */
  maxMetadataBytes?: number;
}

export interface SessionOptions {
  inputChunkSize?: number;
  outputChunkSize?: number;
  limits?: Limits;
  /** Installs a completed C.4 snapshot from this codec for C.3 image setup. */
  tableContext?: TableContext;
}

export type DecoderSessionOptions<Format extends DecodeSampleFormat = 'u16'> =
  SessionOptions & DecodeSampleOptions<Format>;

export interface EncoderSessionOptions extends SessionOptions {
  /** Writes the frame height after the first scan in a DNL marker. */
  deferHeight?: boolean;
}

export interface Step<Output, Meta = RowMeta<RowFormat<Output>>> {
  status: Status;
  consumed: number;
  produced: number;
  chunk?: Output;
  rowMeta?: Meta;
}

export class CodecError extends Error {
  code: ErrorCode;
  progress?: Pick<Step<never>, 'consumed' | 'produced'>;
  location?: ErrorLocation;
  constructor(
    code: ErrorCode,
    message: string,
    progress?: Pick<Step<never>, 'consumed' | 'produced'>,
    location?: ErrorLocation,
  );
}

export interface Session<Input, Output, Meta = RowMeta<RowFormat<Output>>> {
  readonly deferredHeightStage?: DeferredHeightStage | null;
  readonly frame: Frame | null;
  readonly frameInfo: FrameInfo | null;
  readonly components: readonly ComponentSpec[] | null;
  readonly scans: readonly ScanInfo[] | null;
  readonly currentScan: ScanInfo | null;
  readonly structure: StreamStructure | null;
  readonly rowMeta: Meta | null;
  readonly preset: Preset | null;
  readonly remaining: number;
  readonly coreWorkspaceBytes: number;
  readonly bridgeBufferBytes: number;
  stage(input: Input | null): void;
  step(): Step<Output, Meta>;
  cancel(): void;
}

export interface TableInfo {
  readonly id: number;
  readonly entryBytes: number;
  readonly entryCount: number;
}

export interface TableContext {
  readonly tables: readonly TableInfo[];
  readonly rawPreset: Preset | null;
  readonly retainedTableBytes: number;
  /** Returns an owned copy of the table bytes. */
  getTable(id: number): (TableInfo & { entries: Uint8Array }) | undefined;
}

export interface TableLoadOptions extends Pick<SessionOptions, 'inputChunkSize' | 'limits'> {
  /** A completed snapshot from the same loaded codec. */
  base?: TableContext;
}

export interface TableLoadSession {
  readonly context: TableContext | null;
  /** Pass null to confirm EOF and publish the completed snapshot. */
  step(chunk: Uint8Array | null): { status: 'NeedInput' | 'Done'; consumed: number };
  cancel(): void;
}

export function loadTableStream(core: TableCapableCore, bytes: Uint8Array, options?: TableLoadOptions): TableContext;

export interface Core {
  readonly backend: Backend;
  readonly loadMs: number;
  createEncoder(frame: Frame, options?: EncoderSessionOptions): Session<Uint16Array, Uint8Array>;
  createDecoder(options: DecoderSessionOptions<'u32'> & { allowOpaqueMapping: true }):
    Session<Uint8Array, Uint32Array | Uint8Array, RowMeta<'u32'> | OpaqueRowMeta>;
  createDecoder(options: DecoderSessionOptions & { allowOpaqueMapping: true }):
    Session<Uint8Array, Uint16Array | Uint8Array, RowMeta | OpaqueRowMeta>;
  createDecoder(options: DecoderSessionOptions<'u32'>): Session<Uint8Array, Uint32Array>;
  createDecoder(options?: DecoderSessionOptions): Session<Uint8Array, Uint16Array>;
}

export interface TableCapableCore extends Core {
  createTableLoader(options?: TableLoadOptions): TableLoadSession;
}

export interface PhysicalBudget {
  readonly near: number;
  readonly maxval: number;
  readonly scale: string;
  readonly offset: string;
  readonly epsilon: string;
  physicalError(sampleError: number): string;
  physicalValue(sample: number): string;
}

export interface PhysicalBudgetCapableCore extends TableCapableCore {
  createPhysicalBudget(maxval: number, scale: string, offset: string, epsilon: string): PhysicalBudget;
}

export interface RasterScanBudget {
  id: number;
  scale: string;
  offset: string;
  epsilon: string;
}

export interface RasterScanGroup {
  componentIds: readonly number[];
  interleave: 0 | 1 | 2;
}

export interface RasterScanRequest {
  width: number;
  height: number;
  bits: number;
  maxval: number;
  /** Two to four unsigned components in SOF order, with H=V=1. */
  components: readonly RasterScanBudget[];
  /** Optional additional complete grouping, with NEAR computed by the planner. */
  manual?: readonly RasterScanGroup[];
}

export interface RasterScanPlan {
  /** Identifies ordered scan settings within a fixed input snapshot. */
  id: string;
  strategy: 'independent' | 'line' | 'sample' | 'equal-line' | 'equal-sample' | 'manual';
  scans: (RasterScanGroup & { near: number; pointTransform: 0; limitingComponentIds: number[] })[];
  /** Exact bounds in SOF order and in the respective component's own unit. */
  components: { id: number; nearLimit: number; actualNear: number; physicalErrorBound: string }[];
}

export interface RasterPlannerCore extends PhysicalBudgetCapableCore {
  planRasterScans(request: RasterScanRequest): RasterScanPlan[];
}

export type DeferredHeightStage = 'awaiting-height' | 'caching-first-scan' | 'replaying-first-scan';

export interface Stats {
  /** Observed while decoding a frame whose first scan is staged for deferred height. */
  deferredHeightStage?: DeferredHeightStage | null;
  inputUnit: 'samples' | 'bytes';
  outputUnit: 'samples' | 'bytes';
  inputConsumed: number;
  outputProduced: number;
  rows: number;
  coreWorkspaceBytes: number;
  bridgeBufferPeakBytes: number;
  inputQueueBytes: number;
  /**
   * SDK: current output chunk. Worker: allocated batch / unacknowledged output
   * ArrayBuffer payload (a short transferred view still owns its full buffer).
   * Excludes output retained by the consumer after ACK and JS object overhead.
   */
  outputQueueBytes: number;
  inputPeakBytes: number;
  /**
   * Monotonic output-payload high water. Worker batching also includes the
   * source row while copying it into the batch. This is not total heap/RSS.
   */
  outputPeakBytes: number;
  firstRowInputConsumed: number | null;
  firstRowMs: number | null;
  elapsedMs: number;
}

export type Awaitable<T> = T | Promise<T>;
export interface StreamOptions<Input> extends SessionOptions {
  read(size: number): Awaitable<Input | null>;
  onProgress?(stats: Stats, frame: Frame | null, preset: Preset | null, structure?: StreamStructure | null): Awaitable<void>;
  signal?: AbortSignal;
}

export interface EncodeOptions extends StreamOptions<Uint16Array> {
  frame: Frame;
  /** Writes the frame height after the first scan in a DNL marker. */
  deferHeight?: boolean;
  onBytes(bytes: Uint8Array, stats: Stats, preset: Preset | null): Awaitable<void>;
}

export type DecodeOptions<Format extends DecodeSampleFormat = 'u16'> =
  StreamOptions<Uint8Array> & DecodeSampleOptions<Format> & {
  trailing?: 'allow' | 'reject';
  onRow?(row: DecodedSamples<Format>, index: number, frame: Frame, stats: Stats, preset: Preset | null, rowMeta?: RowMeta<Format>): Awaitable<void>;
  onScanComplete?(scan: ScanInfo, stats: Stats, structure: StreamStructure | null): Awaitable<void>;
};

export type OpaqueDecodeOptions<Format extends DecodeSampleFormat = 'u16'> = Omit<DecodeOptions<Format>, 'onRow'> & {
  allowOpaqueMapping: true;
  onRow?(row: DecodedSamples<Format> | Uint8Array, index: number, frame: Frame, stats: Stats, preset: Preset | null,
    rowMeta?: RowMeta<Format> | OpaqueRowMeta): Awaitable<void>;
};

export function loadCore(options?: {
  backend?: Backend;
  url?: string | URL;
  module?: WebAssembly.Module;
  bytes?: BufferSource;
}): Promise<RasterPlannerCore>;
export interface StreamResult {
  frame: Frame;
  frameInfo?: FrameInfo;
  components?: readonly ComponentSpec[];
  scans?: readonly ScanInfo[];
  structure?: StreamStructure;
  preset: Preset | null;
  stats: Stats;
}
export function encodeStream(core: Core, options: EncodeOptions): Promise<StreamResult>;
export function decodeStream(core: Core, options: OpaqueDecodeOptions<'u32'>): Promise<StreamResult>;
export function decodeStream(core: Core, options: OpaqueDecodeOptions): Promise<StreamResult>;
export function decodeStream(core: Core, options: DecodeOptions<'u32'>): Promise<StreamResult>;
export function decodeStream(core: Core, options: DecodeOptions): Promise<StreamResult>;
export function encodeImage(core: Core, frame: Frame, samples: Uint16Array,
  options?: Omit<EncodeOptions, 'frame' | 'onBytes' | 'read'>): Promise<StreamResult & { bytes: Uint8Array }>;
export function componentDimensions(frame: Pick<Frame, 'width' | 'height' | 'components'>): {
  maxH: number;
  maxV: number;
  widths: number[];
  heights: number[];
  offsets: number[];
  total: number;
};
/**
 * An array holds one plane per declared component. A flat array already follows scan order:
 * full planes for ILV=0, lines for ILV=1, and one sample per SOS component at each pixel for ILV=2.
 */
export function encodePlanarImage(core: Core, frame: Frame, input: Uint16Array | readonly Uint16Array[],
  options?: Omit<EncodeOptions, 'frame' | 'onBytes' | 'read'>): Promise<StreamResult & { bytes: Uint8Array; hostConversionBufferBytes: number }>;
export function decodeImage(core: Core, bytes: Uint8Array,
  options: Omit<DecodeOptions<'u32'>, 'onRow' | 'read'>): Promise<StreamResult & { samples: Uint32Array }>;
export function decodeImage(core: Core, bytes: Uint8Array,
  options?: Omit<DecodeOptions, 'onRow' | 'read'>): Promise<StreamResult & { samples: Uint16Array }>;
export function decodePlanarImage(core: Core, bytes: Uint8Array,
  options: Omit<DecodeOptions<'u32'>, 'onRow' | 'read'>): Promise<StreamResult & { samples: Uint32Array; planes: Uint32Array[] }>;
export function decodePlanarImage(core: Core, bytes: Uint8Array,
  options?: Omit<DecodeOptions, 'onRow' | 'read'>): Promise<StreamResult & { samples: Uint16Array; planes: Uint16Array[] }>;
export function inspectStream(core: Core, bytes: Uint8Array,
  options?: Omit<DecodeOptions, 'onRow' | 'read' | 'sampleFormat'> & { allowOpaqueMapping?: boolean }): Promise<StreamResult>;
