# Recover a MoonJLS raster exchange

Copy the files in this directory into a fresh directory outside the MoonJLS checkout. The example declares one exact public dependency, `ZSY2221/moon_jpegls@0.8.0`. It has no workspace override. Use MoonBit 0.1.20261119 or the matching toolchain described in the release guide, plus Python 3.10 or later.

```sh
moon update
moon build --target native --release
python3 restore.py --consumer /path/to/executable-printed-by-moon \
  --jls terrain.jls --sidecar terrain.raster.json \
  --out terrain.u16le --report terrain.restore.json
```

The output stores one unsigned 16-bit sample per pixel in row-major, little-endian order. Specify `--original terrain.pgm` to verify every reconstructed integer against its original and report the largest observed sample error. The original is optional. Without it, the report validates entry format, codestream, decoded geometry and file association and records the original comparison as `not_run`. The host rejects a mismatched SHA-256, dimensions, or representation. The installed decoder rejects truncation and trailing data.

Choose new output paths in existing directories on file systems that support hard links. The script stages each file beside its destination, publishes the complete raster first, and publishes the report last as the completion record. Each file is published separately. On a handled failure before completion, the script rolls back files from that attempt, so the same command can be retried once the underlying issue is resolved.

The sidecar is an application-level convention for `y = scale × sample + offset`. SHA-256 identifies associated bytes. Validation does not authenticate a calibration or attest to measurement accuracy. Ordinary image scale, offset and unit are user declarations. The recognized NASA LOLA fixture records its pinned image and published linear encoding. The example requires one unsigned component, Pt=0 and no mapping or special NoData. Source PGM byte order is as specified by Netpbm. For a source explicitly declared `raw-u16le` or `raw-u16be`, provide the exact declared raw layout and byte order. The checked-in example bounds each loaded file at 4 MiB. The browser uses the same size limit for its bounded exchange and leaves hashes unavailable for large ordinary reports.

For a larger supported PGM, use the Native streaming CLI. The exact budget command prints the selected coding NEAR and physical error bound. Pass that NEAR to the codec and retain the calibration with your own metadata. Streaming Native I/O avoids buffering the full file for a browser digest.

```sh
moonjls physical-budget 65535 0.5 -10000 1.5
moonjls encode-pgm 3 terrain.pgm terrain.jls
moonjls decode terrain.jls terrain-rebuilt.pgm pgm
```

[Physical exchange and file schema](../../docs/RASTER_EXCHANGE.md) · [Public package and consumption](../../docs/MOONCAKES_RELEASE.md)
