"""Independent complete sampled ILV=1 scan model with DRI, RST and DNL.

Reuses the independently calibrated scalar Annex A/B entropy model. This
module parses an intact single-scan stream, preserving actual marker and byte
positions; its prediction and entropy states never depend on MoonJLS.
"""

import json
import sys

from sampled_point_transform_reference import (
    AnnexA, Component, Reader, Run, Writer, geometry, segment, thresholds, word,
)


class Codestream:
    def __init__(self, data):
        self.data = data
        self.offset = 0

    def marker(self):
        data, start = self.data, self.offset
        assert start < len(data) and data[start] == 255, f"missing marker prefix at {start}"
        pos = start + 1
        while pos < len(data) and data[pos] == 255:
            pos += 1
        assert pos < len(data) and data[pos] >= 128, f"missing marker code at {pos}"
        self.offset = pos + 1
        return data[pos], pos - 1

    def payload(self):
        data, start = self.data, self.offset
        size = int.from_bytes(data[start:start + 2], "big")
        assert size >= 2 and start + size <= len(data), f"invalid marker length at {start}"
        self.offset = start + size
        return data[start + 2:self.offset]

    def entropy(self):
        data, start = self.data, self.offset
        pos = start
        while True:
            pos = data.find(b"\xff", pos)
            assert pos >= 0 and pos + 1 < len(data), f"unterminated entropy at {start}"
            if data[pos + 1] >= 128:
                self.offset = pos
                return data[start:pos]
            pos += 2


def frame_header(payload):
    assert len(payload) >= 12 and len(payload) == 6 + 3 * payload[5]
    bits, width, count = payload[0], int.from_bytes(payload[3:5], "big"), payload[5]
    height = int.from_bytes(payload[1:3], "big")
    assert 2 <= bits <= 16 and width and 2 <= count <= 4 and not any(payload[8::3])
    components = [
        {"id": cid, "hSampling": hv >> 4, "vSampling": hv & 15}
        for cid, hv in zip(payload[6::3], payload[7::3])
    ]
    assert all(1 <= c["hSampling"] <= 4 and 1 <= c["vSampling"] <= 4 for c in components)
    assert len({c["id"] for c in components}) == count
    hmax = max(c["hSampling"] for c in components)
    assert all(width * c["hSampling"] % hmax == 0 for c in components), "non-integral component width"
    return {"width": width, "height": height, "bits": bits, "components": components}


def parse(data):
    stream = Codestream(data)
    assert stream.marker() == (0xd8, 0), "missing SOI"
    code, offset = stream.marker()
    assert code == 0xf7, "expected SOF55"
    frame = frame_header(stream.payload())
    frame_marker = offset
    height = frame["height"]
    lse = (0, 0, 0, 0, 0)
    restart = 0
    headers = []
    while True:
        code, offset = stream.marker()
        payload = stream.payload()
        if code == 0xda:
            break
        assert code not in headers, f"duplicate header marker at {offset}"
        headers.append(code)
        if code == 0xf8:
            assert len(payload) == 11 and payload[0] == 1, "expected LSE1"
            lse = tuple(int.from_bytes(payload[i:i + 2], "big") for i in range(1, 11, 2))
        elif code == 0xdd:
            assert 2 <= len(payload) <= 4, "invalid DRI length"
            restart = int.from_bytes(payload, "big")
        else:
            assert 0xe0 <= code <= 0xef or code == 0xfe, f"unsupported header marker at {offset}"
    n = payload[0]
    assert len(payload) == 4 + 2 * n and not any(payload[2:-3:2])
    ids = list(payload[1:-3:2])
    near, ilv, pt = payload[-3:]
    assert ids == [c["id"] for c in frame["components"]] and ilv == 1 and pt == 0
    assert near <= min(255, (lse[0] or (1 << frame["bits"]) - 1) // 2)
    scan = {"ids": ids, "near": near, "ilv": ilv, "pt": pt, "lse": lse,
            "restartInterval": restart, "headerOffset": offset}
    intervals = []
    restarts = []
    while True:
        start = stream.offset
        entropy = stream.entropy()
        code, offset = stream.marker()
        intervals.append((start, entropy))
        if not (0xd0 <= code <= 0xd7):
            break
        assert restart > 0 and code == 0xd0 + len(restarts) % 8, f"RST sequence at {offset}"
        restarts.append({"code": code, "offset": offset})
    dnl = None
    if code == 0xdc:
        payload = stream.payload()
        assert len(payload) == 2, "expected 16-bit DNL"
        lines = int.from_bytes(payload, "big")
        assert lines > 0 and (height == 0 or height == lines), f"invalid DNL height at {offset}"
        frame["height"] = lines
        dnl = {"offset": offset, "lines": lines}
        code, offset = stream.marker()
    assert frame["height"] > 0, "zero SOF height requires DNL"
    assert code == 0xd9 and stream.offset == len(data), f"expected final EOI at {offset}"
    return frame, scan, intervals, restarts, {
        "sofOffset": frame_marker, "sofHeight": height, "dnl": dnl,
        "eoiOffset": offset, "consumed": stream.offset,
    }


def context_state(model, states):
    return {
        "regularContexts": len(model.contexts),
        "interruptionContextsChanged": sum(
            stats.a != model.initial or stats.n != 1 or stats.negatives != 0
            for stats in model.interruptions
        ),
        "runIndices": [component.run.index for component in states],
        "nonzeroPredictorRows": sum(any(component.upper) for component in states),
        "nonzeroPredictorCorners": sum(component.corner != 0 for component in states),
    }


def exchange(frame, scan, entropy_intervals, source=None):
    sizes = geometry(frame)
    vmax = max(c["vSampling"] for c in frame["components"])
    mcus = (frame["height"] + vmax - 1) // vmax
    interval = scan["restartInterval"] or mcus
    ranges = range(0, mcus, interval)
    assert len(ranges) == len(entropy_intervals), "restart count disagrees with MCU count"
    destination = [[] for _ in sizes]
    delivery = []
    padded = 0
    trace = []
    for first_mcu, (offset, entropy) in zip(ranges, entropy_intervals):
        # T.87 D.4. Coordinates and parsed parameters remain frame-wide.
        states = [Component([0] * width, Run()) for width, _ in sizes]
        model = AnnexA(frame["bits"], scan["near"], scan["lse"])
        initial = context_state(model, states)
        stop_mcu = min(first_mcu + interval, mcus)
        for mcu in range(first_mcu, stop_mcu):
            for c, (width, height) in enumerate(sizes):
                state = states[c]
                v = frame["components"][c]["vSampling"]
                for y in range(mcu * v, (mcu + 1) * v):
                    originals = None
                    if source is not None:
                        row = source[c][y * width:(y + 1) * width] if y < height else state.upper
                        originals = [row]
                    row, = model.lines(entropy, [state], state.run, originals)
                    if y < height:
                        destination[c].extend(row)
                        delivery.append((frame["components"][c]["id"], y, row))
                    else:
                        padded += 1
        trace.append({"firstMcu": first_mcu, "mcuCount": stop_mcu - first_mcu,
                      "entropyOffset": offset, "initialState": initial,
                      "finalState": context_state(model, states)})
    return {"planes": destination, "rows": delivery, "sizes": sizes, "mcus": mcus,
            "paddedRows": padded, "intervals": trace}


def decode(data):
    frame, scan, intervals, restarts, syntax = parse(data)
    readers = [(offset, Reader(entropy)) for offset, entropy in intervals]
    result = exchange(frame, scan, readers)
    for (_, reader), evidence, (_, entropy) in zip(readers, result["intervals"], intervals):
        reader.finish()
        evidence["entropyBytes"] = len(entropy)
        evidence["zeroFillBits"] = len(reader.bits) - reader.offset
    return {"frame": frame, "scan": scan, "restarts": restarts, **syntax, **result}


def encode(frame, scan, source):
    """Build complete short streams with explicit default presets and DNL."""
    near, reset, interval = scan["near"], scan["reset"], scan["restartInterval"]
    maxval = (1 << frame["bits"]) - 1
    lse = (maxval, *thresholds(maxval, near), reset)
    vmax = max(c["vSampling"] for c in frame["components"])
    mcus = (frame["height"] + vmax - 1) // vmax
    writers = [(None, Writer()) for _ in range(0, mcus, interval)]
    ids = [c["id"] for c in frame["components"]]
    spec = {"ids": ids, "ilv": 1, "pt": 0, "near": near, "lse": lse, "restartInterval": interval}
    exchanged = exchange(frame, spec, writers, source)
    sof = bytes([frame["bits"]]) + word(0) + word(frame["width"]) + bytes([len(ids)])
    sof += bytes(value for c in frame["components"] for value in
                 (c["id"], c["hSampling"] * 16 + c["vSampling"], 0))
    wire = bytearray(b"\xff\xd8" + segment(0xf7, sof) + segment(0xdd, word(interval)))
    wire.extend(segment(0xf8, b"\x01" + b"".join(map(word, lse))))
    wire.extend(segment(0xda, bytes([len(ids), *(b for cid in ids for b in (cid, 0)), near, 1, 0])))
    for index, (_, writer) in enumerate(writers):
        if index:
            wire.extend((255, 0xd0 + (index - 1) % 8))
        wire.extend(writer.finish())
    wire.extend(segment(0xdc, word(frame["height"])) + b"\xff\xd9")
    return bytes(wire), exchanged


def main():
    task = json.load(sys.stdin)
    if task["mode"] == "decode":
        result = [decode(bytes.fromhex(wire)) for wire in task["streams"]]
    else:
        assert task["mode"] == "encode"
        wire, exchanged = encode(task["frame"], task["scan"], task["source"])
        result = {"hex": wire.hex(), **exchanged}
    print(json.dumps(result))


if __name__ == "__main__":
    main()
