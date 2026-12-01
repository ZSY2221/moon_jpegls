#!/usr/bin/env python3
"""Host for the bounded JPEG-LS physical exchange example.

The installed MoonBit executable performs JPEG-LS decoding and exact budget
validation. This host validates file linkage, manages files, and optionally
checks the original integer raster, with no dependency on the source checkout.
"""
import argparse
import hashlib
import json
import os
import subprocess
import tempfile
from contextlib import ExitStack
from pathlib import Path
from struct import iter_unpack
from unicodedata import category

FILE_LIMIT = 4 * 1024 * 1024
SIDECAR_LIMIT = 16 * 1024
PGM_HEADER_LIMIT = 64 * 1024
SCHEMA = "moonjls.raster-exchange/v1"
WHITE = b" \r\n\v\t\f"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_bounded(path, limit=FILE_LIMIT):
    with path.open("rb") as file:
        data = file.read(limit + 1)
    require(0 < len(data) <= limit, f"invalid size for {path.name}; limit {limit} bytes")
    return data


def sha(data):
    return hashlib.sha256(data).hexdigest()


def fingerprint(declaration, data, label):
    require(type(declaration["bytes"]) is int and declaration["bytes"] == len(data),
            f"{label} length disagrees with sidecar")
    require(declaration["sha256"] == sha(data), f"{label} SHA-256 disagrees with sidecar")


def integer(data, key, low, high):
    value = data[key]
    require(type(value) is int and low <= value <= high, f"invalid {key}")
    return value


def declaration_fields(declaration, limit):
    integer(declaration, "bytes", 1, limit)
    digest = declaration["sha256"]
    require(isinstance(digest, str) and len(digest) == 64 and
            all(c in "0123456789abcdef" for c in digest), "invalid SHA-256 string")


def validate(sidecar):
    require(sidecar["schema"] == SCHEMA, "unknown sidecar schema")
    raster = sidecar["raster"]
    width = integer(raster, "width", 1, 65535)
    height = integer(raster, "height", 1, 65535)
    require(width * height * 2 <= FILE_LIMIT, "uint16 raster exceeds bounded exchange limit")
    components = integer(raster, "components", 1, 1)
    require((raster["dtype"], raster["layout"], raster["byteOrder"], components)
            == ("uint16", "row-major", "little", 1), "unsupported output representation")
    codec = sidecar["codec"]
    bits = integer(codec, "bits", 2, 16)
    maxval = integer(codec, "maxval", 1, (1 << bits) - 1)
    near = integer(codec, "near", 0, min(255, maxval // 2))
    require(integer(codec, "pointTransform", 0, 0) == 0 and
            integer(codec, "mappingSelector", 0, 0) == 0, "unsupported codec profile")
    calibration = sidecar["calibration"]
    fields = [calibration[key] for key in ("scale", "offset", "epsilon")]
    require(all(isinstance(field, str) and 0 < len(field) <= 48 for field in fields),
            "decimal calibration fields must be strings")
    unit = calibration["unit"]
    require(isinstance(unit, str) and unit.strip() == unit and
            0 < len(unit.encode("utf-16-le", errors="surrogatepass")) // 2 <= 32 and
            unit.casefold() not in ("unknown", "unspecified", "未知") and
            not any(category(char) in ("Cc", "Zl", "Zp") for char in unit),
            "missing or invalid unit")
    require(calibration["source"] in ("nasa_fixture", "user_declared"), "unknown calibration source")
    original = sidecar["original"]
    require(original["format"] in ("pgm", "raw-u16le", "raw-u16be"),
            "unsupported original raster representation")
    expected_order = {"pgm": "big" if maxval >= 256 else "not_applicable",
                      "raw-u16le": "little", "raw-u16be": "big"}[original["format"]]
    require(original["byteOrder"] == expected_order, "original byte order disagrees with format")
    expected_storage = 1 if original["format"] == "pgm" and maxval < 256 else 2
    require(integer(original, "sampleBytes", 1, 2) == expected_storage,
            "sample storage disagrees with original format")
    for key in ("original", "codestream", "reconstruction"):
        declaration_fields(sidecar[key], FILE_LIMIT)
    extra_bytes = original["bytes"] - width * height * expected_storage
    require(0 < extra_bytes <= PGM_HEADER_LIMIT if original["format"] == "pgm" else extra_bytes == 0,
            "original size disagrees with raster representation")
    if calibration["source"] == "nasa_fixture":
        require((width, height, maxval, original["format"], original["bytes"], original["sha256"])
                == (1440, 720, 65535, "pgm", 2073618,
                    "1adb4e047099b942c229a8d21d33b6227dd2b6af22984d8d9de6b128b0e858a6")
                and fields[:2] == ["0.5", "-10000"] and unit == "m",
                "NASA fixture provenance disagrees with the pinned file and calibration")
    require(sidecar["reconstruction"]["bytes"] == width * height * 2,
            "declared reconstruction byte count disagrees with geometry")
    return width, height, bits, maxval, near, fields


def pgm_raster(data, width, height, maxval):
    at = 0

    def token():
        nonlocal at
        while at < min(len(data), PGM_HEADER_LIMIT):
            if data[at] in WHITE:
                at += 1
            elif data[at] == 35:
                while at < min(len(data), PGM_HEADER_LIMIT) and data[at] not in b"\r\n":
                    at += 1
            else:
                break
        start = at
        while at < min(len(data), PGM_HEADER_LIMIT) and data[at] not in WHITE + b"#":
            at += 1
        require(0 < at - start <= 16, "invalid PGM header token")
        return data[start:at]

    require(token() == b"P5", "original is not binary PGM")
    tokens = [token() for _ in range(3)]
    require(all(t.isdigit() for t in tokens) and list(map(int, tokens)) == [width, height, maxval],
            "PGM geometry or sample range disagrees with sidecar")
    require(at < min(len(data), PGM_HEADER_LIMIT) and data[at] in WHITE, "missing PGM delimiter")
    original_bytes = width * height * (2 if maxval >= 256 else 1)
    separator = 2 if (data[at:at + 2] == b"\r\n" and len(data) - at == original_bytes + 2) else 1
    raster = data[at + separator:]
    require(len(raster) == original_bytes, "PGM raster length mismatch")
    return raster


def samples(data, sample_bytes, byte_order):
    if sample_bytes == 1:
        return iter(data)
    pattern = "<H" if byte_order == "little" else ">H"
    return (record[0] for record in iter_unpack(pattern, data))


def compare(original, reconstruction, declaration, width, height, maxval, near):
    fingerprint(declaration, original, "original")
    original_data = pgm_raster(original, width, height, maxval) if declaration["format"] == "pgm" else original
    original_samples = samples(original_data, declaration["sampleBytes"], declaration["byteOrder"])
    restored_samples = samples(reconstruction, 2, "little")
    maximum = 0
    count = 0
    for source, decoded in zip(original_samples, restored_samples, strict=True):
        require(source <= maxval and decoded <= maxval, "decoded or original sample exceeds MAXVAL")
        maximum = max(maximum, abs(source - decoded))
        require(maximum <= near, f"compression error exceeds NEAR at sample {count}")
        count += 1
    require(count == width * height, "original comparison sample count disagrees with sidecar")
    return {"status": "passed", "verifiedSamples": count, "maxSampleError": maximum}


def unique_json(data):
    def entries(pairs):
        result = {}
        for key, value in pairs:
            require(key not in result, f"duplicate sidecar key: {key}")
            result[key] = value
        return result

    return json.loads(data, object_pairs_hook=entries)


def new_output_path(path):
    parent = path.parent.resolve(strict=True)
    require(parent.is_dir(), f"output parent is not a directory: {parent}")
    target = parent / path.name
    try:
        target.lstat()
    except FileNotFoundError:
        return target
    raise ValueError(f"choose new output and report paths; already exists: {target}")


def remove_published_link(target, staged):
    try:
        current = target.lstat()
    except FileNotFoundError:
        return
    if os.path.samestat(current, staged.stat()):
        target.unlink(missing_ok=True)


def write_outputs(out, report_path, reconstruction, report):
    report_text = json.dumps(report, indent=2) + "\n"
    with (
        tempfile.TemporaryDirectory(dir=out.parent, prefix=".moonjls-restore-") as raw_dir,
        tempfile.TemporaryDirectory(dir=report_path.parent, prefix=".moonjls-restore-") as report_dir,
    ):
        staged_raw = Path(raw_dir) / "raster"
        staged_report = Path(report_dir) / "report"
        staged_raw.write_bytes(reconstruction)
        staged_report.write_text(report_text, encoding="utf-8")
        # Each link publishes a complete file only if the destination is still free.
        with ExitStack() as rollback:
            rollback.callback(remove_published_link, out, staged_raw)
            out.hardlink_to(staged_raw)
            rollback.callback(remove_published_link, report_path, staged_report)
            report_path.hardlink_to(staged_report)
            rollback.pop_all()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--consumer", type=Path, required=True)
    parser.add_argument("--jls", type=Path, required=True)
    parser.add_argument("--sidecar", type=Path, required=True)
    parser.add_argument("--original", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    out = new_output_path(args.out)
    report_path = new_output_path(args.report)
    require(out != report_path, "raster and report paths must be distinct")
    sidecar_data = read_bounded(args.sidecar, SIDECAR_LIMIT)
    sidecar = unique_json(sidecar_data)
    width, height, bits, maxval, near, linear = validate(sidecar)
    encoded = read_bounded(args.jls)
    fingerprint(sidecar["codestream"], encoded, "JPEG-LS")
    with tempfile.TemporaryDirectory(prefix="moonjls-restore-") as working:
        input_path = Path(working) / "input.jls"
        output_path = Path(working) / "output.raw"
        input_path.write_bytes(encoded)
        proc = subprocess.run(
            [str(args.consumer.resolve()), "restore", str(input_path), str(output_path),
             *map(str, (width, height, bits, maxval, near)), *linear],
            capture_output=True, text=True, timeout=60,
        )
        require(proc.returncode == 0, f"public MoonBit consumer failed: {proc.stderr.strip()}")
        reconstruction = read_bounded(output_path)
    require(len(reconstruction) == width * height * 2, "recovered raster byte count mismatch")
    fingerprint(sidecar["reconstruction"], reconstruction, "reconstructed raster")
    comparison = {"status": "not_run", "verifiedSamples": 0, "maxSampleError": None}
    if args.original is not None:
        comparison = compare(read_bounded(args.original), reconstruction, sidecar["original"],
                             width, height, maxval, near)
    report = {
        "schema": "moonjls.raster-restore/v1",
        "status": "passed",
        "sidecarSha256": sha(sidecar_data),
        "codestreamSha256": sha(encoded),
        "reconstructionSha256": sha(reconstruction),
        "raster": sidecar["raster"],
        "samples": width * height,
        "physicalErrorBound": proc.stdout.strip(),
        "unit": sidecar["calibration"]["unit"],
        "originalComparison": comparison,
        "reference": {"status": "not_run"},
    }
    write_outputs(out, report_path, reconstruction, report)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError, subprocess.TimeoutExpired) as failure:
        raise SystemExit(str(failure))
