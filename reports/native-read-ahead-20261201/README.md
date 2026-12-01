# Native regular planar read-ahead

MoonJLS 0.9.0 read one raw component row per positioned request. On the pinned MoonBit Native runtime each request reaches the file I/O worker pool. The updated `encode-planar` path retains a bounded raw window per plane and still supplies component rows or one interleaved row to the same encoder. Window refills stop at the plane end. Small chunks and wide rows use the single-row scratch. [Implementation](../../cmd/moonjls/planar_file.mbt)

Let `R = width × storage_bytes`, `N` be the component count, and `K = max(1, floor(min(CHUNK, 16384) / R))`. Raw storage is `R` when `K = 1` and `R × K × N` otherwise. The Int staging holds `4 × width` bytes for ILV=1 and `4 × width × N` for ILV=2. These capacities are independent of height. The input and output high-water counters describe observed transfers. The core and output allocations are measured separately. stdin and FIFOs retain the original sequential input path.

## Results on WSL2

Both executables used 16-bit little-endian input at width 512, three planes, NEAR=0, 65,536-byte chunks and the same seeded pixels at each height. The driver alternated order with one AB pair and one BA pair, for 24 total runs. Times are medians in milliseconds and include process startup. All output hashes and core payloads matched. [All 24 raw runs](ab.json)

| Height | ILV | 0.9.0 median ms | Windowed median ms | Candidate median peak RSS, KiB |
| ---: | ---: | ---: | ---: | ---: |
| 1,024 | 1 | 420.7 | 249.1 | 2,524 |
| 1,024 | 2 | 366.8 | 202.2 | 2,474 |
| 4,096 | 1 | 1,662.6 | 954.2 | 2,500 |
| 4,096 | 2 | 1,493.1 | 776.0 | 2,530 |
| 8,192 | 1 | 3,469.2 | 2,030.8 | 2,494 |
| 8,192 | 2 | 2,885.4 | 1,600.1 | 2,524 |

At height 8,192, the same 25,165,824 input bytes were read in 24,576 `pread` calls before and 1,536 after, for each ILV. The system-call probe was separate from the timing runs. Logical conversion buffers increase from 3,072 to 51,200 B (ILV=1) and 7,168 to 55,296 B (ILV=2) at this width. Candidate peak RSS observations across all heights were 2,464–2,540 KiB. Device, filesystem, input geometry and chunk sizes affect timing. [System-call counts](pread.json)

Fourteen regular-file cases matched the frozen 0.8.1 wire and the current stdin wire. The cases cover microchunks, noncontinuous IDs, interleave order, byte order, NEAR, Pt, DNL/RST and a 16,418 B row that exceeds the read-ahead limit. Four direct CharLS 2.4.5 decodes matched. Short, extra and incomplete samples, preexisting output, same-size rewrites, mid-run truncation and append, and downstream failure passed. [Functional receipt](functional.json)

## Reproduce

Use a Native executable from the frozen 0.9.0 source and one from the windowed source. Build the Linux launcher with the same compiler used for the measurements.

```sh
gcc -O2 -Wall -Wextra reports/round2-20261201/native-rss.c -o /tmp/moonjls-native-rss
python3 scripts/measure_native_positional_planar.py /path/to/moonjls-0.9.0 /path/to/candidate /tmp/moonjls-native-rss --rounds 2
python3 scripts/verify_native_positional_planar.py /path/to/candidate --baseline /path/to/moonjls-0.8.1 --with-oracle
```

Install `scripts/oracle-requirements.txt` for the independent decode. The benchmark writes fixtures to a private temporary directory and redirects the Native binary's output to a regular file. It keeps each run in the receipt and hashes output after the measured child exits.
