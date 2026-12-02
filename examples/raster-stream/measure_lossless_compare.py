#!/usr/bin/env python3
"""Alternate frozen and candidate v2 lossless comparison on one bounded fixture."""

import argparse
import json
from pathlib import Path
import re
import statistics
import subprocess
import sys
from time import monotonic_ns

from verify import digest


def instrument(script, command):
    started = monotonic_ns()
    sys.path.insert(0, str(script.parent))
    import multiplane
    assert Path(multiplane.__file__).resolve() == script
    write = multiplane.StageBudget.write
    first = None

    def first_row(disk, writer, data, position):
        nonlocal first
        if first is None and Path(writer.name).name == "output":
            first = monotonic_ns() - started
            print(f"MOONJLS_FIRST_ROW {first}", file=sys.stderr)
        return write(disk, writer, data, position)

    multiplane.StageBudget.write = first_row
    sys.argv = [str(script), *command]
    multiplane.main()


def arguments(fixture, consumer, raw, report):
    return ["restore", "--consumer", str(consumer), "--jls", str(fixture / "encoded.jls"),
            "--sidecar", str(fixture / "raster.json"), "--out", str(raw), "--report", str(report),
            *(value for id in (11, 4, 19) for value in ("--original", f"{id}={fixture / f'c{id}.u16le'}"))]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ("directory", "baseline", "candidate", "fixture", "consumer", "launcher"):
        parser.add_argument(f"--{option}", required=True, type=Path)
    args = parser.parse_args()
    args.directory.mkdir()
    fixture = args.fixture.resolve()
    expected = json.loads((fixture / "raster.json").read_text())["reconstruction"]
    methods = {name: getattr(args, name).resolve(strict=True) for name in ("baseline", "candidate")}
    results = []
    for trial in range(6):
        for method in (("baseline", "candidate") if trial % 2 == 0 else ("candidate", "baseline")):
            raw = args.directory / f"{trial}-{method}.raw"
            report = raw.with_suffix(".json")
            command = [args.launcher, sys.executable, __file__, "--run", methods[method],
                       *arguments(fixture, args.consumer, raw, report)]
            result = subprocess.run(command, capture_output=True, text=True, timeout=45)
            assert result.returncode == 0, result.stderr
            elapsed, rss = map(int, re.search(r"MOONJLS_BENCH_RESOURCE (\d+) (\d+)", result.stderr).groups())
            first = int(re.search(r"MOONJLS_FIRST_ROW (\d+)", result.stderr).group(1))
            reply = json.loads(result.stdout)
            assert raw.stat().st_size == expected["bytes"] and digest(raw) == expected["sha256"]
            assert reply["reconstruction"] == expected and reply["status"] == "passed"
            assert all(component["originalComparison"]["maxSampleError"] == 0 for component in reply["components"].values())
            results.append({"pair": trial + 1, "method": method, "firstVerifiedRowNs": first,
                            "wallNs": elapsed, "rssKiB": rss})

    damaged = args.directory / "damaged.u16le"
    # The smallest documented fixture is used here. Copy in bounded chunks.
    with (fixture / "c11.u16le").open("rb") as before, damaged.open("xb") as after:
        first = before.read(1)[0]
        after.write(bytes([first ^ 1]))
        while data := before.read(65536):
            after.write(data)
    raw, report = (args.directory / name for name in ("fault.raw", "fault.json"))
    command = arguments(fixture, args.consumer, raw, report)
    command[command.index(f"11={fixture / 'c11.u16le'}")] = f"11={damaged}"
    failure = subprocess.run([sys.executable, methods["candidate"], *command], capture_output=True, text=True, timeout=45)
    assert failure.returncode != 0 and "component 11 row 0 exceeds NEAR" in failure.stderr
    assert not raw.exists() and not report.exists()
    medians = {name: {field: statistics.median(result[field] for result in results if result["method"] == name)
                      for field in ("wallNs", "firstVerifiedRowNs", "rssKiB")} for name in methods}
    print(json.dumps({"status": "passed", "method": "alternating AB/BA, Linux wait4 peak RSS and process wall time",
                      "baselineSha256": digest(methods["baseline"]), "candidateSha256": digest(methods["candidate"]),
                      "sourceJlsSha256": digest(fixture / "encoded.jls"), "reconstruction": expected,
                      "medians": medians, "runs": results, "losslessOriginalMutation": failure.stderr.strip()}, indent=2))


if __name__ == "__main__":
    if sys.argv[1:2] == ["--run"]:
        instrument(Path(sys.argv[2]), sys.argv[3:])
    else:
        main()
