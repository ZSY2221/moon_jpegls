# Sampled DNL and restart verification

A standalone Python reference reads the original JPEG-LS frame and scan, preserves the byte positions of DRI, RST, DNL and EOI, then decodes each entropy interval with the state initialization specified by T.87. Frame coordinates and preset parameters persist across intervals. Each interval gets fresh regular contexts, run indices, run-interruption statistics, prediction rows and left-corner state. The parser handles the stuffed bits following an entropy FF. It validates completed MCUs, consumes the padded row, and emits only real component rows. The reference covers single-scan sampled ILV=1 at Pt=0 with an ordinary SOF55 and 16-bit DNL. [T.87 §4.3.1, B.2, B.4, C.2.5–6, D.3–4](https://www.itu.int/rec/T-REC-T.87-199806-I/en)

The reference's entropy model is calibrated against the actual Annex E.2-7 and E.2-8 streams. Each independently reconstructed 98,304 samples with the archived HP 1.00 hash. The independent encoder recreated both original Annex E streams byte for byte. For the new restart path the reference also decoded the exact 9×4 stream that previously differed in HP after RST0. [HP A/B/C attribution](../081-evidence-closeout-20261201/README.md)

| Complete input | MCU / RST count | Real rows / samples | Native, JS and Wasm GC |
| --- | --- | --- | --- |
| Fixed 9×5 DNL, DRI=1 | 3 / 2 | 8 / 72 | Exact by sample coordinate |
| Fixed 9×5 DNL, DRI=2, distinct coded padding | 3 / 1 | 8 / 72 | Exact by sample coordinate |
| Prior HP control A, 9×4, DRI=1 | 2 / 1 | 6 / 54 | Exact by sample coordinate |
| New 9×19 DNL, DRI=1, RST rollover | 10 / 9 | 29 / 261 | Exact by sample coordinate |

Each product backend decoded all four original inputs in 1, 7 and 4,096 byte chunks. DNL streams delivered their first row only after the DNL segment. All tests verified exact EOI consumption and restart counts. The 260-byte rollover input uses NEAR=1 and RESET=4 with 9×19 and 9×10 components. JS and Wasm GC encoded the same full 260 bytes from the input samples at all three chunk sizes, including D0 through D7 followed by D0. The independent first-interval trace shows 13 regular contexts, one changed run-interruption context, a RUNindex of 6 and nonzero prediction row and corner state before the boundary. Each next interval starts at zero state. One coded padding row is decoded and removed at the final MCU. The matched reconstructions kept maximum error at 1 sample value.

Changing the wrapped RST0 at byte 235 to RST1, or changing DNL from 19 to 17 lines with the same restart intervals, was rejected by the independent reference and all three product backends. JS and Wasm GC both identified the marker byte at offset 235. The receipt retains exact inputs, parser state, product scope and coordinates for mismatch diagnostics. [Machine receipt](sampled-restart-full.json)

The prior HP whole-stream result stays `samples_mismatch`. The five previously decoded HP interval inputs and the three controls remain linked in the 0.8.1 attribution. The current whole-stream pass is an independent model result, and these controls did not trigger a codec change. [0.8.1 reference controls](../081-evidence-closeout-20261201/sampled-restart-controls.json)

## Reproduce

Build the SDK, point the probe at an existing Native build and provide the official Annex E fixture directory. The committed receipt uses the frozen MoonJLS 0.8.1 Native CLI and the published 0.8.1 JS/Wasm core hashes. The CI command can use the Native candidate under test.

```sh
node sdk/build.mjs
python3 scripts/verify_sampled_restart_full.py --fixtures .tools/annex-e --native-exe _build/native/release/build/cmd/moonjls/moonjls.exe
```

A Windows host can add `--native-wsl` with its distribution name for a WSL Native binary. The optional `--output` writes the same receipt to a file.
