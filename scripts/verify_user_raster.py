"""Prepare ordinary Lily plane files and verify a browser v2 export outside the workbench."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys


ROOT = Path(__file__).resolve().parents[1]
LILY_PPM = ROOT / "web/samples/lily-16.ppm"
LILY_EXTRACTOR = ROOT / "web/samples/extract_lily.py"
LILY_PPM_SHA256 = "364565515c9623b242a02f92ce3dd6057fff898309c00acf6b9334cbca088239"
LILY_TIFF_SHA256 = "395c2f0194c25b9824a8cd79266920362a0816bc9e906dd392adce2d8309af03"
LILY_WIDTH, LILY_HEIGHT = 144, 111
MAX_INPUT_BYTES = 4 * 1024 * 1024
MAX_DOCUMENT_BYTES = 1024 * 1024


def require(condition, message):
    if not condition:
        raise ValueError(message)


def fingerprint(path, limit=None):
    digest = sha256()
    size = 0
    with path.open("rb") as source:
        while data := source.read(65536):
            size += len(data)
            require(limit is None or size <= limit, f"{path.name} exceeds verification size limit")
            digest.update(data)
    return {"bytes": size, "sha256": digest.hexdigest()}


def write_json(path, value):
    with path.open("x", encoding="utf-8") as target:
        json.dump(value, target, indent=2, ensure_ascii=False)
        target.write("\n")


def read_json(path):
    with path.open("rb") as source:
        data = source.read(MAX_DOCUMENT_BYTES + 1)
    require(len(data) <= MAX_DOCUMENT_BYTES, f"{path.name} exceeds document size limit")
    return json.loads(data)


def prepare(args):
    width, height = LILY_WIDTH, LILY_HEIGHT
    header = f"P6\n{width} {height}\n65535\n".encode("ascii")
    source_size = len(header) + width * height * 6
    with LILY_PPM.open("rb") as source:
        data = source.read(source_size + 1)
    require(len(data) == source_size and data.startswith(header) and sha256(data).hexdigest() == LILY_PPM_SHA256,
            "checked-in Lily source does not match the pinned 16-bit crop")
    args.directory.mkdir(parents=True)
    payload = data[len(header):]
    pgm_header = f"P5\n{width} {height}\n65535\n".encode("ascii")
    outputs = []
    for page in range(3):
        plane = bytearray(width * height * 2)
        plane[::2] = payload[page * 2::6]
        plane[1::2] = payload[page * 2 + 1::6]
        target = args.directory / f"lily-page-{page}.pgm"
        with target.open("xb") as file:
            file.write(pgm_header)
            file.write(plane)
        outputs.append({"page": page, "name": target.name, "format": "pgm", "byteOrder": "big", "sampleBytes": 2,
                        **fingerprint(target)})
    receipt = {
        "schema": "moonjls.lily-plane-sources/1",
        "source": "Lily of the Valley confocal fluorescence microscopy, uint16 counts",
        "license": "CC0",
        "acquisition": {"by": "Genevieve Buckley", "at": "Monash Micro Imaging", "year": 2018},
        "sourceTiff": {
            "sha256": LILY_TIFF_SHA256,
            "url": "https://gitlab.com/scikit-image/data/-/blob/"
                   "2cdc5ce89b334d28f06a58c9f0ca21aa6992a5ba/lily-of-the-valley-fluorescence.tif",
            "verifiedInThisRun": False,
        },
        "pinnedPpm": {"path": LILY_PPM.relative_to(ROOT).as_posix(), "sha256": LILY_PPM_SHA256, "bytes": source_size},
        "cropOrigin": [395, 344],
        "width": width,
        "height": height,
        "bits": 16,
        "maxval": 65535,
        "unit": "count",
        "cropExtractor": {"path": LILY_EXTRACTOR.relative_to(ROOT).as_posix(), **fingerprint(LILY_EXTRACTOR)},
        "planeExtractor": {"path": "scripts/verify_user_raster.py", **fingerprint(Path(__file__))},
        "planes": outputs,
    }
    write_json(args.directory / "sources.json", receipt)
    return receipt


def check_browser_report(path, sidecar, sidecar_file):
    report = read_json(path)
    output = report["output"]
    raster = report["rasterExchange"]
    require(report["status"] == "passed" and report["stream"]["strictEoi"] is True,
            "browser report did not pass strict decode")
    require(all(output[key] == value for key, value in sidecar["codestream"].items()),
            "browser output disagrees with downloaded codestream")
    require(raster["sidecar"] == sidecar_file
            and all(raster[key] == sidecar[key] for key in ("codec", "codestream", "reconstruction", "components")),
            "browser report disagrees with downloaded v2 sidecar")
    return {"status": "passed", "runId": report["runId"], "backend": report["backend"], **fingerprint(path)}


def run_restore(args, consumer, originals, stem):
    raw = args.out_dir / f"{stem}.u16le"
    report = args.out_dir / f"{stem}.json"
    command = [
        sys.executable, str(consumer), "restore", "--consumer", str(args.consumer.resolve()),
        "--jls", str(args.jls.resolve()), "--sidecar", str(args.sidecar.resolve()),
        "--out", str(raw), "--report", str(report),
        "--max-file-bytes", str(MAX_INPUT_BYTES * 2), "--max-staging-bytes", str(MAX_INPUT_BYTES * 4),
        "--timeout-seconds", "30",
    ]
    for id, path in originals.items():
        command += ["--original", f"{id}={path.resolve()}"]
    completed = subprocess.run(command, cwd=args.out_dir, capture_output=True, text=True, timeout=60)
    require(completed.returncode == 0, f"Native {stem} failed: {completed.stderr.strip()}")
    return raw, read_json(report)


def compare_reference(wire, codestream, raw, sidecar):
    # The oracle deliberately decodes the bounded browser fixture in full.
    import oracle

    oracle.verify_version()
    version = {
        "wheel": oracle.codecs.__version__,
        "nativeLibrary": oracle.codecs.jpegls_version(),
        "codestream": codestream,
        "method": "direct same-stream decode and sample comparison in SOF order; no header adaptation",
    }
    try:
        result = oracle.decode_native(wire)
    except oracle.codecs.JpeglsError as error:
        message = str(error)
        unsupported = "parameter value that is not supported by the CharLS decoder" in message
        return {**version, "status": "reference_unsupported" if unsupported else "reference_error", "diagnostic": message}
    ids = sidecar["codec"]["sofOrder"]
    width, height = (sidecar["raster"][key] for key in ("width", "height"))
    if result.shape != (len(ids), height, width):
        return {**version, "status": "samples_mismatch", "referenceShape": list(result.shape),
                "expectedShape": [len(ids), height, width]}
    digest = sha256()
    with raw.open("rb") as actual:
        for id, plane in zip(ids, result, strict=True):
            for y, line in enumerate(plane):
                row = line.tobytes()
                expected = actual.read(width * 2)
                require(len(expected) == width * 2, "Native output is missing an expected row")
                if row != expected:
                    offset = next(i for i in range(0, len(row), 2) if row[i:i + 2] != expected[i:i + 2])
                    return {**version, "status": "samples_mismatch", "firstDifference": {
                        "componentIdInSofOrder": id, "x": offset // 2, "y": y,
                        "native": int.from_bytes(expected[offset:offset + 2], "little"),
                        "reference": int.from_bytes(row[offset:offset + 2], "little"),
                    }}
                digest.update(row)
        require(not actual.read(1), "Native output has trailing bytes")
    return {**version, "status": "passed", "sampleCount": int(result.size), "sha256": digest.hexdigest()}


def verify(args):
    consumer = args.restore_script.resolve(strict=True)
    sidecar = read_json(args.sidecar)
    require(sidecar["schema"] == "moonjls.raster-exchange/v2", "expected a raster v2 sidecar")
    sidecar_file = fingerprint(args.sidecar, MAX_DOCUMENT_BYTES)
    codestream = fingerprint(args.jls, MAX_INPUT_BYTES)
    ids = sidecar["codec"]["sofOrder"]
    require(type(ids) is list and 2 <= len(ids) <= 4 and len(set(ids)) == len(ids), "invalid component count or identifiers")
    require(codestream == sidecar["codestream"], "downloaded JLS disagrees with sidecar fingerprint")
    originals = {}
    for entry in args.original:
        id, separator, path = entry.partition("=")
        require(separator and path and id in map(str, ids) and id not in originals, "use one --original ID=PATH per plane")
        originals[id] = Path(path)
    require(set(originals) == set(map(str, ids)), "verification with originals requires every sidecar component")
    input_bytes = 0
    for id, path in originals.items():
        observed = fingerprint(path, MAX_INPUT_BYTES - input_bytes)
        require(all(sidecar["components"][id]["original"][key] == value for key, value in observed.items()),
                f"original {id} does not match its v2 fingerprint")
        input_bytes += observed["bytes"]
    browser = check_browser_report(args.report, sidecar, sidecar_file) if args.report else {"status": "not_run"}
    args.out_dir = args.out_dir.resolve()
    args.out_dir.mkdir(parents=True)
    raw, with_originals = run_restore(args, consumer, originals, "with-originals")
    no_raw, without_originals = run_restore(args, consumer, {}, "without-originals")
    expected = sidecar["reconstruction"]
    require(fingerprint(raw, MAX_INPUT_BYTES * 2) == fingerprint(no_raw, MAX_INPUT_BYTES * 2) == expected,
            "reconstruction digests differ")
    for report in (with_originals, without_originals):
        require(report["status"] == "passed" and report["sidecarSha256"] == sidecar_file["sha256"]
                and all(report[key] == sidecar[key] for key in ("codec", "codestream", "reconstruction", "raster")),
                "independent Native report disagrees with the selected exchange")
    checks = {}
    for id in map(str, ids):
        expected_component = sidecar["components"][id]
        verified = with_originals["components"][id]
        unverified = without_originals["components"][id]
        require(all(verified[key] == expected_component[key] for key in (
            "calibration", "nearLimit", "actualNear", "physicalErrorBound", "reconstruction", "originalComparison")),
            f"Native result for component {id} disagrees with selected export")
        comparison = verified["originalComparison"]
        require(comparison["status"] == "passed" and comparison["verifiedSamples"] == verified["samples"]
                and comparison["maxSampleError"] <= verified["actualNear"]
                and unverified["originalComparison"]["status"] == "not_run",
                f"incorrect Native verification coverage for component {id}")
        checks[id] = {"withOriginal": comparison, "withoutOriginal": unverified["originalComparison"],
                      "reconstruction": verified["reconstruction"]}
    reference = {"status": "not_run"}
    if args.charls:
        with args.jls.open("rb") as file:
            wire = file.read(MAX_INPUT_BYTES + 1)
        require(len(wire) == codestream["bytes"] and sha256(wire).hexdigest() == codestream["sha256"],
                "JLS changed before reference decode")
        reference = compare_reference(wire, codestream, raw, sidecar)
    result = {
        "schema": "moonjls.user-raster-verification/1",
        "status": "failed" if reference["status"] in {"reference_error", "samples_mismatch"} else "passed",
        "native": {"status": "passed", "consumer": fingerprint(args.consumer), "restoreScript": fingerprint(consumer),
                   "components": checks, "reconstruction": expected},
        "browserReport": browser,
        "codestream": codestream,
        "sidecar": sidecar_file,
        "charls": reference,
    }
    write_json(args.out_dir / "verification.json", result)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    prep = modes.add_parser("prepare", help="split the pinned RGB16 crop into ordinary PGM inputs")
    prep.add_argument("directory", type=Path)
    prep.set_defaults(execute=prepare)
    check = modes.add_parser("verify", help="verify a retained browser candidate with an outside Native executable")
    for name in ("consumer", "jls", "sidecar", "out-dir"):
        check.add_argument(f"--{name}", required=True, type=Path)
    check.add_argument("--report", type=Path, help="optional workbench JSON report for the selected files")
    check.add_argument("--original", action="append", default=[], metavar="ID=PATH")
    check.add_argument("--restore-script", type=Path, default=ROOT / "examples/raster-stream/multiplane.py",
                       help="use a pinned copy from a released package for compatibility checks")
    check.add_argument("--charls", action="store_true", help="compare with the pinned imagecodecs wheel")
    check.set_defaults(execute=verify)
    args = parser.parse_args()
    try:
        result = args.execute(args)
    except (OSError, ValueError, KeyError, TypeError, ImportError, RuntimeError, subprocess.TimeoutExpired) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, indent=2, ensure_ascii=True))
    return 1 if result.get("status") == "failed" else 0


if __name__ == "__main__":
    raise SystemExit(main())
