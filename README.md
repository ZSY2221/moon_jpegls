# MoonJLS

[简体中文](README.zh-CN.md) · [Two-minute review](docs/REVIEWER_GUIDE.md) · [Project overview](docs/PROJECT_OVERVIEW.zh-CN.md) · [User data and planner evidence](reports/user-planes-20261202/README.md) · [Workbench](https://zsy2221.github.io/moon_jpegls/web/)

MoonJLS preserves high-precision integer images through lossless or bounded near-lossless JPEG-LS exchange. The same MoonBit codec runs as a Native CLI and drives the JavaScript and Wasm GC SDKs. It keeps prediction rows in core memory and lets a pipe or Worker deliver reconstructed rows while the input is still arriving.

## Try the workbench

Build the SDK and launch the existing workbench from the repository root.

~~~sh
node sdk/build.mjs
node web/build.mjs
python -m http.server 8000 --bind 127.0.0.1 --directory web/dist
~~~

Open [the local workbench](http://127.0.0.1:8000/web/). Load the 8-bit or 16-bit microscopy example, choose ILV and NEAR, and run. The scan inspector shows the coded component order and geometry. The comparison uses the original integer samples. Download the JPEG-LS stream or the run report. [Browser checks](web/README.md)

For a single PGM, enable the physical error budget under Advanced. Buffered exchange allows up to 4 MiB per artifact. Eligible browsers can stream a single-component exchange up to 128 MiB. In **Multicomponent physical exchange**, add two to four matching PGM or U16 RAW planes, set each component's calibration and run the MoonBit scan candidates. The workbench reports actual verified JLS sizes and exports the selected JLS, v2 sidecar and report for independent Native recovery. [Raster exchange](docs/RASTER_EXCHANGE.md) · [Independent Native commands](examples/raster-stream/README.md)

The Native CLI can encode and inspect a tiny 8-bit image from a pipe.

~~~sh
printf 'P5\n3 2\n255\n\000\177\377\001\052\020' |
  moon run --target native cmd/moonjls -- encode-pgm 0 - sample.jls 7
moon run --target native cmd/moonjls -- inspect sample.jls --json
~~~

For sampled images, encode from separate component PGMs with explicit H/V factors and decode to separate PGMs. [CLI and SDK API](docs/API.md) · [Streaming pipe example](examples/stream_pipeline.sh) · [MoonBit consumer](examples/consumer/README.md)

Native ILV=1/2 reads regular planar files through bounded positioned windows. For stdin or a FIFO, `--input-policy spool` bounds RAM under explicit disk and time limits. Use `encode-scans` to declare mixed scans with separate component files. The independent raster exchange tools verify single- and multicomponent files by row and offer opt-in task recovery on Linux/WSL. [Native CLI](docs/API.md) · [Large file exchange](examples/raster-stream/README.md)

Native can plan from a v2 request with `plan-raster-scans` and use `compare` to test actual output sizes under a cumulative disk budget. The fixed 67,117,056-byte input completes all three plans at 160 MiB. [Write ledger, verification and recovery](reports/native-resource-proof-20261202/README.md)

On the fixed input, 0.12.6 reduced complete three-plan comparison wall time by 14.39% and process-tree CPU time by 13.00% against 0.12.5. Independent restoration of the winning stream was measured separately and took 30.63% less wall time. These are median reductions across four paired WSL runs. [Measurements and verification](reports/native-interleaved-20261203/README.md)

## Verified scope

| Stage | Delivered capability | Evidence |
| --- | --- | --- |
| M2 | Coded precision 2–16 bits, explicit MAXVAL, legal NEAR, LSE1 presets | [388-case M2 matrix](reports/t87-m2-20261125/synthetic-matrix.md) |
| M3-A | Non-interleaved multi-component scans and cross-scan LSE1 defaults | [M3-A acceptance](reports/t87-m3a-20261125/README.md) |
| M3-B | ILV=1 line interleave, ILV=2 sample interleave, H/V sampling and edge MCU handling | [Annex E 12/12 on JS, Wasm GC and Native](docs/CONFORMANCE_RESULTS.md) |
| Point transform | Unmapped Pt=0–15, separate error domains, exact 32-bit output | [Independent Pt and sampling validation](docs/POINT_TRANSFORM_RESULTS.md) |
| M4 increment | Interchange encoding and decoding of embedded LSE2/LSE3 tables (Wt=1–255), including replacement and per-component selection | [Mapping vector results](docs/EMBEDDED_MAPPING_RESULTS.md) |
| M4 table streams | C.4 frameless table encode and load with immutable snapshots | [C.4 conformance](docs/TABLE_STREAM_RESULTS.md) |
| M4 abbreviated images | C.3 encode and decode against explicit external mapping snapshots | [C.3 conformance](docs/ABBREVIATED_IMAGE_RESULTS.md) |
| M4 restart intervals | DRI and RST state resets across all interleave modes | [Restart verification](docs/RESTART_INTERVAL_RESULTS.md) |
| M4 deferred and extended geometry | DNL, LSE4 and legal marker positions | [Frame geometry and marker verification](docs/FRAME_GEOMETRY_RESULTS.md) |

HP 1.00 independently verifies all 12 official cases in both directions. CharLS Wasm 0.10.0 independently verifies ten and reports unsupported sampling for E.2-7/8. The pinned conformance report records inputs, decoded samples, candidate streams, artifact hashes, and the tested source revision. The NASA LOLA example verifies 1,036,800 reconstructed samples from a public elevation raster. [Evidence and reproduction](docs/CODEX_M3B_HANDOFF.md) · [LOLA fixture](tests/fixtures/LUNAR_DATA.md)

~~~sh
moon test core --target js --deny-warn
moon test core --target wasm-gc --deny-warn
CC=clang moon test core --target native --deny-warn
~~~

[Encoder](core/encoder.mbt), [decoder](core/decoder.mbt), and [context model](core/model.mbt) implement the codec in MoonBit. [Native CLI](cmd/moonjls/main.mbt) links the same core. The [MoonBit bridge](cmd/bridge/bridge.mbt) generates JS and Wasm GC bindings. Handwritten [SDK](sdk/index.mjs), [Worker](sdk/worker.mjs), and [workbench](web/app.mjs) code handle transport and presentation. [Implementation map](docs/MOONBIT_IMPLEMENTATION_MAP.md)

## T.87 Part 1 roadmap

MoonJLS implements the ITU-T T.87 / ISO/IEC 14495-1 Part 1 encoding, decoding and wire formats within its documented resource limits. All 12 official Annex E cases use Pt=0. The supplementary checks exercise Pt, mapping and abbreviated formats, restarts, extended geometry and marker syntax. [Conformance matrix](docs/T87_CONFORMANCE_PLAN.md) · [Support scope](docs/SCOPE.md) · [Release evidence](docs/MOONCAKES_RELEASE.md)
