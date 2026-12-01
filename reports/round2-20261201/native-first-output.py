"""Measure Native CLI first observed stdout and drain with identical bounded pipes."""

import argparse
import errno
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import platform
import selectors
from statistics import median
import subprocess
from time import monotonic_ns


def digest(data):
    return sha256(data).hexdigest()


def trial(command, source, expected, pipe_bytes, first_unit, timeout):
    output = sha256()
    stderr = bytearray()
    output_bytes = 0
    sent = 0
    events = {}

    started = monotonic_ns()

    def mark(name):
        events.setdefault(name, (monotonic_ns() - started) / 1_000_000)

    with subprocess.Popen(
        command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        bufsize=0, pipesize=pipe_bytes,
    ) as process, selectors.DefaultSelector() as selector:
        mark("popenReturnedMs")
        channels = {"stdin": process.stdin, "stdout": process.stdout, "stderr": process.stderr}
        capacities = {channel: fcntl.fcntl(stream.fileno(), fcntl.F_GETPIPE_SZ) for channel, stream in channels.items()}
        for channel, stream in channels.items():
            os.set_blocking(stream.fileno(), False)
            selector.register(stream, selectors.EVENT_WRITE if channel == "stdin" else selectors.EVENT_READ, channel)
        cutoff = started + int(timeout * 1_000_000_000)
        try:
            while selector.get_map():
                remaining = (cutoff - monotonic_ns()) / 1_000_000_000
                if remaining <= 0:
                    raise TimeoutError(f"CLI pipe deadline exceeded: {command}")
                ready = selector.select(remaining)
                ready.sort(key=lambda pair: pair[0].data == "stdin")
                for key, _ in ready:
                    if key.data == "stdin":
                        try:
                            sent += os.write(key.fd, source[sent:sent + pipe_bytes])
                        except BlockingIOError:
                            continue
                        except OSError as error:
                            if error.errno != errno.EPIPE:
                                raise
                            mark("stdinBrokenPipeMs")
                        if sent == len(source) or "stdinBrokenPipeMs" in events:
                            selector.unregister(key.fileobj)
                            process.stdin.close()
                            mark("stdinClosedMs")
                        continue
                    try:
                        data = os.read(key.fd, pipe_bytes)
                    except BlockingIOError:
                        continue
                    if not data:
                        selector.unregister(key.fileobj)
                        mark("stdoutEofMs" if key.data == "stdout" else "stderrEofMs")
                    elif key.data == "stderr":
                        if len(stderr) + len(data) > 65536:
                            raise ValueError("CLI diagnostics exceeded stderr capture limit")
                        stderr.extend(data)
                    else:
                        if not output_bytes:
                            mark("firstObservedStdoutByteMs")
                        output_bytes += len(data)
                        if output_bytes >= first_unit:
                            mark("firstObservedUnitMs")
                        output.update(data)
            process.wait(timeout=max(0.01, (cutoff - monotonic_ns()) / 1_000_000_000))
            mark("exitObservedMs")
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
    if process.returncode or output.hexdigest() != expected or sent != len(source) or not output_bytes:
        raise ValueError(f"exit={process.returncode} fed={sent}/{len(source)} output={output.hexdigest()} stderr={stderr!r}")
    if "firstObservedUnitMs" not in events:
        raise ValueError(f"stdout only contained {output_bytes} bytes; requested first unit has {first_unit}")
    return {
        "events": events, "firstByteSinceInputClosedMs": events["firstObservedStdoutByteMs"] - events["stdinClosedMs"],
        "inputBytes": sent, "outputBytes": output_bytes, "outputSha256": output.hexdigest(),
        "exitCode": process.returncode, "capacities": capacities,
        "stderr": stderr.decode(errors="replace").strip(),
    }


def summarize(values):
    center = median(values)
    return {"median": center, "min": min(values), "max": max(values),
            "mad": median(abs(item - center) for item in values)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", type=Path, required=True)
    parser.add_argument("--candidate", type=Path, required=True)
    parser.add_argument("--baseline-source", required=True)
    parser.add_argument("--candidate-source", required=True)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--expected-sha256", required=True, help="Pinned stdout SHA verified outside timing")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--pipe-bytes", type=int, default=4096)
    parser.add_argument("--first-unit-bytes", type=int, default=1)
    parser.add_argument("--warmup", type=int, default=2)
    parser.add_argument("--pairs", type=int, default=5)
    parser.add_argument("--timeout", type=float, default=30)
    parser.add_argument("cli", nargs=argparse.REMAINDER, help="Same arguments after -- for each binary")
    args = parser.parse_args()
    cli = args.cli[1:] if args.cli[:1] == ["--"] else args.cli
    if not cli or not 1 <= args.first_unit_bytes or not 4096 <= args.pipe_bytes <= 8192:
        parser.error("provide CLI arguments and use a 4096..8192 B pipe")
    if not 0 <= args.warmup <= 10 or not 1 <= args.pairs <= 20:
        parser.error("require warmup 0..10 and pairs 1..20")
    if args.timeout <= 0:
        parser.error("timeout must be positive")
    paths = {"baseline": args.baseline.resolve(strict=True), "candidate": args.candidate.resolve(strict=True)}
    source = memoryview(args.input.read_bytes())
    binaries = {
        side: {"path": str(path), "sha256": digest(path.read_bytes()),
               "sourceSha": getattr(args, f"{side}_source"), "command": [str(path), *cli]}
        for side, path in paths.items()
    }
    report = {
        "status": "running", "driverSha256": digest(Path(__file__).read_bytes()),
        "platform": platform.platform(), "python": platform.python_version(), "binaries": binaries,
        "inputSha256": digest(source), "inputPath": str(args.input.resolve()),
        "expectedOutputSha256": args.expected_sha256, "pipeRequestBytes": args.pipe_bytes,
        "firstUnitBytes": args.first_unit_bytes, "warmupsPerSide": args.warmup, "pairs": args.pairs,
        "protocol": "Fresh process. Prefetched immutable input, bounded stdin/stdout/stderr pipes, nonblocking ordered "
                    "source and incremental hashing sink. Wall starts before spawn. First-output timestamp is host "
                    "observation. Capturing first output changes the driver; these timings form a separate receipt.",
        "warmups": [], "samples": [],
    }
    with args.output.open("x", encoding="utf-8") as file:
        json.dump(report, file, indent=2)

    def save():
        temp = args.output.with_suffix(args.output.suffix + ".tmp")
        with temp.open("x", encoding="utf-8") as file:
            json.dump(report, file, ensure_ascii=False, indent=2)
            file.write("\n")
        temp.replace(args.output)

    try:
        for index in range(args.warmup + args.pairs):
            warm = index < args.warmup
            slot = index if warm else index - args.warmup
            order = list(paths) if slot % 2 == 0 else list(reversed(paths))
            pair = {"index": slot, "order": order}
            report["warmups" if warm else "samples"].append(pair)
            for side in order:
                pair[side] = trial(binaries[side]["command"], source, args.expected_sha256,
                                   args.pipe_bytes, args.first_unit_bytes, args.timeout)
                save()
            if pair["baseline"]["capacities"] != pair["candidate"]["capacities"]:
                raise ValueError("A and B have different measured pipe capacities")
        report["summary"] = {}
        for side, path in paths.items():
            if digest(path.read_bytes()) != binaries[side]["sha256"]:
                raise ValueError(f"{side} binary changed during measurement")
            trials = [pair[side] for pair in report["samples"]]
            report["summary"][side] = {
                event: summarize([item["events"][event] for item in trials])
                for event in ("firstObservedStdoutByteMs", "firstObservedUnitMs", "stdinClosedMs", "exitObservedMs")
            }
            report["summary"][side]["firstByteSinceInputClosedMs"] = summarize(
                [item["firstByteSinceInputClosedMs"] for item in trials])
        report["status"] = "passed"
    except BaseException as error:
        report.update(status="failed", error=f"{type(error).__name__}: {error}")
        raise
    finally:
        save()
    print(json.dumps({"status": report["status"], "output": str(args.output)}))


if __name__ == "__main__":
    main()
