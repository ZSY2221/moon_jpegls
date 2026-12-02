# MoonJLS JavaScript SDK

Build the MoonBit bindings from the repository root with `node sdk/build.mjs`. They use the same `core` package as the native executable. The outputs are `sdk/generated/core.mjs` and `sdk/generated/core.wasm`. Node and browsers use `sdk/index.mjs` with adjacent TypeScript declarations. Wasm GC uses the JavaScript string builtins when instantiating the generated artifact. Choose `backend: 'js'` when a runtime lacks those capabilities.

```js
import { loadCore, encodeImage, decodeImage } from './sdk/index.mjs';

const core = await loadCore({ backend: 'wasm-gc' });
const frame = { width: 3, height: 2, bits: 16, near: 1 };
const pixels = Uint16Array.of(0, 32767, 65535, 7, 32768, 65534);
const { bytes } = await encodeImage(core, frame, pixels);
const { samples } = await decodeImage(core, bytes);
console.log(Array.from(samples));
```

`frame.bits` is the coded precision from 2 through 16. Set `frame.maxval` to an effective value from 1 through `2 ** bits - 1`, or omit it for full range. Set `frame.near` from 0 through `min(255, floor(MAXVAL / 2))`. Optional `frame.preset` fields `t1`, `t2`, `t3` and `reset` select LSE thresholds and the reset interval. Omitted or zero threshold fields use the default for the effective MAXVAL and NEAR. Invalid values return `InvalidArgument` on encode.

Sessions, stream results and Worker events expose the resolved `preset` with `maxval`, `t1`, `t2`, `t3` and `reset`. The legacy four-field `Frame` shape remains available for default-parameter runs. An effective MAXVAL different from full range appears in `frame.maxval`, and non-default thresholds appear in `frame.preset`.

`core.planRasterScans({ width, height, bits, maxval, components, manual })` runs the MoonBit v2 raster planner on JS or Wasm GC. Pass each component in SOF order as `{ id, scale, offset, epsilon }` with exact decimal strings. Optional `manual` is an array of `{ componentIds, interleave }` groups. The result contains at most five distinct default plans and one additional manual plan. Each scan records the NEAR selected from the minimum group limit and every component imposing that limit. Bind the plan ID to an input snapshot and run ID when recording actual sizes. [MoonBit and JavaScript examples](../reports/user-planes-20261202/README.md)

`encodeImage` and `decodeImage` collect an entire result. For a bounded pipeline, use `encodeStream` and `decodeStream` with a `read(maxElements)` source and an awaited sink. Encode input uses `Uint16Array`, decode input and encode output use `Uint8Array`, and decoded rows use `Uint16Array` by default. An empty array is a chunk. Return `null` to end the source. A decode checks for trailing data by default, including a one-byte source pull after EOI if necessary. Set `trailing: 'allow'` to stop at EOI and report the actual consumed offset. File adapters that need the unread suffix must retain or seek the underlying source.

The Node CLI exercises the same streaming driver with bounded file reads and writes. Raw samples use unsigned 16-bit little-endian storage even if the effective bit depth is 8 or 12. Use new output paths. An interrupted or failed run may leave an output prefix.

```powershell
node sdk/cli.mjs encode --backend js --input samples.raw --output out.jls --width 64 --height 64 --bits 16 --near 1 --chunk 7 --output-chunk 29
node sdk/cli.mjs decode --backend wasm-gc --input out.jls --output reconstructed.raw --chunk 1
```

For browser isolation, import `startWorker` from `sdk/worker-client.mjs`. Pass the same bounded `read` source, a mode, and `onEvent`. The Worker hands the host at most one input request, output chunk, row, row batch or progress message at a time. It waits for `input` or `ack` with the corresponding sequence before advancing. The `pause()`, `resume()` and `cancel()` controls can run while an acknowledgement is pending. One already-started source read can finish after a pause. An output event receives its own transferred buffer. A source chunk is transferred and detached if it owns its whole buffer. Otherwise, the client first copies the selected range to a standalone buffer.

Use the optional `onAck(event, hostElapsedMs)` callback to observe actual acknowledgement sends. Its measured host interval includes the awaited event callback. Transport delivery and total Worker wait are separate.

Decode accepts `maxBatchBytes`, an integer in `0..1048576`; the default `0` disables batching. The first row is delivered immediately. A `rows` event contains `samples`, `startIndex`, `count`, `frame` and `stats`. Its sample view contains exactly `count * stride` elements. The host must await consumption of the entire event before its ACK. The budget limits each batch buffer, not total Worker memory: copying also holds one source row, and a row wider than the budget remains one atomic `row` event. The final batch is capped by the remaining image rows. A time-limited batch can transfer a short view backed by a larger buffer.

For sampled ILV=1, supply real component rows in MCU order to the streaming encoder. Within each group, use SOS order and supply up to V rows per component. The core supplies any final padded rows. The decoder emits only valid component rows in planar layout with their actual width, height, and stride. Use encodePlanarImage with per-component planes to pack this order, and decodePlanarImage to recover planes in frame order.

Decoded rows retain all 16 bits. `inputChunkSize` counts bytes on decode and samples on encode. `outputChunkSize` counts encoded bytes. Statistics expose row progress, current and peak input and output payload in bytes, total consumption and production, first row timing, the core payload and bridge staging. Worker `outputQueueBytes` includes its allocated batch buffer or an unacknowledged output's entire backing buffer, even when the transferred view is shorter. Worker `outputPeakBytes` also includes the source row while it is copied into a batch or waits for the previous component batch to be acknowledged. The peak is monotonic across events and the terminal `done` result. At successful completion the queue is zero and the peak is retained. JavaScript objects, runtime allocator overhead, detached backing stores pending collection, output retained by a consumer after ACK and operating system caches are excluded. These fields are not total Worker heap or RSS. The browser application accounts separately for preview buffers, the one-chunk pipe and optional buffered downloads.

Errors are `CodecError` objects with `code` and `message`. The core binding reports `InvalidData`, `UnsupportedFeature`, `ResourceLimit`, `Truncated`, `InvalidArgument`, and `Cancelled`. The strict host tail check can also report `TrailingData`. The Worker uses `RuntimeError` for bridge or host runtime failures. Async streams accept an `AbortSignal` and return or reject as soon as a pending source or sink can be abandoned. The source or sink owns cleanup of any underlying I/O it previously started.

### Point transform

Pass `pointTransform` on a frame or override it per scan. The Node CLI accepts `--pt N`. The input and reconstructed rows retain their original integer units, and the preset MAXVAL and NEAR describe the coded sample domain. The verification schema includes a separate coded error entry for transformed scans.

Use `sampleFormat: 'u32'` with `createDecoder`, `decodeStream`, `decodeImage`, `decodePlanarImage` or a decode Worker to receive exact wide samples. Rows, batches and collected planes use `Uint32Array`. Row metadata reports `sampleBytes: 4` and `endianness: 'host-u32'`. Output payload measurements use the actual array byte size, including while an ACK is pending. The default `sampleFormat: 'u16'` rejects reconstructed values above 65,535. The encoder still accepts original unsigned 16-bit samples.

The Node CLI writes unsigned 32-bit little-endian samples in row delivery order with `decode --sample-format u32`. The verification report names the output format `raw-u32le`. `inspectStream` and CLI `inspect` without an output file can inspect wide streams directly.

## Embedded one-byte tables

Pass table bytes and SOS selectors through each scan's `mappings`. Both SDK backends and the Worker accept the same frame configuration. Supply coding-domain indices to the encoder for mapped components. The decoder returns unsigned table values. The mapped values can repeat and do not have a general NEAR-based error bound.

```js
const frame = { width: 4, height: 1, bits: 2, near: 0, scans: [
  { componentId: 1, mappings: {
    selectors: [7], definitions: [{ id: 7, entries: [201, 212, 223, 234] }],
  } },
] };
const { bytes } = await encodeImage(core, frame, Uint16Array.of(0, 3, 1, 2));
const { samples } = await decodeImage(core, bytes);
// samples: 201, 234, 212, 223
```

Selectors follow SOS component order. Zero selects identity. Omit a previously defined table to reuse it in a later scan. Supply a new definition with its ID to replace it. The selected table must have exactly `MAXVAL + 1` entries and needs `Pt = 0`.


For opaque entries set `entryBytes` on each definition. `entries` holds all table bytes in index order. Use `decodeStream` or `core.createDecoder` with `allowOpaqueMapping: true`. An opaque row is an owned `Uint8Array` with `layout: 'opaque-planar'`, `width` in samples, `entryBytes`, and `byteStride = width × entryBytes`. Mixed scans can deliver scalar rows through the existing arrays. The Worker sends opaque rows as `opaqueRow` events with a transferred buffer and uses the same ACK lifecycle. `outputProduced` counts samples, while queue and peak metrics use bytes. `inspectStream` accepts the opt-in and returns selected widths in `scan.mappingEntryBytes`.

## C.3 abbreviated images

Load a C.4 table stream with `loadTableStream(core, tableBytes)` and pass its returned snapshot as the `tableContext` option to the SDK encoder or decoder. For encode, set `mappings.selectors` and leave `mappings.definitions` empty for scans that use only installed tables. A Worker accepts `tableStream: tableBytes` at job start and loads its own snapshot. Scope and replacement rules apply per image. [Examples and reference results](../docs/ABBREVIATED_IMAGE_RESULTS.md)
