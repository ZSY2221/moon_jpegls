# Native planar output batching

The 0.9.1 regular planar path forwarded every nonempty codec fragment immediately. On the pinned Native runtime, each physical stdout write submits a worker-pool job. The 0.9.2 host path reuses MoonBit's `BufferedWriter` when a raw input window holds multiple rows and `CHUNK` is at least 1 KiB. The additional output buffer is `min(CHUNK, 64 KiB)`. The encoder scratch and raw/Int conversion buffers are accounted separately. The direct path covers microchunks, single-row input windows, stdin and FIFOs. [Native implementation](../../cmd/moonjls/planar_file.mbt)

The first image row is flushed promptly. The sink is awaited at input-window boundaries and when the output buffer fills. The input file is checked before requesting EOI. After EOI, the final flush must succeed before the CLI reports success. On failure, bytes already accepted by the sink can remain as a provisional prefix.

## Results on WSL2

The control Native binary was built from the verified public 0.9.1 archive. Both binaries used the same seeded 512-pixel-wide, three-plane U16LE images and 64 KiB chunks with NEAR=0. One AB and one BA pair at each height and ILV yielded 24 runs. Output SHA-256, input bytes, input read calls, conversion capacity and core payload matched. The wall-time and RSS launcher ran without the syscall probe. [All 24 raw runs](ab.json)

| Height | ILV | 0.9.1 median ms | Batched median ms | Candidate median peak RSS, KiB |
| ---: | ---: | ---: | ---: | ---: |
| 1,024 | 1 | 302.4 | 93.6 | 2,732 |
| 1,024 | 2 | 237.3 | 180.2 | 2,744 |
| 4,096 | 1 | 1,159.5 | 326.4 | 2,726 |
| 4,096 | 2 | 934.8 | 629.7 | 2,732 |
| 8,192 | 1 | 2,247.9 | 580.2 | 2,756 |
| 8,192 | 2 | 1,856.4 | 1,289.1 | 2,774 |

At height 8,192, the separate libc probe counted 24,577 → 514 stdout writes for ILV=1 and 8,193 → 514 for ILV=2. The accepted bytes matched the full codestream in each run. Candidate peak RSS across the tested heights was 2,708–2,776 KiB. The additional 64 KiB output buffer at this chunk size has the same capacity at every height. [System-call counts](stdout-writes.json)

Fourteen regular inputs matched the published 0.9.1 wire and current stdin wire byte for byte. Four direct CharLS 2.4.5 decodes matched all samples. Both ILVs wrote exact bytes through a 4 KiB pipe. A deliberate named-file size cap forced the terminal flush to stop one byte short, return nonzero, and omit the success log for both ILVs. Input truncation, append, same-size rewrite, no-clobber and downstream closure remained covered. [Functional receipt](functional.json)

## Reproduce

Build one Native executable from the public 0.9.1 archive and one from the batched source. Install the pinned oracle for the functional test. From the repository root on Linux or WSL2, run the probe separately from the timing driver.

```sh
gcc -O2 -Wall -Wextra reports/round2-20261201/native-rss.c -o /tmp/moonjls-native-rss
gcc -O2 -Wall -Wextra -shared -fPIC reports/native-output-batch-20261201/count-stdout.c -ldl -o /tmp/moonjls-count-stdout.so
python3 reports/native-output-batch-20261201/probe-output.py /tmp/moonjls-count-stdout.so /path/to/moonjls
python3 scripts/measure_native_positional_planar.py /path/to/moonjls-0.9.1 /path/to/candidate /tmp/moonjls-native-rss --rounds 2
python3 scripts/verify_native_positional_planar.py /path/to/candidate --baseline /path/to/moonjls-0.9.1 --with-oracle
```
