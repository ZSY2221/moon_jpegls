#!/usr/bin/env python3
"""Exercise the independent v2 exchange with real Native executables."""

import argparse
from copy import deepcopy
from fractions import Fraction
import hashlib
import json
import os
from pathlib import Path
import signal
import struct
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import patch

import multiplane

CODE = Path(__file__).with_name("multiplane.py")
PHYSICAL = (("-0.25", "0.74999999999999", "K"), ("0.5", "1.50", "m"),
            ("1.5", "0", "count"), ("-0.04", "0.12", "mm"))


def plan(id, ilv=0):
    return {"componentIds": id if isinstance(id, list) else [id], "interleave": ilv}


def fingerprint(data):
    return {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def run(command, expected=None):
    result = subprocess.run(command, capture_output=True, text=True, timeout=45)
    if expected is not None:
        assert result.returncode != 0 and expected in result.stderr, (command, result)
        return {"exitCode": result.returncode, "diagnostic": result.stderr.strip()}
    assert result.returncode == 0, (command, result)
    return json.loads(result.stdout)


def fixture(root, ids, maxval, scans):
    width, height = 11, 7
    request = {"schema": "moonjls.raster-exchange-request/v2", "width": width, "height": height,
               "bits": max(2, maxval.bit_length()), "maxval": maxval, "sofOrder": ids,
               "components": {}, "scans": scans}
    originals = {}
    for i, id in reversed(list(enumerate(ids))):
        fmt = ("raw-u16be", "pgm", "raw-u16le", "pgm")[i]
        scale, epsilon, unit = PHYSICAL[i]
        path = root / f"source-{id}.{'pgm' if fmt == 'pgm' else 'raw'}"
        samples = tuple((31 * i + k * (i + 11) + k * k // 5 + 10 * (k % 11 > 4)) % (maxval + 1)
                        for k in range(width * height))
        if fmt == "pgm" and maxval < 256:
            payload = bytes(samples)
        else:
            payload = struct.pack(("<" if fmt == "raw-u16le" else ">") + f"{len(samples)}H", *samples)
        if fmt == "pgm":
            payload = f"P5\n# generated test source\n{width} {height}\n{maxval}\n".encode() + payload
        path.write_bytes(payload)
        originals[id] = samples
        request["components"][str(id)] = {
            "name": f"Channel {id}", "path": path.name, "format": fmt,
            "calibration": {"source": "user_declared", "scale": scale, "offset": str(i - 2),
                            "epsilon": epsilon, "unit": unit},
        }
    return request, originals


def exchange_case(args, label, ids, maxval, scans, chunk):
    root = args.directory / label
    root.mkdir()
    request, originals = fixture(root, ids, maxval, scans)
    request_path, jls, sidecar = (root / name for name in ("request.json", "image.jls", "image.raster.json"))
    request_path.write_text(json.dumps(request))
    common = ["--consumer", args.consumer, "--jls", jls, "--sidecar", sidecar, "--chunk-bytes", str(chunk)]
    encode = [sys.executable, CODE, "encode", *common, "--cli", args.cli, "--request", request_path]
    output, report = root / "recovered.u16le", root / "restore.json"
    restore = [sys.executable, CODE, "restore", *common, "--out", output, "--report", report]
    original_args = [part for id in ids for part in ("--original", f"{id}={root / request['components'][str(id)]['path']}")]
    producer = run(encode)
    consumer = run(restore + original_args)
    assert producer["codestream"] == fingerprint(jls.read_bytes())
    result = output.read_bytes()
    assert fingerprint(result) == producer["reconstruction"] == consumer["reconstruction"]
    size = request["width"] * request["height"]
    limits = {}
    for id in ids:
        cal = request["components"][str(id)]["calibration"]
        limits[id] = min(255, maxval // 2, Fraction(cal["epsilon"]) // abs(Fraction(cal["scale"])))
    assert [s["near"] for s in producer["codec"]["scans"]] == [min(limits[id] for id in s["componentIds"]) for s in scans]
    for index, id in enumerate(ids):
        component = consumer["components"][str(id)]
        canonical = result[index * size * 2:(index + 1) * size * 2]
        reference = struct.unpack(f"<{size}H", canonical)
        error = max(abs(a - b) for a, b in zip(reference, originals[id], strict=True))
        scale = abs(Fraction(component["calibration"]["scale"]))
        comparison = component["originalComparison"]
        assert component["nearLimit"] == limits[id] and error <= component["actualNear"]
        assert component["reconstruction"] == fingerprint(canonical)
        assert Fraction(component["physicalErrorBound"]) == scale * component["actualNear"]
        assert comparison["verifiedSamples"] == size and comparison["maxSampleError"] == error
        assert Fraction(comparison["maxPhysicalError"]) == scale * error
    return {"case": label, "status": "passed", "chunkBytes": chunk, "scans": producer["codec"]["scans"],
            "nearLimits": limits, "codestream": producer["codestream"], "reconstruction": producer["reconstruction"],
            "comparisons": {id: consumer["components"][str(id)]["originalComparison"] for id in ids}}, (
                request_path, jls, sidecar, output, report, encode, restore, original_args,
            )


def failures(args, paths):
    request_path, jls, sidecar, good_raw, good_report, encode, restore, original_args = paths
    root = request_path.parent
    failures = {}
    failures["protected-existing"] = run(restore, "choose a new output path")
    request = json.loads(request_path.read_text())
    clean = json.loads(sidecar.read_text())
    fixture_input = root / "negative-request.json"
    bad_jls, bad_sidecar = root / "negative.jls", root / "negative.raster.json"
    reject_encode = [sys.executable, CODE, "encode", "--consumer", args.consumer, "--jls", bad_jls,
                     "--sidecar", bad_sidecar, "--cli", args.cli, "--request", fixture_input]

    def reject_request(name, patch, diagnostic):
        edited = deepcopy(request)
        patch(edited)
        fixture_input.write_text(json.dumps(edited))
        failures[name] = run(reject_encode, diagnostic)
        assert not bad_jls.exists() and not bad_sidecar.exists()

    reject_request("duplicate", lambda req: req["scans"].__setitem__(1, req["scans"][0]), "repeated or unknown")
    reject_request("missing", lambda req: req["scans"].pop(), "omits a frame component")
    reject_request("unknown", lambda req: req["scans"][0].update(componentIds=[253]), "unknown component")
    record = str(request["sofOrder"][0])
    reject_request("bad-unit", lambda req: req["components"][record]["calibration"].update(unit="unknown"),
                   "missing or invalid unit")
    reject_request("bad-decimal", lambda req: req["components"][record]["calibration"].update(scale="nan"),
                   "invalid decimal")
    retry_raw, retry_report = root / "retry.u16le", root / "retry.json"
    retry = [sys.executable, CODE, "restore", "--consumer", args.consumer, "--jls", bad_jls,
             "--sidecar", bad_sidecar, "--out", retry_raw, "--report", retry_report]
    good_wire = jls.read_bytes()

    def reject_sidecar(name, patch, diagnostic, wire=None, extra=()):
        edited = deepcopy(clean)
        patch(edited)
        bad_sidecar.write_text(json.dumps(edited))
        bad_jls.write_bytes(good_wire if wire is None else wire)
        failures[name] = run(retry + list(extra), diagnostic)
        assert not retry_raw.exists() and not retry_report.exists()

    assert len(clean["codec"]["scans"]) == 3
    reject_sidecar("forged-preset", lambda obj: obj["codec"]["scans"][0]["preset"].update(t1=29),
                   "actual SOS 0 disagrees")

    def rotate_dimensions(obj):
        for dimensions in (obj["raster"], *obj["components"].values()):
            dimensions["width"], dimensions["height"] = dimensions["height"], dimensions["width"]

    reject_sidecar("forged-geometry", rotate_dimensions, "frame dimensions exceed limits")
    reject_sidecar("alternate-id-key", lambda obj: obj["components"][record].update(id=253), "identity, geometry")
    reject_sidecar("forged-physical-bound", lambda obj: obj["components"][record].update(physicalErrorBound="0"),
                   "component verification fields disagree")
    reject_sidecar("changed-scale-same-near", lambda obj: obj["components"][record]["calibration"].update(scale="-0.26"),
                   "component verification fields disagree")
    reject_sidecar("forged-observed-physical-error",
                   lambda obj: obj["components"][record]["originalComparison"].update(maxPhysicalError="0.1"),
                   "component verification fields disagree")
    reject_sidecar("altered-wire", lambda obj: None, "fingerprint disagrees", wire=good_wire[:-1] + b"\x23")
    truncated = good_wire[:-2]
    reject_sidecar("truncated-codestream", lambda obj: obj.update(codestream=fingerprint(truncated)),
                   "Native decode-multi failed", wire=truncated)
    trailing = good_wire + b"\x00"
    reject_sidecar("trailing-codestream", lambda obj: obj.update(codestream=fingerprint(trailing)),
                   "trailing bytes after EOI", wire=trailing)
    other_raw_id = str(request["sofOrder"][2])
    other = (root / request["components"][other_raw_id]["path"]).read_bytes()
    swapped_plane = root / "swapped-endian-matched.raw"
    swapped_plane.write_bytes(b"".join(other[i:i + 2][::-1] for i in range(0, len(other), 2)))
    swapped = ["--original", f"{record}={swapped_plane}"]
    reject_sidecar("swapped-plane", lambda obj: None, "exceeds NEAR", extra=swapped)
    reject_sidecar("staging-cap", lambda obj: None, "staging byte limit exceeded",
                   extra=["--max-staging-bytes", str(len(good_wire) + 13)])
    assert good_raw.exists() and good_report.exists() and not list(root.glob(".moonjls-exchange-*"))
    bad_sidecar.write_text(json.dumps(clean))
    bad_jls.write_bytes(good_wire)
    partial_original = run(retry + original_args[:2])
    assert partial_original["components"][record]["originalComparison"]["status"] == "passed"
    assert partial_original["components"][other_raw_id]["originalComparison"]["status"] == "not_run"
    assert retry_raw.read_bytes() == good_raw.read_bytes()
    assert not list(root.glob(".moonjls-exchange-*"))
    no_original = run(restore[:-4] + ["--out", root / "no-original.raw", "--report", root / "no-original.json"])
    assert all(record["originalComparison"]["status"] == "not_run" for record in no_original["components"].values())
    return failures


def injected_faults(args, paths):
    _, jls, sidecar, expected, _, _, _, _ = paths
    root = jls.parent
    raw, report = root / "injected.raw", root / "injected.json"
    opts = SimpleNamespace(consumer=args.consumer, jls=jls, sidecar=sidecar, out=raw, report=report,
                           original=[], timeout_seconds=15, chunk_bytes=64, max_file_bytes=16000,
                           max_pixels=1000, max_metadata_bytes=1024, max_staging_bytes=16000)
    write = multiplane.StageBudget.write
    link = Path.hardlink_to
    outcomes = {}

    def intercept_write(mode):
        def injected(disk, file, data, position):
            if file.name.endswith("/output") and file.mode == "xb+" and position:
                if mode == "cancel":
                    os.kill(os.getpid(), signal.SIGINT)
                raise OSError("injected reconstruction write failure")
            return write(disk, file, data, position)
        return injected

    for mode, exception in (("write-failure", OSError), ("cancel", KeyboardInterrupt)):
        with patch.object(multiplane.StageBudget, "write", intercept_write(mode)):
            try:
                multiplane.restore(opts)
            except exception:
                assert not raw.exists() and not report.exists() and not list(root.glob(".moonjls-exchange-*"))
                outcomes[mode] = {"status": "passed", "beforeCompletion": True, "temporaryFiles": 0}
            else:
                raise AssertionError(f"expected {mode}")

    def occupy_completion(path, staged):
        if path == report:
            assert raw.is_file()
            path.write_bytes(b"unrelated file")
        return link(path, staged)

    with patch.object(Path, "hardlink_to", occupy_completion):
        try:
            multiplane.restore(opts)
        except FileExistsError:
            assert not raw.exists() and report.read_bytes() == b"unrelated file"
            assert not list(root.glob(".moonjls-exchange-*"))
        else:
            raise AssertionError("expected no-clobber failure")
    report.unlink()  # This fixture created the file used to simulate the conflicting writer.
    result = multiplane.restore(opts)
    assert raw.read_bytes() == expected.read_bytes() and result["status"] == "passed"
    outcomes["completion-collision-and-retry"] = {"status": "passed", "unrelatedFilePreserved": True,
                                                   "retrySha256": result["reconstruction"]["sha256"]}
    return outcomes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, required=True)
    parser.add_argument("--consumer", type=Path, required=True)
    parser.add_argument("--cli", type=Path, required=True)
    args = parser.parse_args()
    args.directory = args.directory.resolve()
    args.directory.mkdir()
    ids = [11, 4, 19]
    cases = [
        ("independent", ids, 255, [plan(id) for id in ids], 1),
        ("line", ids, 4095, [plan(ids, 1)], 7),
        ("sample", ids, 1023, [plan(ids, 2)], 4096),
        ("mixed", ids, 255, [plan(ids[:2], 2), plan(ids[2])], 7),
        ("two-reversed-sos", ids[:2], 63, [plan(ids[1]), plan(ids[0])], 1),
        ("four", [11, 4, 19, 53], 65535, [plan([11, 4], 1), plan(53), plan(19)], 4096),
    ]
    records = [exchange_case(args, *case) for case in cases]
    negative = failures(args, records[0][1])
    faults = injected_faults(args, records[0][1])
    print(json.dumps({"status": "passed", "cases": [record for record, _ in records], "failures": negative,
                      "injectedHostFaults": faults}, indent=2))


if __name__ == "__main__":
    main()
