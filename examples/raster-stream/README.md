# Stream a scientific raster exchange

This independent example exchanges known-height, unsigned, single-component integer rasters with Pt=0 and identity sample mapping. Input is binary P5 PGM or row-major U16 raw in explicit little- or big-endian order. Calibration is a linear user declaration using exact decimal strings. The host writes the same `moonjls.raster-exchange/v1` sidecar and canonical little-endian U16 reconstruction as the bounded example. [Bounded browser exchange](../raster-restore/README.md) · [Application profile](../../docs/RASTER_EXCHANGE.md)

Copy `moon.mod`, `moon.pkg`, `main.mbt` and `exchange.py` to a directory outside the MoonJLS checkout. Build with Python 3.10 or later and MoonBit 0.1.20261119. The Native project imports the exact public dependency `ZSY2221/moon_jpegls@0.8.1`.

~~~sh
moon update
moon build --target native --release --deny-warn
consumer=_build/native/release/build/moonjls_raster_stream.exe
python3 exchange.py encode --consumer "$consumer" \
  --input height-map.pgm --scale -0.25 --offset 12.5 \
  --epsilon 0.74999999999999 --unit count \
  --jls height-map.jls --sidecar height-map.raster.json
python3 exchange.py restore --consumer "$consumer" \
  --jls height-map.jls --sidecar height-map.raster.json \
  --original height-map.pgm \
  --out height-map.u16le --report height-map.restore.json
~~~

For raw input, add `--format raw-u16le --width W --height H --maxval M` and supply the exact raw byte layout. Use `raw-u16be` for big-endian input. Restore derives the original format from the sidecar. With no `--original`, the report records `originalComparison.status` as `not_run`. The producer prints an exact physical error bound and the measured maximum, calculated by the public MoonBit Budget API from the integer error observed across every source row.

The producer stages one canonical copy of the original on disk. It hashes the original container and JPEG-LS incrementally, then decodes its output and compares each reconstructed row before publishing. The recovery host hashes a private staged copy of the input codestream and writes and hashes reconstruction one row at a time. The Native consumer validates the actual frame and scan, every row's length and order, EOI and EOF. The host checks the full byte counts and digests against the sidecar. The working buffers scale with row width and the configured chunk, while temporary disk usage scales with the files.

| Option | Default | Scope |
| --- | ---: | --- |
| `--max-file-bytes` | 512 MiB | Each input or staged file, including canonical output |
| `--max-staging-bytes` | 1 GiB | Total bytes written to the private staging directories |
| `--max-pixels` | 100,000,000 | Image sample count |
| `--max-metadata-bytes` | 1 MiB | Native codec marker payload |
| `--chunk-bytes` | 65,536 | Native and host codestream I/O chunk, up to 1 MiB |
| `--timeout-seconds` | 300 | Per Native subprocess |

Input dimensions are limited to 65,535 on each axis, PGM headers to 64 KiB, and each sidecar or report to 16 KiB. Choose new final paths with existing parent directories on filesystems that support hard links. The sidecar follows the JLS and the recovery report follows the RAW as the completion record. Each file is published by its own no-overwrite operation after validation. A handled error before completion removes files from that attempt, allowing the same command to be retried after fixing the cause.

## Reproduce the large-file check

The validation driver in this checkout uses the Native consumer built above, the outside project's `moon tree --json` result and the pinned NumPy/CharLS wheels. It measures fixed-width streaming at 2, 8 and 64 MiB of deterministic unsigned U16 source data. A separate complete-image CharLS decode verifies the actual 64 MiB case's codestream and reconstruction hash. [Pinned oracle](../../scripts/oracle-requirements.txt) · [Run and resource receipt](../../reports/host-streaming-20261201/raster-stream.json)

~~~sh
# Run in the outside project first.
moon tree --json > dependency-tree.json

# Run in the checkout with the paths from the outside build.
python3 examples/raster-stream/verify.py \
  --consumer /path/to/moonjls_raster_stream.exe \
  --consumer-source /path/to/independent-project \
  --dependency-tree /path/to/dependency-tree.json \
  --deps /path/to/pinned-oracle-wheels-installed \
  --work-directory /path/to/new-working-directory \
  --output /path/to/new-raster-stream-receipt.json
~~~
