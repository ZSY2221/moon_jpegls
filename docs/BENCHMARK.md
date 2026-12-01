# Benchmarks

## 2026-12-01 · Native output batching in 0.9.2

Against the Native executable built from the public 0.9.1 ZIP, 24 paired runs at three heights matched all codestream hashes. At 512×8,192 with three U16 planes, ILV=1 took 2.25 → 0.58 s and ILV=2 took 1.86 → 1.29 s. A separate libc probe counted 24,577 → 514 and 8,193 → 514 stdout writes respectively. The extra output allocation was 64 KiB at every height. Peak RSS observations were 2,708–2,776 KiB on this WSL2 setup. [Raw samples, write probe and regressions](../reports/native-output-batch-20261201/README.md)

## 2026-12-01 · Native read-ahead in 0.9.1

Against the frozen 0.9.0 positioned reader, 24 paired runs at three heights matched all codestream hashes. At 512×8,192 with three U16 planes, ILV=1 took 3.47 → 2.03 s and ILV=2 took 2.89 → 1.60 s. A separate probe observed 24,576 → 1,536 positioned reads for each ILV. The new 50/54 KiB logical conversion capacities are height-independent, and observed candidate peak RSS was 2,464–2,540 KiB on this WSL2 setup. [Method, all samples and regressions](../reports/native-read-ahead-20261201/README.md)

## 2026-12-01 · Native regular planar files in 0.9.0

The focused comparison uses a 512-pixel row, three 16-bit planes, 65,536 B chunks and heights of 1,024, 4,096 and 8,192. The 48 alternating runs use the same source and output hashes for both binaries. At the highest height the old Native path used about 50.4 MiB of peak RSS and the regular-file row path about 2.4 MiB. Median encoding time rose to 1.84× for ILV=1 and 1.93× for ILV=2. The positioned path's logical host conversion payload is 3,072 B and 7,168 B respectively at all three heights. These measurements use an exec launcher with file redirection and include process startup. [Raw samples, binaries and launcher identity](../reports/host-streaming-20261201/native-planar-height-rss.json)

## 2026-12-01 · Version 0.7.x

These results use the 0.7.0 core and SDK from `6f12a5704a92a202bcf8236e80066c3439cf72c7` (delivered in `18c1ccf73425ebd754be6c3445289940374ba825`). The Native planar candidate `2169b46a31373e773b0ef099218601c15f609243` changes the CLI input staging only. [Source, environment, commands and fixture hashes](../reports/round2-20261201/manifest.json)

### Complete-result API

On Windows Node 24.20.0, JS, Wasm GC and the pinned CharLS Wasm 0.10.0 driver use the same unsigned 16-bit representation and the same CharLS codestream for decode. CharLS encoder and decoder instances are reused. Medians exclude two warmups and include five timed calls with result assembly. Each MoonJLS encode is decoded by CharLS, and decoded samples match the reference exactly on the common stream. The 12 rows cover NASA LOLA, Lily, smooth, edges, texture and noise at NEAR 0 and 3. Module load and checks are recorded outside the timed calls. [All timings](../reports/round2-20261201/effect-01.json)

### Checked streaming

The Node SDK benchmark generates or reads bounded chunks and checks or hashes each output. At 512×4096, each backend and operation has five timed runs, with separate isolated RSS samples at three heights and a paused-sink check. Supplementary direct decode verifies RST, DNL, LSE4, sampled data, and opaque C.3/C.4 against pinned fixed expectations. The extended-width fixture is also checked with live CharLS. [Node streaming samples](../reports/round2-20261201/node-resource.json) · [Feature cases](../reports/round2-20261201/streaming-extra-01.json)

Chrome Worker decode starts timing before Worker creation and verifies every output sample and the acknowledgements through final completion. It uses two warmups and five fresh Worker trials at each NEAR and backend. The first run exposed a missing `scanComplete` acknowledgement in the benchmark instrumentation. The corrected driver verifies the sequence, terminal queues, delivered assets and 4,096 rows per trial. Chrome Worker and Node SDK timings describe distinct entry points with different ownership and overhead. [Chrome trials](../reports/round2-20261201/worker-chrome-02.json) · [Initial probe failure](../reports/round2-20261201/worker-chrome-01.json)

| Chrome Worker, 512×4096 | NEAR | First row median | Completion median |
| --- | ---: | ---: | ---: |
| JS | 0 | 16.4 ms | 352.2 ms |
| Wasm GC | 0 | 7.9 ms | 273.1 ms |
| JS | 3 | 16.6 ms | 346.7 ms |
| Wasm GC | 3 | 7.9 ms | 275.3 ms |

### Native planar encode

Native release binaries built with clang 14 under WSL received the same raw bytes through stdin, emitted JLS through stdout, and alternated A/B then B/A. Each case has eight measured pairs and two warmup pairs. Wall time includes CLI startup and stdin/stdout transport. The paired wall changes below come from the original timing run. [Frozen thresholds](../reports/round2-20261201/plan-ab-02.json) · [Original timings and samples](../reports/round2-20261201/ab-02.json)

The original Python helper buffered the full input before starting the CLI. Linux attributed an input-dependent portion of that helper's resident memory to the child's peak during startup. In the repeat control under WSL Ubuntu 22.04.5, the old helper reported medians of 15,300, 16,628, 23,784 and 48,108 KiB for 0, 1, 8 and 32 MiB submitted to a fixed program that exits without reading stdin. The C launcher inherits the three standard pipes, starts the child from a small process, and collects Linux peak RSS with `wait4`. The same no-read control gave 1,048 KiB at all four sizes. A target that touched 0, 1, 8 and 32 MiB gave medians of 9,896, 10,948, 18,060 and 42,652 KiB. [Launcher](../reports/round2-20261201/native-rss.c) · [Control environment and all samples](../reports/round2-20261201/rss-controls-20261201.json)

The corrected RSS column uses the two original frozen binaries, verified by the SHA-256 values in `ab-02.json`. The repeat used the same tall/wide inputs, 8,192 B chunks, and pair order. All 80 invocations matched the frozen codestream hashes and allocation counters. RSS covers target startup, runtime and resident pages during the command. The core and host columns are logical allocation payloads. Lily RSS is recorded as `not_run` in this repeat's scope. [All corrected RSS samples](../reports/round2-20261201/rss-ab-02-recheck-20261201.json)

| Input (16-bit, 3 components) | ILV | Core payload | Host conversion payload A → B | Corrected median CLI peak RSS A → B | Original paired wall change |
| --- | ---: | ---: | ---: | ---: | ---: |
| 512×4096, NEAR 0 | 1 | 20,432 B | 48 → 24 MiB | 50.42 → 26.44 MiB | −3.44% |
| 512×4096, NEAR 0 | 2 | 20,432 B | 48 → 24.006 MiB | 50.44 → 26.39 MiB | −1.24% |
| 4096×192, NEAR 3 | 1 | 106,616 B | 18 → 9 MiB | 20.41 → 11.54 MiB | −1.17% |
| 4096×192, NEAR 3 | 2 | 106,616 B | 18 → 9.047 MiB | 20.44 → 11.67 MiB | −3.53% |
| 144×111 Lily, NEAR 0 | 1 | 11,600 B | 383,616 → 383,616 B | `not_run` | +1.56 ms (median paired difference) |
| 144×111 Lily, NEAR 0 | 2 | 11,600 B | 383,616 → 383,616 B | `not_run` | +0.26 ms (median paired difference) |

The first implementation always staged by row. Its Lily ILV=1 paired median increased by 9.84 ms, exceeding the frozen 5 ms tolerance for the small fixture. The second candidate keeps bounded block conversion for at most 65,536 samples. Larger ILV=1 images submit slices from the existing planes, and larger ILV=2 images use one reusable pixel-interleaved row. Both larger paths retain the original planar allocation and validate input EOF before emitting output, so total Native CLI memory scales as O(N) in the input sample count. The Native CLI timing ratios apply to these process-level tests and the reported machine. [First attempt](../reports/round2-20261201/ab-01.json) · [Separate bounded-pipe first-output observations](../reports/round2-20261201/)

Each timed pair has identical JLS bytes and each timed fixture was reconstructed independently by CharLS 2.4.5. An additional 34 cases check interleaving, legal IDs, 8/12/16-bit input, block-boundary behavior, Pt, external and embedded opaque mapping, RST, DNL, short and extra raw input, and write failure. CharLS reports unsupported parameters for the six tested 2-component streams. For those the receipt distinguishes exact lossless source comparison, loss bounds and frozen-byte compatibility. Pt and DNL checks preserve their separate reference scope. [Native correctness receipts](../reports/round2-20261201/native-block-correctness-01.json)

#### Reproduce the Native RSS check

The corrected RSS run uses Linux, a C compiler, Python 3.12 and the pinned oracle wheels. Set `baseline` and `candidate` to the two frozen ELF binaries and `deps` to the directory containing the oracle wheels' installed modules. Verify the ELF digests against the `binaries` fields in `ab-02.json`.

```sh
bench=reports/round2-20261201
mkdir -p .evidence/rss-recheck
git show 19fe38131842fa4ba914ea16571ce87ba92e7ee7:"$bench/round2-native-planar.py" \
  > .evidence/rss-recheck/legacy-driver.py
cc -std=c11 -O2 -Wall -Wextra -Werror "$bench/native-rss.c" -o .evidence/rss-recheck/native-rss
python3 "$bench/check-native-rss.py" --legacy-driver .evidence/rss-recheck/legacy-driver.py \
  --launcher .evidence/rss-recheck/native-rss > .evidence/rss-recheck/controls.json
python3 "$bench/round2-native-planar.py" --repository . --deps "$deps" \
  --baseline "$baseline" --candidate "$candidate" \
  --baseline-source 6f12a5704a92a202bcf8236e80066c3439cf72c7 \
  --candidate-source 2169b46a31373e773b0ef099218601c15f609243 \
  --rss-launcher .evidence/rss-recheck/native-rss --cases tall wide --chunk 8192 --warmup 2 --pairs 8 \
  --output .evidence/rss-recheck/paired.json
```

## Historical measurements · 2026-11-23

Measurements were recorded on 2026-11-23 on an AMD Ryzen 9 8945HX with 32 logical CPUs and 16,341,377,024 bytes of host RAM. The release MoonBit SDK was `moon 0.1.20261119` (`738607b`), compiler `v0.10.22+124d61d05`. JS and Wasm GC ran under Windows Node 24.20.0. The Native CLI was built using clang 14 and ran in Ubuntu 22.04 WSL2 on kernel `6.18.33.2-microsoft-standard-WSL2`, glibc 2.35. The [Node and Windows reference samples](../reports/benchmark.json) and [WSL Native samples](../reports/native-wsl.json) contain raw timings and artifact sizes.

## Resource behavior

Each resource case runs in a fresh Node process. At width 512, the height changes from 64 to 512 to 4,096 with fixed 16-bit lossless input. The sample generator fills one reusable array on demand. The decoder stages an 8 KiB file-read buffer from a prebuilt CharLS stream and checks each output row against the generator before discarding it. The encoder sends encoded bytes to a checksum sink. Neither path uses a full-frame source buffer or collects the full output during measurement. Fixture construction is outside the measured process.

| Observed metric at all three heights | JS and Wasm GC encode | JS and Wasm GC decode |
| --- | ---: | ---: |
| Maximum allocated core buffer payload | 9,992 B | 10,751 B |
| Normal input chunk payload peak | 8,192 B | 4,096 B |
| Minimum input chunk payload peak | 2 B | 1 B |
| Normal output payload peak | 533 B | 1,024 B |
| Minimum output payload peak | 1 B | 1,024 B |
| Normal / minimum SDK bridge buffers | 20,480 B / 5 B | 8,192 B / 2 B |
| Input consumed when the first row event occurs | 512 samples | 573 encoded bytes |

Core buffer payload counts the allocated predictor and context elements and the allocated marker and queued byte arrays. Scalar bookkeeping is outside that count. SDK bridge copies, the fixture reader buffer, emitted typed arrays, object headers, allocator/JIT overhead and garbage collection affect other counters. The `bridgeBufferPeakBytes` field includes the bridge allocations alongside the currently staged decoder input copy. The paused-sink run at height 512 explicitly records one queued encode byte or one queued 1,024-byte row, with zero and 3,523 bytes of staged input remaining respectively. The observed sink wait was requested for 20 ms. The test asserts zero new reads and zero subsequent deliveries until release. Throughput trials use a sink without a scripted delay.

Process peak resident bytes come from Node `process.resourceUsage().maxRSS * 1024`. The range was 47.1–56.1 MiB across fresh children. This includes executable, runtimes, compiled code and other process memory. It is sampled over the process lifetime and includes initialization. At the smallest height, the first decode row was delivered before the second read of the normal stream. The row still appeared after byte 573 under minimum chunks. Reported first-row elapsed time includes startup of the stream driver after asset load.

| 512×4096 lossless | Normal, raw MiB/s | Minimum, raw MiB/s |
| --- | ---: | ---: |
| JS encode | 22.40 | 3.73 |
| JS decode | 17.82 | 6.16 |
| Wasm GC encode | 23.06 | 3.08 |
| Wasm GC decode | 16.35 | 5.24 |

Normal means 4,096 input elements per call and up to 4,096 output bytes per encode call. Minimum means one input element and one encode output byte. Both decoder schedules emit one row at a time. Raw throughput is `width × height × 2 ÷ 1,048,576 ÷ elapsed_seconds`. The raw sample representation is two bytes. This measurement is for the Node SDK driver with its real bridge and sink callbacks. Exact allocation accounting, build assumptions and limitations are in [Architecture](ARCHITECTURE.md).

## Compression and precision

The four 768×512 synthetic fixtures cover a smooth ramp, sharp edges, textured values and seeded noise. The public fixtures are a 512×512 CC0 fluorescence microscopy crop with 12 effective bits and a 1440×720 NASA lunar elevation grid with 16-bit storage. All codecs receive the same integer samples. The PNG control uses grayscale 16-bit storage and libpng level 6. For the 12-bit Lily crop, the values stay within 0–4095, and PNG’s 16-bit representation preserves those values. Annex E conformance images are used only for verification. [Fixture provenance](../tests/fixtures/README.md).

| Fixture | PNG lossless bytes | MoonJLS NEAR=0 bytes | MoonJLS NEAR=3 bytes | Observed error at NEAR=3 |
| --- | ---: | ---: | ---: | ---: |
| Smooth | 9,144 | 52,942 | 52,650 | 3 |
| Edges | 2,250 | 20,117 | 19,980 | 1 |
| Texture | 631,270 | 457,797 | 320,220 | 3 |
| Noise | 788,404 | 811,643 | 673,516 | 3 |
| Lily microscopy | 374,355 | 294,041 | 207,347 | 3 |
| Lunar elevation | 1,649,661 | 1,363,687 | 999,459 | 3 |

Every lossless run reconstructed exactly. PNG is smaller on the smooth, edge and lossless noise fixtures. MoonJLS is smaller on these texture, microscopy and lunar samples. NEAR=3 trades absolute sample error for size under a different precision contract. Compression ratio is two-byte raw sample payload divided by actual compressed file bytes for each row of this table.

## Timing and package scope

For each image and NEAR setting, one trial is reported separately as `FirstMs`, followed by the median of three trials in the same harness. Node first module-load and initialization observations were 1.70 ms for MoonJLS JS, 1.16 ms for MoonJLS Wasm GC and 6.13 ms for the official CharLS npm package plus its two instances. Disk loading of input images is outside transform timing. For MoonJLS the Node timings include SDK stream handling, bridge copies and per-row or per-block sink calls. The effect benchmark collects full result buffers when assembling per-image metrics. The CharLS wrapper performs a whole-image array conversion, copies data into Wasm, and copies the returned results. Both run under the same Node process and expose different buffer contracts.

| NEAR=0 fixture | Node JS encode/decode ms | Node Wasm GC encode/decode ms | Node CharLS Wasm encode/decode ms |
| --- | ---: | ---: | ---: |
| Smooth | 20.60 / 33.24 | 22.27 / 29.87 | 5.59 / 4.42 |
| Edges | 12.54 / 13.54 | 17.06 / 17.36 | 2.10 / 1.72 |
| Texture | 34.09 / 60.99 | 38.98 / 54.59 | 9.14 / 9.61 |
| Noise | 41.84 / 70.34 | 50.58 / 69.37 | 9.04 / 12.39 |
| Lily microscopy | 27.78 / 42.55 | 31.10 / 42.77 | 5.24 / 7.29 |
| Lunar elevation | 109.03 / 174.66 | 123.77 / 171.29 | 20.96 / 30.16 |

The WSL report measures MoonJLS release CLI process startup, stdin/stdout pipe transport and compression. CharLS 2.4.5 and libpng 1.6.59 are timed in the same WSL distro through prebuilt native `imagecodecs 2026.11.11`, using CPython 3.12.16. Those runs use whole-buffer native calls. The timing boundaries differ, so the report keeps the Native CLI wall times alongside the in-process reference figures. The Node CharLS Wasm baseline is version 0.10.0 at `7b95b8fcbb3c9bd9183d02820c736afb63fcd2c4`, with its CharLS submodule at `5a2481fb28573149e72621aefaabf5aa9eaf0eb1`. The native and Wasm references use different upstream revisions. Browser correctness smoke results are documented separately. [Wasm release source](https://github.com/team-charls/charls-wasm/tree/7b95b8fcbb3c9bd9183d02820c736afb63fcd2c4).

| Runnable SDK scope | Raw bytes | Sum of per-file gzip bytes |
| --- | ---: | ---: |
| MoonJLS JS core and SDK glue | 111,677 | 17,480 |
| MoonJLS Wasm GC core and SDK glue | 28,785 | 11,273 |
| Official CharLS Wasm and SDK glue | 224,133 | 61,539 |

Sizes include the required runtime and loader code distributed with each direct Node/browser interface. The Worker, browser demo and source maps sit outside this measurement. Gzip uses level 9 with a fixed timestamp. The CharLS package and MoonJLS support different JPEG-LS feature ranges.

## Reproduce

Install the pinned oracles and build the SDK as in [Validation](VALIDATION.md). The Linux driver additionally needs Python 3.12+ with the same `scripts/oracle-requirements.txt` wheels. The measured WSL environment uses the prebuilt Astral CPython 3.12.16 install-only stripped archive from release `20261110`, SHA-256 `6a9e62dad033790aef722dbd370e0ce76ce17b73627ba3ae679f537049350b39`. [Pinned Python archive](https://github.com/astral-sh/python-build-standalone/releases/download/20261110/cpython-3.12.16%2B20261110-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz).

```powershell
./.tools/oracle-venv/Scripts/python.exe scripts/benchmark.py --real-data --repeats 3
python -m pip download --only-binary=:all: --platform manylinux_2_28_x86_64 --implementation cp --python-version 3.12 --abi cp312 --dest .tools/oracle-wheels -r scripts/oracle-requirements.txt
wsl -d Ubuntu-22.04 --exec bash -lc 'mkdir -p .tools/linux-python312 && tar -xzf .tools/cpython-3.12-linux.tar.gz -C .tools/linux-python312'
wsl -d Ubuntu-22.04 --exec .tools/linux-python312/python/bin/python3.12 -m pip install --no-index --only-binary=:all: --find-links .tools/oracle-wheels --target .tools/linux-oracle-pydeps -r scripts/oracle-requirements.txt
wsl -d Ubuntu-22.04 --exec .tools/linux-python312/python/bin/python3.12 scripts/native_benchmark.py .evidence/benchmark .tools/wsl-build/native/release/build/cmd/moonjls/moonjls.exe --deps .tools/linux-oracle-pydeps
```

Save the pinned Python archive under `.tools/cpython-3.12-linux.tar.gz` before the extraction command. Reports and generated image inputs stay under `.evidence/benchmark/`. `--mode resource` and `--mode effect` run the two groups independently. `--real-data` explicitly opts into the pinned public downloads. The fixture generator and reference timings are development scripts outside the distributed codec.
