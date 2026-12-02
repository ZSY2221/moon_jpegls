"""Verify two real Native scan comparisons, their quota, and independent recovery."""

import argparse
import json
from pathlib import Path
import sys

from verify import digest, run


HERE = Path(__file__).resolve().parent
IDS = [11, 4, 19]
LILY_BYTES = [48953, 58214, 58444, 49721]


def lily_request(root, planes):
    calibrations = (("-0.25", "0.74999999999999"), ("0.5", "1.50"), ("1.5", "0"))
    components = {}
    for index, id in enumerate(IDS):
        scale, epsilon = calibrations[index]
        components[str(id)] = {
            "name": f"Lily page {index}", "format": "pgm",
            "path": str(planes / f"lily-page-{index}.pgm"),
            "calibration": {"source": "user_declared", "scale": scale, "offset": "0",
                            "epsilon": epsilon, "unit": "count"},
        }
    request = root / "lily.json"
    request.write_text(json.dumps({
        "schema": "moonjls.raster-exchange-request/v2", "width": 144, "height": 111,
        "bits": 16, "maxval": 65535, "sofOrder": IDS, "components": components,
        "scans": [{"componentIds": [11, 4], "interleave": 2}, {"componentIds": [19], "interleave": 0}],
    }))
    return request


def trial(args, label, request):
    document = json.loads(request.read_text())
    originals = {id: request.parent / document["components"][str(id)]["path"] for id in document["sofOrder"]}
    source_record = {str(id): {"bytes": path.stat().st_size, "sha256": digest(path)}
                     for id, path in originals.items()}
    source_samples = document["width"] * document["height"] * len(originals)
    root = args.directory / label
    root.mkdir()
    wire = root / "winner.jls"
    sidecar = root / "winner.raster.json"
    limits = ["--max-file-bytes", str(128 << 20), "--max-staging-bytes", str(512 << 20),
              "--max-pixels", str(source_samples), "--chunk-bytes", "65536"]
    cli = [sys.executable, str(HERE / "multiplane.py")]
    common = ["--consumer", str(args.consumer), "--jls", str(wire), "--sidecar", str(sidecar), *limits]
    command = [*cli, "compare", *common, "--cli", str(args.cli), "--request", str(request)]
    encode = run(command, measured_child=args.consumer)
    record = encode["result"]
    assert record["schema"] == "moonjls.native-raster-scan-comparison/v1"
    assert record["status"] == "passed" and record["requestSha256"] == digest(request)
    assert record["originals"].keys() == source_record.keys()
    for id, expected in source_record.items():
        assert all(record["originals"][id][key] == value for key, value in expected.items())
    source_staged = source_samples * 2
    assert record["sourceStagedBytes"] == source_staged
    assert record["stagingAccounting"] == "cumulative_bytes_written"
    rows = record["candidates"]
    assert all(row["status"] == "passed" for row in rows)
    ordered = sorted(rows, key=lambda row: (row["codestream"]["bytes"], len(row["scans"]), row["id"]))
    winner = record["winner"]
    assert winner["id"] == ordered[0]["id"]
    assert winner["sidecar"] == {"bytes": sidecar.stat().st_size, "sha256": digest(sidecar)}
    assert winner["codestream"] == {"bytes": wire.stat().st_size, "sha256": digest(wire)}
    accounted = request.stat().st_size + source_staged + sum(row["stagingBytes"] for row in rows) + sidecar.stat().st_size
    assert record["stagingBytes"] == accounted <= record["maxStagingBytes"]
    restore_script = (args.restore_script or HERE / "multiplane.py").resolve(strict=True)
    restored = root / "recovered.u16le"
    restore = run([sys.executable, str(restore_script), "restore", *common,
                   "--out", str(restored), "--report", str(root / "restore.json"),
                   *(arg for id, path in originals.items() for arg in ("--original", f"{id}={path}"))],
                  measured_child=args.consumer)
    decoded = restore["result"]
    assert decoded["reconstruction"] == ordered[0]["reconstruction"] == {
        "bytes": source_staged, "sha256": digest(restored),
    }
    for id, measured in decoded["components"].items():
        assert measured["originalComparison"] == ordered[0]["components"][id]["originalComparison"]
        assert measured["originalComparison"]["status"] == "passed"
    result = {"fixture": label, "sourceBytes": sum(item["bytes"] for item in source_record.values()),
              "samples": source_samples, "input": source_record, "encode": encode, "restore": restore}
    assert not list(root.glob(".moonjls-exchange-*"))
    if label == "lily":
        assert [row["codestream"]["bytes"] for row in rows] == LILY_BYTES
        before = root / "quota"
        before.mkdir()
        cap = request.stat().st_size + source_staged + rows[0]["stagingBytes"] + 20000
        limited = [*cli, "compare", "--consumer", str(args.consumer), "--cli", str(args.cli),
                   "--request", str(request), "--jls", str(before / "winner.jls"),
                   "--sidecar", str(before / "winner.raster.json"), "--max-staging-bytes", str(cap)]
        quota = run(limited, expected_exit=1)["result"]
        assert quota["status"] == "failed" and "staging byte limit" in quota["error"]
        assert quota["candidates"][0]["status"] == "passed" and quota["candidates"][1]["status"] == "failed"
        assert "winner" not in quota and not list(before.iterdir())
        result["cumulativeQuota"] = {"status": "passed", "attempt": quota}
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cli", type=Path, required=True)
    parser.add_argument("--consumer", type=Path, required=True)
    parser.add_argument("--lily", type=Path, help="ordinary PGM files from verify_user_raster.py prepare")
    parser.add_argument("--large", type=Path, help="existing v2 request for the independent 67,117,056 B G2 fixture")
    parser.add_argument("--directory", type=Path, required=True)
    parser.add_argument("--restore-script", type=Path, help="optionally use the script from a prior public archive")
    args = parser.parse_args()
    if not args.lily and not args.large:
        parser.error("provide a Lily directory, a large request, or both")
    for name in ("cli", "consumer"):
        setattr(args, name, getattr(args, name).resolve(strict=True))
    args.directory = args.directory.resolve()
    args.directory.mkdir()
    result = {"status": "running", "cliSha256": digest(args.cli), "consumerSha256": digest(args.consumer),
              "resourceMethod": "10 ms polling of Python host and matching Native decode process VmHWM",
              "cases": []}
    try:
        if args.lily:
            sources = lily_request(args.directory, args.lily.resolve(strict=True))
            result["cases"].append(trial(args, "lily", sources))
        if args.large:
            measured = trial(args, "synthetic", args.large.resolve(strict=True))
            assert measured["sourceBytes"] == 67_117_056
            result["cases"].append(measured)
        result["status"] = "passed"
    except Exception as error:
        result.update(status="failed", error=str(error))
        raise
    finally:
        with (args.directory / "receipt.json").open("x") as out:
            json.dump(result, out, indent=2)
            out.write("\n")


if __name__ == "__main__":
    main()
