# Multicomponent budget startup in MoonJLS 0.10.1

The v2 host reuses the exact MoonBit budget calculation for a component during one encode or restore. The initial call supplies the component's own NEAR limit and its bound. Follow-up calls cover only distinct integer errors needed for the active scan or the actual comparison. Each operation and component gets its own cache. The sidecar is still validated against the actual stream and the original samples supplied for recovery.

The paired test restored three original planes on the frozen public 0.10.0 decoder. It used small deterministic 11×7 fixtures distributed by the public 0.10.0 exchange verification. Baseline and candidate sources, fixture, output, harness, and corrected `wait4` launcher ran on WSL storage. Each row below summarizes eight alternating pairs. CPU time includes the Python host and its waited-for Native children. RSS reports the launcher's child peak.

| Scan configuration | Budget processes | Median wall time | Median CPU time | First verified row | Host peak RSS |
| --- | ---: | ---: | ---: | ---: | ---: |
| Shared ILV2, NEAR 0 | 15 → 5 | 99.04 → 72.85 ms | 62.01 → 34.40 ms | 37.93 → 28.78 ms | 18,662 → 18,626 KiB |
| Mixed ILV2 and ILV0 | 15 → 4 | 114.15 → 85.81 ms | 69.78 → 37.38 ms | 43.52 → 30.68 ms | 18,810 → 18,686 KiB |
| Independent ILV0 | 15 → 3 | 100.96 → 80.76 ms | 64.35 → 32.43 ms | 39.94 → 25.82 ms | 18,942 → 18,774 KiB |

The initial timed run also showed fewer budget processes in every case, but several mixed-scan trials stalled for seconds on the shared host. The initial harness and launcher were on the Windows mount. The follow-up moved both to WSL storage, included process CPU time, and retained every paired sample from both runs. These timings describe the measured startup-scale workload. [Baseline observation](baseline.json) · [Initial pairs](initial-pairs.json) · [Controlled pairs](controlled-pairs.json)

All six v2 Native cases produced the same JLS, sidecar, reconstructed bytes and recovery report as 0.10.0. Negative cases include changed scale with unchanged NEAR, forged error bounds, forged measured error, truncated or trailing streams, and mismatched original planes. The recovery harness also covers cancellation, a write interruption and a conflicting completion file. The host tests verify distinct component and job identities. [Native fixture run](functional.json) · [Six exact output comparisons](frozen-output.json)

Run `measure.py` on WSL/Linux with the baseline and candidate copies of `multiplane.py` next to their corresponding `exchange.py`. Put both on the same filesystem as the fixtures and results. Generate `sample`, `mixed` and `independent` fixture directories using the public 0.10.0 `examples/raster-stream/verify_multiplane.py` with its independent decoder and Native CLI. Build the existing corrected launcher with `gcc -O2 reports/round2-20261201/native-rss.c -o /tmp/moonjls-native-rss`.

```sh
python3 measure.py --baseline /tmp/baseline/multiplane.py \
  --candidate /tmp/candidate/multiplane.py --fixtures /tmp/fixtures \
  --consumer /tmp/public-consumer/moonjls_raster_stream.exe \
  --launcher /tmp/moonjls-native-rss --output /tmp/budget-measurement-results
```

The product source and package identities are recorded with the [delivery PR](https://github.com/ZSY2221/moon_jpegls/pulls?q=is%3Apr+head%3Acodex%2Fmoonjls-budget-startup-20261202). The larger 0.10.0 codec and host receipts keep their original identities. [0.10.0 exchange verification](../overnight-20261201/README.md)
