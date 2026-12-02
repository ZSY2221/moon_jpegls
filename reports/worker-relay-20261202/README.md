# Workbench Worker relay in MoonJLS 0.10.2

The workbench transfers a whole owned encoder chunk into the decode Worker after its sink write and optional physical-exchange hash update. A limited decoder read, shared buffer, or view into larger storage still uses a separate transferable copy. The pipe accepts one outstanding chunk and releases the encoder after the decoder pulls its final byte.

The Chrome probe observed the original `ArrayBuffer` at each encoder message and the submitted buffer at each decoder input. It measured a 512×1536 synthetic 16-bit PGM with NEAR 2, a 32 KiB codec chunk limit and buffered output. Both backends sent 1,538 chunks and 348,756 B. The 0.10.1 baseline copied every relay byte. The candidate transferred all 348,756 B directly, and Chrome detached every submitted buffer. The largest encoded chunk was 409 B. Each codec queue drained to zero, and input and output queue peaks matched between versions.

| Chrome backend | Extra bytes copied by the relay | Median click to UI complete | Median pipeline through sink close |
| --- | ---: | ---: | ---: |
| Wasm GC | 348,756 → 0 B | 401.95 → 380.70 ms | 366.30 → 348.10 ms |
| JavaScript | 348,756 → 0 B | 460.20 → 466.10 ms | 428.45 → 437.50 ms |

The separate uninstrumented latency run used six alternating pairs per backend in the same Chrome 158 process and a fresh browser context for each trial. The measured latency changes differ by backend. The retained performance result is the eliminated copy. The receipt records both terminal queue payloads and all wall and first-row samples. The JLS, v1 sidecar and reconstruction fingerprints matched for all 28 runs, each of which compared 786,432 original samples with maximum error 2. The benchmark uses the checkout's 0.10.1 tree as the baseline and fixes both generated core assets across variants. [Chrome observations and timings](paired-chrome.json)

The first ownership test reproduced the distinct baseline buffer. The focused Node tests then passed the single-chunk transfer, default and shared-buffer copies, split reads, final acknowledgement, failure and EOF. The file-exchange Chrome smoke asserts that the first buffer stays attached while the writable is holding it and detaches after the sink acknowledges it. It also checks the actual file and sidecar hashes, cancellation and failure states. [Pipe tests](../../web/transport.test.mjs) · [File-output smoke](../../web/smoke-file-exchange.mjs)

Use a 0.10.1 source snapshot and the candidate checkout. Install the pinned Playwright driver and copy the same generated `sdk/generated/core.mjs` and `core.wasm` to both source trees. The resulting JSON carries the actual served asset fingerprints.

```sh
node web/measure-relay.mjs --baseline /path/to/0.10.1 --candidate . \
  --output /path/to/new-relay-evidence
```

The release identities and independent public package check are linked in the [delivery PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%2Fmoonjls-worker-relay-20261202).
