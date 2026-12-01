"""Build fixed JPEG-LS DNL, sampled ILV=1 and restart vectors independently."""

import hashlib
import json

from sampled_point_transform_reference import build, decode, geometry, parts, segment, word


FRAME = {
    "width": 9, "height": 5, "bits": 8,
    "components": [
        {"id": 3, "hSampling": 1, "vSampling": 2},
        {"id": 9, "hSampling": 1, "vSampling": 1},
    ],
}
SCAN = {"ids": [3, 9], "ilv": 1, "pt": 0, "near": 1, "lse": [0, 0, 0, 0, 4]}
SOURCE = [
    [0, 0, 0, 19, 19, 36, 53, 53, 253,
     0, 1, 10, 19, 19, 30, 50, 53, 253,
     0, 0, 0, 33, 33, 42, 15, 15, 251,
     2, 2, 4, 25, 25, 54, 42, 42, 250,
     0, 0, 0, 28, 28, 70, 81, 81, 212],
    [0, 0, 0, 91, 91, 105, 105, 108, 250,
     0, 0, 0, 90, 95, 104, 105, 106, 251,
     0, 0, 0, 18, 45, 45, 45, 70, 230],
]


def vector(interval, padding_mode):
    # T.87 D.4 starts each restart interval with a new entropy/prediction state.
    # A short unit-height image per interval uses that exact state in the
    # independent model. The final 1-line strip still consumes a complete MCU.
    vmax = max(component["vSampling"] for component in FRAME["components"])
    total_mcus = 3
    prefix = None
    scan_bytes = bytearray()
    planes = [[], []]
    entropy_sizes = []
    restart_offsets = []
    padding = 0
    reset_exercised = False
    for start in range(0, total_mcus, interval):
        height = min(FRAME["height"] - start * vmax, interval * vmax)
        strip = {**FRAME, "height": height}
        source = []
        for component, plane, (width, rows) in zip(FRAME["components"], SOURCE, geometry(strip)):
            row = start * component["vSampling"]
            source.append(plane[row * width:(row + rows) * width])
        wire, expected, pads = build(strip, [SCAN], source, padding_mode)
        assert decode(wire)["samples"] == expected
        (sof, lse, sos) = list(parts(wire))
        assert (sof[0], lse[0], sos[0]) == (247, 248, 218)
        default, *_ = build(strip, [{**SCAN, "lse": [0, 0, 0, 0, 64]}], source, padding_mode)
        reset_exercised |= sos[2] != list(parts(default))[-1][2]
        if prefix is None:
            parameters = sof[1][:1] + word(FRAME["height"]) + sof[1][3:]
            prefix = b"\xff\xd8" + segment(247, parameters) + segment(248, lse[1])
            prefix += segment(221, word(interval)) + segment(218, sos[1])
        else:
            restart_offsets.append(len(prefix) + len(scan_bytes))
            scan_bytes.extend((255, 208 + (len(restart_offsets) - 1) % 8))
        scan_bytes.extend(sos[2])
        entropy_sizes.append(len(sos[2]))
        padding += sum(pads)
        for dst, src in zip(planes, expected):
            dst.extend(src)
    assert reset_exercised, "RESET=4 must change the coded entropy"
    assert padding == 1 and len(restart_offsets) == (total_mcus - 1) // interval
    assert max(abs(a - b) for source, plane in zip(SOURCE, planes) for a, b in zip(source, plane)) == 1
    fixed_height = prefix + scan_bytes + b"\xff\xd9"
    unknown_height = prefix[:7] + b"\x00\x00" + prefix[9:] + scan_bytes
    offset = len(unknown_height)
    deferred = unknown_height + segment(220, word(FRAME["height"])) + b"\xff\xd9"
    return {
        "restartInterval": interval, "paddingMode": padding_mode, "codedPaddingRows": padding,
        "entropyOffset": len(prefix), "entropyBytesByInterval": entropy_sizes,
        "restartOffsets": restart_offsets, "dnlOffset": offset, "planes": planes,
        "knownHeightHex": fixed_height.hex(), "deferredHex": deferred.hex(),
        "scanSha256": hashlib.sha256(scan_bytes).hexdigest(),
    }


if __name__ == "__main__":
    cases = [vector(1, "copy"), vector(2, "distinct")]
    copied = vector(2, "copy")
    # The padded line participates in shared statistics before the final
    # component row. Both encodings respect NEAR but reconstruct differently.
    assert cases[1]["planes"][1] != copied["planes"][1]
    cases[1]["copyPadding"] = {key: copied[key] for key in ("planes", "scanSha256")}
    print(json.dumps({"frame": FRAME, "scan": SCAN, "sourcePlanes": SOURCE, "cases": cases}, indent=2))
