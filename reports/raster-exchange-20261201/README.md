# Physical raster exchange verification, 2026-12-01

Product and package source `93632e505cecc88c9e19d74918bade73203a0339`. The later evidence update changes reports and release documentation. [Product PR](https://github.com/ZSY2221/moon_jpegls/pull/13)

| Actual image | Workbench backend | NEAR | Samples checked | Observed maximum |
| --- | --- | ---: | ---: | ---: |
| NASA LOLA 1,440×720 | JS | 0 | 1,036,800 | 0 m |
| NASA LOLA 1,440×720 | Wasm GC | 3 | 1,036,800 | 1.5 m |
| Lily channel 1, 144×111 | JS | 0 | 15,984 | 0 count |
| Lily channel 1, 144×111 | Wasm GC | 2 | 15,984 | 0.5 count |

The NASA original uses pinned public data, scale 0.5 m per count and offset −10,000 m. The Lily run uses a user-declared scale of −0.25 and offset 12.5. The requested Lily budget `0.74999999999999` gives NEAR=2, with a bound of 0.5 count. Zero budget selects NEAR=0 on each input.

Chrome 158 actually downloaded the JLS, sidecar and verification report for each run. It also checked failed hash finalization, cancellation and immediate restart while the old archive was waiting, missing C.4 and byte-exact 36 B mapped restore on both backends, and all three observed DNL stages followed by the 4×1 fixed raster. The browser reports live independent reference as `not_run`. A separate CharLS Wasm 0.10.0 run decoded the actual four downloaded codestreams and matched all canonical reconstruction hashes. [Browser receipt](local-chrome.json) · [Independent reference](charls-live.json) · [NASA screenshot](nasa-near.png) · [Lily screenshot](custom-near.png)

The offline archive consumer installs with an isolated project and toolchain home from a local candidate registry. The public consumer uses the exact published coordinate and public registry and verifies the downloaded archive SHA-256. Both invoke the installed public raster API on Native, JS and Wasm GC. The separate Native restore executable, built in that same outside project, processes the saved browser files. Its negative probes independently exercise wrong hashes, geometry, sample representation, original byte counts or units, truncation and illegal trailing bytes. Its no-original run records original comparison as `not_run`.

Reproduce the browser and CharLS checks with `MOONJLS_WEB_URL`, `MOONJLS_RASTER_RECEIPTS`, `MOONJLS_NASA_PGM` and `MOONJLS_CUSTOM_PGM` set to the actual test locations.

```sh
node web/smoke-raster.mjs
node reports/raster-exchange-20261201/verify-reference.mjs "$MOONJLS_RASTER_RECEIPTS" "$MOONJLS_NASA_PGM" "$MOONJLS_CUSTOM_PGM"
```

[Recovery example](../../examples/raster-restore/README.md) · [Profile and limits](../../docs/RASTER_EXCHANGE.md) · [Release bindings](../../docs/MOONCAKES_RELEASE.md)
