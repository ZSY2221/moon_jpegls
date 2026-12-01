"""Compare two Linux release CLI binaries on identical planar encode contracts."""

import argparse
import hashlib
import json
from pathlib import Path
import platform
import re
from statistics import median
import subprocess
import sys
from time import perf_counter_ns


def digest(data):
    return hashlib.sha256(data).hexdigest()


def summary(values):
    center = median(values)
    return {
        "median": center,
        "min": min(values),
        "max": max(values),
        "mad": median(abs(value - center) for value in values),
    }


def measurements(command, raw, timeout):
    started = perf_counter_ns()
    proc = subprocess.run(command, input=raw, capture_output=True, timeout=timeout)
    total = (perf_counter_ns() - started) / 1_000_000
    stderr = proc.stderr.decode(errors="replace")
    if proc.returncode != 0:
        raise RuntimeError(f"CLI exited {proc.returncode} for {command}: {stderr}")
    return proc.stdout, stderr, total


def resource_child(argv):
    import resource

    timeout, *command = argv
    raw = sys.stdin.buffer.read()
    started = perf_counter_ns()
    proc = subprocess.run(command, input=raw, capture_output=True, timeout=int(timeout))
    wall_ns = perf_counter_ns() - started
    rss_kib = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
    sys.stdout.buffer.write(proc.stdout)
    sys.stderr.buffer.write(proc.stderr)
    sys.stderr.buffer.write(f"\nMOONJLS_BENCH_RESOURCE {wall_ns} {rss_kib}\n".encode())
    return proc.returncode


def invocation(binary, case, chunk):
    return [
        str(binary), "encode-planar", str(case["width"]), str(case["height"]),
        "16", "3", str(case["near"]), "-", "-", case["format"],
        str(chunk), "--ilv", str(case["ilv"]),
    ]


def fixtures(names, repo, np):
    if "lily" in names:
        path = repo / "web/samples/lily-16.ppm"
        source = path.read_bytes()
        header = re.match(rb"P6\s+(\d+)\s+(\d+)\s+65535(?:\r\n|\n|\s)", source)
        if not header:
            raise ValueError("Unexpected pinned Lily P6 header")
        width, height = map(int, header.groups())
        interleaved = np.frombuffer(source, dtype=">u2", offset=header.end())
        if interleaved.size != width * height * 3:
            raise ValueError("Lily P6 payload does not match dimensions")
        planar = interleaved.reshape(height, width, 3).transpose(2, 0, 1)
        for ilv in (1, 2):
            yield {
                "name": f"lily-ilv{ilv}", "ilv": ilv, "near": 0, "format": "raw-le",
                "width": width, "height": height, "source": str(path),
                "sourceSha256": digest(source),
            }, planar
    for name, width, height, modes in [
        ("tall", 512, 4096, [(1, 0, "raw-le"), (2, 0, "raw-le")]),
        ("wide", 4096, 192, [(1, 3, "raw-be"), (2, 3, "raw-be")]),
    ]:
        if name not in names:
            continue
        x = np.arange(width, dtype=np.uint32)[None, None, :]
        y = np.arange(height, dtype=np.uint32)[None, :, None]
        c = np.arange(3, dtype=np.uint32)[:, None, None]
        planar = ((x * 173 + y * 47 + c * 239 + ((x ^ y) & 31) * 3) & 65535).astype("uint16")
        for ilv, near, fmt in modes:
            yield {
                "name": f"{name}-ilv{ilv}", "ilv": ilv, "near": near, "format": fmt,
                "width": width, "height": height,
                "source": "deterministic 3-plane x/y/component ramp and edge pattern",
            }, planar


def check_reference(oracle, np, stream, planar, near):
    exact = oracle.decode_native(stream)
    if exact.shape != planar.shape:
        raise ValueError(f"Independent CharLS reconstruction shape {exact.shape}, expected {planar.shape}")
    difference = exact.astype(np.int32) - planar
    max_error = max(abs(int(difference.min())), abs(int(difference.max())))
    if max_error > near:
        raise ValueError(f"Independent CharLS reconstruction error {max_error}, expected <= {near}")
    return {"samples": int(exact.size), "maxError": max_error, "sha256U16LE": digest(exact.astype("<u2").tobytes())}


def run_case(binary, case, raw, chunk, timeout, rss_enabled):
    command = invocation(binary, case, chunk)
    if rss_enabled:
        command = [sys.executable, __file__, "--resource-child", str(timeout), *command]
    wire, stderr, total = measurements(command, raw, timeout + 15 if rss_enabled else timeout)
    fields = dict(re.findall(r"\b([a-z_]+)=(\d+)\b", stderr))
    required = ["input_bytes", "output_bytes", "core_payload_bytes",
                "host_conversion_buffer_bytes", "input_high_water", "output_high_water"]
    counts = {key: int(fields[key]) for key in required}
    for key in ("host_planar_buffer_bytes", "host_reorder_staging_bytes"):
        if key in fields:
            counts[key] = int(fields[key])
    if counts["input_bytes"] != len(raw) or counts["output_bytes"] != len(wire):
        raise ValueError(f"CLI telemetry byte counts differ from measured samples: {stderr}")
    rss = re.search(r"^MOONJLS_BENCH_RESOURCE (\d+) (\d+)$", stderr, re.MULTILINE)
    if rss_enabled and not rss:
        raise ValueError(f"Isolated child did not report elapsed time and peak RSS: {stderr}")
    return wire, {
        "exitCode": 0, "wallMs": int(rss[1]) / 1_000_000 if rss else total,
        "peakRssBytes": int(rss[2]) * 1024 if rss else None,
        "telemetry": counts, "wireSha256": digest(wire),
    }


def persisted(path, report):
    temp = path.with_suffix(path.suffix + ".tmp")
    with temp.open("x", encoding="utf-8") as file:
        json.dump(report, file, indent=2, ensure_ascii=False)
        file.write("\n")
    temp.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repository", type=Path, required=True)
    parser.add_argument("--deps", type=Path, help="Pinned NumPy/imagecodecs wheels")
    parser.add_argument("--baseline", type=Path, required=True)
    parser.add_argument("--candidate", type=Path, required=True)
    parser.add_argument("--baseline-source", required=True, help="SHA of source used to build baseline")
    parser.add_argument("--candidate-source", required=True, help="SHA of source used to build candidate")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--cases", choices=["lily", "tall", "wide"], nargs="+", default=["lily", "tall", "wide"])
    parser.add_argument("--chunk", type=int, default=8192)
    parser.add_argument("--warmup", type=int, default=2)
    parser.add_argument("--pairs", type=int, default=5)
    parser.add_argument("--timeout", type=int, default=120)
    parser.add_argument("--skip-rss", action="store_true", help="Use direct timing without Linux peak RSS")
    args = parser.parse_args()
    if not 0 <= args.warmup <= 10 or not 1 <= args.pairs <= 20 or not 1 <= args.chunk <= 1_048_576:
        parser.error("require warmup 0..10, pairs 1..20, and CLI chunk 1..1048576")
    if any(not re.fullmatch(r"[a-f0-9]{40}", source) for source in (args.baseline_source, args.candidate_source)):
        parser.error("source identifiers must be full commit SHA values")
    if args.deps:
        sys.path.insert(0, str(args.deps.resolve()))
    if not args.skip_rss and sys.platform != "linux":
        parser.error("peak RSS implementation uses Linux KiB; on other platforms add --skip-rss")
    sys.dont_write_bytecode = True
    repo = args.repository.resolve(strict=True)
    sys.path.insert(0, str(repo / "scripts"))
    import numpy as np
    import imagecodecs
    import oracle
    oracle.verify_version()
    output = args.output.resolve()
    binaries = {
        "baseline": args.baseline.resolve(strict=True),
        "candidate": args.candidate.resolve(strict=True),
    }
    fingerprints = {side: digest(path.read_bytes()) for side, path in binaries.items()}
    rss_enabled = not args.skip_rss
    report = {
        "status": "running", "platform": platform.platform(), "python": platform.python_version(),
        "oracle": {"wheel": imagecodecs.__version__, "charls": imagecodecs.jpegls_version()},
        "driverSha256": digest(Path(__file__).read_bytes()),
        "sources": {"baseline": args.baseline_source, "candidate": args.candidate_source},
        "binaries": {side: {"path": str(path), "sha256": fingerprints[side]} for side, path in binaries.items()},
        "protocol": {
            "timing": "Fresh process per trial, same stdin/stdout pipe, whole CLI wall time. "
                      "Preparation, checks, and independent reconstruction outside timing.",
            "rss": "Linux getrusage(RUSAGE_CHILDREN) from a fresh helper with one CLI child, KiB × 1024" if rss_enabled else None,
            "logicalPayload": "CLI counters describe allocated buffers, separate from process RSS",
            "chunkBytes": args.chunk, "warmupsPerSide": args.warmup, "pairs": args.pairs,
            "formalSampleCount": args.warmup >= 2 and args.pairs >= 5,
        }, "cases": [],
    }
    with output.open("x", encoding="utf-8") as file:
        json.dump(report, file, indent=2)
    try:
        for case, planar in fixtures(args.cases, repo, np):
            raw = planar.astype(">u2" if case["format"] == "raw-be" else "<u2").tobytes()
            record = {
                **case, "rawBytes": len(raw), "rawSha256": digest(raw),
                "commands": {side: invocation(path, case, args.chunk) for side, path in binaries.items()},
                "warmups": [], "pairs": [],
            }
            report["cases"].append(record)
            expected_wire = None
            for index in range(args.warmup + args.pairs):
                run_index = index if index < args.warmup else index - args.warmup
                order = ("baseline", "candidate") if run_index % 2 == 0 else ("candidate", "baseline")
                observations = {"index": run_index, "order": order}
                for side in order:
                    wire, result = run_case(binaries[side], case, raw, args.chunk, args.timeout, rss_enabled)
                    observations[side] = result
                    if expected_wire is None:
                        expected_wire = wire
                        record["independentReconstruction"] = check_reference(oracle, np, wire, planar, case["near"])
                    elif wire != expected_wire:
                        raise ValueError(f"{case['name']} {side} changed baseline codestream")
                record["warmups" if index < args.warmup else "pairs"].append(observations)
                persisted(output, report)
            record["summary"] = {}
            for side in binaries:
                side_runs = [pair[side] for pair in record["pairs"]]
                record["summary"][side] = {
                    "wallMs": summary([item["wallMs"] for item in side_runs]),
                    "rawMiBPerSecond": len(raw) * 1000 / 1048576 / median(item["wallMs"] for item in side_runs),
                    "hostConversionBufferBytes": summary([item["telemetry"]["host_conversion_buffer_bytes"] for item in side_runs]),
                    "peakRssBytes": summary([item["peakRssBytes"] for item in side_runs]) if rss_enabled else None,
                }
            record["medianPairedWallPercentReduction"] = median(
                100 * (1 - pair["candidate"]["wallMs"] / pair["baseline"]["wallMs"]) for pair in record["pairs"]
            )
            persisted(output, report)
        if any(digest(path.read_bytes()) != fingerprints[side] for side, path in binaries.items()):
            raise ValueError("binary changed during paired measurement")
        report["status"] = "passed"
    except BaseException as exc:
        report.update(status="failed", error=f"{type(exc).__name__}: {exc}")
        raise
    finally:
        persisted(output, report)
    print(json.dumps({"status": report["status"], "output": str(output), "cases": [x["name"] for x in report["cases"]]}))


if __name__ == "__main__":
    if sys.argv[1:2] == ["--resource-child"]:
        raise SystemExit(resource_child(sys.argv[2:]))
    main()
