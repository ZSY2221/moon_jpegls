#!/usr/bin/env python3
"""Measure the public fixture on the same filesystem, alternating source variants."""

import argparse
import hashlib
import json
from pathlib import Path
import platform
import re
import resource
import statistics
import subprocess
import sys
from time import monotonic_ns, process_time_ns


def sha(path):
    digest = hashlib.sha256()
    with path.open("rb") as source:
        while data := source.read(65536):
            digest.update(data)
    return digest.hexdigest()


def run_restore(script, command):
    start = monotonic_ns()
    cpu_start = process_time_ns()
    sys.path.insert(0, str(script.parent))
    import multiplane
    assert Path(multiplane.__file__).resolve() == script
    budget = multiplane.budget
    write = multiplane.StageBudget.write
    launches = 0
    first_row = None

    def counted_budget(*args):
        nonlocal launches
        launches += 1
        return budget(*args)

    def mark_row(disk, file, data, position):
        nonlocal first_row
        if first_row is None and Path(file.name).name == "output":
            first_row = monotonic_ns() - start
        return write(disk, file, data, position)

    multiplane.budget = counted_budget
    multiplane.StageBudget.write = mark_row
    sys.argv = [str(script), *command]
    multiplane.main()
    children = resource.getrusage(resource.RUSAGE_CHILDREN)
    cpu = process_time_ns() - cpu_start + round((children.ru_utime + children.ru_stime) * 10**9)
    print(f"MOONJLS_BUDGET_LAUNCHES {launches} {first_row} {cpu}", file=sys.stderr)


def measure(args, scripts):
    output = {"status": "passed", "platform": platform.platform(), "python": platform.python_version(),
              "method": "alternating AB/BA, same filesystem and Native binary, wait4 child RSS",
              "sourceSha256": {name: sha(path) for name, path in scripts.items()},
              "consumerSha256": sha(args.consumer), "launcherSha256": sha(args.launcher), "cases": []}
    for case in args.case:
        fixture = args.fixtures / case
        jls, sidecar = fixture / "image.jls", fixture / "image.raster.json"
        request = json.loads((fixture / "request.json").read_text())
        expected = json.loads(sidecar.read_text())["reconstruction"]
        assert args.output.stat().st_dev == jls.stat().st_dev
        assert all(path.stat().st_dev == jls.stat().st_dev for path in scripts.values())
        originals = [arg for id in request["sofOrder"] for arg in (
            "--original", f"{id}={fixture / request['components'][str(id)]['path']}",
        )]
        observed = []
        fingerprints = None
        for pair in range(args.pairs):
            order = ("baseline", "candidate") if pair % 2 == 0 else ("candidate", "baseline")
            if args.baseline_only:
                order = ("baseline",)
            for name in order:
                raw = args.output / f"{case}-{pair}-{name}.raw"
                report = raw.with_suffix(".json")
                command = [args.launcher, sys.executable, __file__, "--run", scripts[name], "restore",
                           "--consumer", args.consumer, "--jls", jls, "--sidecar", sidecar,
                           "--out", raw, "--report", report, *originals]
                run = subprocess.run(command, capture_output=True, timeout=45, check=True)
                elapsed, rss = map(int, re.search(rb"MOONJLS_BENCH_RESOURCE (\d+) (\d+)", run.stderr).groups())
                launches, first, cpu = map(int, re.search(rb"MOONJLS_BUDGET_LAUNCHES (\d+) (\d+) (\d+)", run.stderr).groups())
                result = json.loads(run.stdout)
                assert result["status"] == "passed" and result["reconstruction"] == expected
                assert all(info["originalComparison"]["status"] == "passed" for info in result["components"].values())
                assert raw.stat().st_size == expected["bytes"] and sha(raw) == expected["sha256"]
                hashes = {"report": sha(report), "stdout": hashlib.sha256(run.stdout).hexdigest()}
                fingerprints = fingerprints or hashes
                assert fingerprints == hashes
                observed.append({"pair": pair + 1, "variant": name, "wallNs": elapsed, "firstVerifiedRowNs": first,
                                 "budgetProcesses": launches, "hostRssKiB": rss, "cpuNs": cpu})
        names = ("baseline",) if args.baseline_only else scripts
        medians = {name: {field: statistics.median(item[field] for item in observed if item["variant"] == name)
                          for field in ("wallNs", "firstVerifiedRowNs", "budgetProcesses", "hostRssKiB", "cpuNs")}
                   for name in names}
        output["cases"].append({"case": case, "codestreamSha256": sha(jls), "sidecarSha256": sha(sidecar),
                                "reconstruction": expected, "reportSha256": fingerprints["report"],
                                "stdoutSha256": fingerprints["stdout"], "runs": observed, "medians": medians})
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for item in ("baseline", "candidate", "consumer", "launcher", "fixtures", "output"):
        parser.add_argument(f"--{item}", type=Path, required=item != "candidate")
    parser.add_argument("--case", action="append", default=[])
    parser.add_argument("--pairs", type=int, default=8)
    parser.add_argument("--baseline-only", action="store_true")
    args = parser.parse_args()
    if not 1 <= args.pairs <= 20 or (not args.baseline_only and args.candidate is None):
        parser.error("use 1–20 pairs and provide a candidate unless collecting the baseline only")
    args.case = args.case or ["sample", "mixed", "independent"]
    args.output.mkdir()
    scripts = {"baseline": args.baseline.resolve(strict=True)}
    if not args.baseline_only:
        scripts["candidate"] = args.candidate.resolve(strict=True)
    print(json.dumps(measure(args, scripts), indent=2))


if __name__ == "__main__":
    if sys.argv[1:2] == ["--run"]:
        run_restore(Path(sys.argv[2]), sys.argv[3:])
    else:
        main()
