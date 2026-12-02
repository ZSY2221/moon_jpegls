# High-precision image interfaces

MoonJLS processes unsigned integer samples. The verified grayscale profile has one frame, one component and one scan with ILV=0. The coded precision `bits` determines the default full-range MAXVAL. The effective MAXVAL and scan thresholds come from the resolved preset. Pass the effective precision independently of the width of the storage container. [Current scope](SCOPE.md) · [NEAR validation](../reports/review-near-20261125/README.md)

| Coded precision | MAXVAL | Legal NEAR | Raw and PGM sample size |
| --- | --- | --- | --- |
| 2–8 bits | 1..2^P−1 | 0..min(255, floor(MAXVAL/2)) | Native raw and PGM use 1 byte |
| 9–16 bits | 1..2^P−1 | 0..min(255, floor(MAXVAL/2)) | Native raw uses 2 bytes. PGM uses 1 byte when MAXVAL<256 and 2 otherwise |

## Storage and layout

| Path | Sample representation and ownership |
| --- | --- |
| MoonBit core | A `FixedArray[Int]` holds unscaled integer samples. Streaming decode borrows one prediction line until the next step. Whole-image helpers collect full output. |
| JS and Wasm GC SDK | All supported precisions travel as `Uint16Array` values. Stream callbacks receive owned rows and the Worker can transfer consecutive rows in a batch. Use explicit byte order when converting a raw byte buffer to sample values. |
| Native raw | Tight top-to-bottom rows, left to right, with no padding. `raw-le` uses little-endian byte pairs and `raw-be` uses big-endian byte pairs. P≤8 uses one byte per sample. |
| P5 PGM | Tight rows. Input derives the smallest legal coded precision from actual MAXVAL. A reconstructed PGM preserves MAXVAL, while the PGM header carries no separate SOF55 precision. Two-byte samples use big-endian order. |
| MoonImage Gray16 | The example adapter reads big-endian sample pairs with the input's byte stride and skips row padding. Supply the effective `bits`, including `12` for values in 0–4095 stored in Gray16. Decode returns the JPEG-LS `Frame` and a tight big-endian Gray16 raster with default MoonImage metadata. The adapter holds whole rasters. |

For example, sample `2048` at 12-bit precision has value `0x0800` in a typed array, bytes `00 08` in `raw-le`, and bytes `08 00` in `raw-be` or PGM. The host owns physical units, calibration and container metadata. [Core and SDK APIs](API.md) · [Gray16 example](../examples/consumer/README.md)

## Sample error and resource limits

For this profile, `NEAR=0` gives exact reconstruction. Positive `NEAR` bounds `abs(original - reconstructed)` for each sample in its integer scale. The workbench checks the whole raster and presents a bounded preview with integer pixel inspection. Encode rejects out-of-range samples and invalid NEAR with `InvalidArgument`. In a coded stream, an illegal NEAR yields `InvalidData`. Valid features outside this profile, such as multi-component streams, can yield `UnsupportedFeature`. [APIs and error codes](API.md)

The single-component streaming core keeps two width-sized prediction lines, adaptive contexts and a gradient lookup table. `workspace_bytes()` reports logical payload, including table lengths. CLI staging, SDK bridge buffers, Worker queues, browser previews and sinks have separate accounting. The whole-image helpers and Gray16 convenience adapter allocate full rasters. Rows remain provisional until the stream finishes. [Resource formulas](ARCHITECTURE.md)

## Scan-aware interfaces

The grayscale `Frame` and row-oriented entry points are available alongside `FrameInfo`, `ComponentSpec`, and `MultiScanSpec`. The Native `encode-scans` configuration exposes component files and byte order, sampling, SOS order and each scan's ILV, NEAR, Pt, preset, restart interval and mapping definitions or selectors. ILV describes the bitstream. Native planar input and SDK plane ordering describe the host buffers. Regular Native `encode-planar` input in ILV=1/2 uses bounded positioned read-ahead and supplies rows to the encoder. [Native and SDK interfaces](API.md)

For stdin or a FIFO, `encode-planar --input-policy spool` uses explicit, budgeted disk staging. For scientific exchange with two to four equal planes, `multiplane.py` binds per-ID exact calibration and validates actual SOS values before recovering canonical planar U16LE in SOF order. Shared ILV scans take the minimum component NEAR limit. [Native spool](../reports/overnight-20261201/G1.md) · [Multicomponent exchange](../examples/raster-stream/README.md#multicomponent-exchange)

Scan reports carry the active preset and NEAR. Point-transform evidence measures coded-domain and original-scale error separately. Native `raw32-le/be` and the SDK's optional `Uint32Array` represent reconstructions over 65,535. Mapping reports specify the output entry width. Hosts that combine rows from successive scans need storage for that assembly. The independent, known-height raster exchange example uses disk staging and row buffers for a separate single-component physical-budget profile. [Point transform results](POINT_TRANSFORM_RESULTS.md) · [Streaming raster exchange](../examples/raster-stream/README.md)
