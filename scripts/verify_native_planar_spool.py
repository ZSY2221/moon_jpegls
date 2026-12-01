#!/usr/bin/env python3
"""Exercise the bounded Native planar spool with real processes and pipes."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import platform
import random
import re
import select
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Event, Thread
import time

from verify_native_positional_planar import COMPONENTS, command, input_planes, metrics, run


def spool_command(binary, case, source, staging, total, output="-", *, timeout=3000, frame_order=False):
    return [*command(binary, case, source, output, frame_order=frame_order),
            "--input-policy", "spool", "--staging-directory", str(staging),
            "--max-input-bytes", str(total), "--max-staging-bytes", str(total),
            "--input-timeout-ms", str(timeout)]


def spool_metrics(result, size, chunk):
    fields = metrics(result)
    assert fields["input_mode"] == "spooled_planar"
    assert int(fields["input_bytes"]) == int(fields["spool_disk_bytes"]) == size
    assert int(fields["host_planar_buffer_bytes"]) == 0
    assert int(fields["spool_payload_peak_bytes"]) == chunk + int(fields["spool_high_water"])
    assert 0 < int(fields["spool_high_water"]) <= chunk
    assert int(fields["spool_read_calls"]) >= (size + chunk - 1) // chunk + 1
    return {key: int(fields[key]) for key in (
        "spool_disk_bytes", "spool_payload_peak_bytes", "spool_high_water", "spool_read_calls",
        "spool_ms", "encode_ms", "host_conversion_buffer_bytes", "host_output_buffer_bytes",
        "core_payload_bytes", "input_read_calls", "output_bytes",
    )}


def terminated(result, diagnostic, *, prefix=False):
    assert result.returncode != 0 and b"encoded " not in result.stderr, result
    assert diagnostic in result.stderr, result.stderr
    if not prefix:
        assert not result.stdout, "spool must validate before the first codestream byte"


def fifo_roundtrip(binary, case, fifo, staging, raw, expected):
    # Opening a read/write anchor allows controlling the exact moment of EOF on Linux.
    feeder = os.open(fifo, os.O_RDWR)
    with subprocess.Popen(spool_command(binary, case, fifo, staging, len(raw)),
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, pipesize=4096) as child:
        sent, release = Event(), Event()
        problems = []

        def produce():
            try:
                with os.fdopen(feeder, "wb", buffering=0) as out:
                    for offset in range(0, len(raw), 511):
                        part = raw[offset:offset + 511]
                        assert out.write(part) == len(part)
                        time.sleep(0.0005)
                    sent.set()
                    assert release.wait(6), "test driver failed to close FIFO"
            except BaseException as error:
                problems.append(error)
                sent.set()

        worker = Thread(target=produce, daemon=True)
        worker.start()
        try:
            assert sent.wait(6) and not problems, problems
            assert not select.select([child.stdout], [], [], 0.15)[0], "coded output while FIFO was still open"
            assert child.poll() is None
            private_dir, = staging.iterdir()
            assert stat.S_IMODE(private_dir.stat().st_mode) == 0o700
            assert stat.S_IMODE((private_dir / "input.raw").stat().st_mode) == 0o600
            release.set()
            wire = sha256()
            received = 0
            deadline = time.monotonic() + 10
            while True:
                assert select.select([child.stdout], [], [], max(0, deadline - time.monotonic()))[0]
                piece = os.read(child.stdout.fileno(), 1024)
                if not piece:
                    break
                received += len(piece)
                wire.update(piece)
                time.sleep(0.0005)
            _, stderr = child.communicate(timeout=5)
            status = subprocess.CompletedProcess(child.args, child.returncode, b"", stderr)
            assert wire.hexdigest() == sha256(expected).hexdigest() and received == len(expected)
            assert not list(staging.iterdir())
            return {"sha256": wire.hexdigest(), "wireBytes": received, "noOutputBeforeEof": True,
                    "producerChunkBytes": 511, "consumerChunkBytes": 1024, "pipeCapacityBytes": 4096,
                    "metrics": spool_metrics(status, len(raw), case[4])}
        finally:
            release.set()
            if child.poll() is None:
                child.kill()  # Only the child under this fixture, if a test has already failed.
                child.communicate()
            worker.join(timeout=6)
            assert not worker.is_alive() and not problems, problems


def check_small(binary, folder, staging, deps, with_oracle):
    if with_oracle:
        if deps is not None:
            sys.path.insert(0, str(deps))
        import oracle
        import numpy
        oracle.verify_version()

    cases = [(13, 9, 8, "raw-le", 7, 1, 0, []),
             (19, 7, 16, "raw-be", 4096, 2, 0, []),
             (13, 13, 16, "raw-le", 4096, 1, 3, ["--restart", "2"]),
             (9, 7, 12, "raw-be", 7, 2, 1, ["--pt", "1", "--restart", "2", "--dnl"])]
    records = []
    for case in cases:
        width, height, bits, form, chunk, ilv, near, flags = case
        planes, raw = input_planes(width, height, bits, form)
        source = folder / "input.raw"
        source.write_bytes(raw)
        use_oracle = with_oracle and near == 0
        regular = run(command(binary, case, source, frame_order=use_oracle))
        metrics(regular)
        stdin = run(spool_command(binary, case, "-", staging, len(raw), frame_order=use_oracle), raw)
        assert stdin.stdout == regular.stdout and not list(staging.iterdir())
        fifo = folder / f"in-{len(records)}.fifo"
        os.mkfifo(fifo)
        writer = os.open(fifo, os.O_RDWR)
        with os.fdopen(writer, "wb", buffering=0) as producer:
            with subprocess.Popen(spool_command(binary, case, fifo, staging, len(raw), frame_order=use_oracle),
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE) as child:
                producer.write(raw)
                # Keep the small fixture open until the CLI has drained it, then signal EOF.
                import array
                import fcntl
                import termios
                queued = array.array("i", [len(raw)])
                deadline = time.monotonic() + 5
                while queued[0]:
                    assert child.poll() is None and time.monotonic() < deadline
                    fcntl.ioctl(producer.fileno(), termios.FIONREAD, queued, True)
                    if queued[0]:
                        time.sleep(0.005)
                producer.close()
                coded, errors = child.communicate(timeout=8)
                fifo_result = subprocess.CompletedProcess(child.args, child.returncode, coded, errors)
        assert fifo_result.stdout == regular.stdout and not list(staging.iterdir())
        if use_oracle:
            decoded = oracle.decode_native(stdin.stdout)
            assert numpy.array_equal(decoded, numpy.asarray(planes).reshape(COMPONENTS, height, width))
        records.append({"case": case, "wireSha256": sha256(regular.stdout).hexdigest(),
                        "stdin": spool_metrics(stdin, len(raw), chunk),
                        "fifo": spool_metrics(fifo_result, len(raw), chunk),
                        "charls": "passed" if use_oracle else "not_run"})
    return records


def check_failures(binary, folder, staging):
    case = (31, 19, 16, "raw-le", 4096, 2, 0, [])
    _, raw = input_planes(*case[:3], case[3])
    args = spool_command(binary, case, "-", staging, len(raw))
    results = []
    for data, diagnostic in ((raw[:-2], b"truncated raw planes"), (raw[:-1], b"incomplete 16-bit sample"),
                             (raw + b"x", b"extra bytes after raw planes")):
        terminated(run(args, data), diagnostic)
        assert not list(staging.iterdir())
        results.append(diagnostic.decode())

    for flag, diagnostic in (("--max-input-bytes", b"input byte budget"), ("--max-staging-bytes", b"staging byte budget")):
        small_budget = args.copy()
        small_budget[small_budget.index(flag) + 1] = str(len(raw) - 1)
        terminated(run(small_budget), diagnostic)
        assert not list(staging.iterdir())
        results.append(flag + " one short")

    output = folder / "occupied.jls"
    output.write_bytes(b"existing output")
    occupied = run(spool_command(binary, case, "-", staging, len(raw), output), raw)
    assert occupied.returncode != 0 and output.read_bytes() == b"existing output" and not list(staging.iterdir())
    for unavailable in (folder / "missing-parent", Path("/proc")):
        blocked = run(spool_command(binary, case, "-", unavailable, len(raw)), raw)
        assert blocked.returncode != 0 and not blocked.stdout and b"encoded " not in blocked.stderr

    cap = """
import os, resource, signal, sys
signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
resource.setrlimit(resource.RLIMIT_FSIZE, (17, 17))
os.execv(sys.argv[1], sys.argv[1:])
"""
    terminated(run([sys.executable, "-c", cap, *args], raw), b"TransportError")
    assert not list(staging.iterdir())

    fifo = folder / "timeout.fifo"
    os.mkfifo(fifo)
    timed = spool_command(binary, case, fifo, staging, len(raw), timeout=200)
    terminated(run(timed), b"timed out waiting for a FIFO producer")
    assert not list(staging.iterdir())
    with os.fdopen(os.open(fifo, os.O_RDWR), "wb", buffering=0) as feeder:
        feeder.write(raw[:3])
        terminated(run(timed), b"timed out waiting for bytes or EOF")
    assert not list(staging.iterdir())

    with subprocess.Popen(spool_command(binary, case, "-", staging, len(raw), timeout=3000),
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as child:
        child.stdin.write(raw[:3])
        child.stdin.flush()
        deadline = time.monotonic() + 3
        while not any(staging.glob("*/input.raw")):
            assert child.poll() is None and time.monotonic() < deadline
            time.sleep(0.005)
        child.terminate()
        child.wait(timeout=4)
        assert child.returncode != 0 and not child.stdout.read() and not list(staging.iterdir())

    large_case = (384, 384, 8, "raw-le", 4096, 1, 0, [])
    raw = random.Random(93).randbytes(384 * 384 * COMPONENTS)
    with subprocess.Popen(spool_command(binary, large_case, "-", staging, len(raw)),
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as child:
        child.stdin.write(raw)
        child.stdin.close()
        child.stdin = None
        assert select.select([child.stdout], [], [], 5)[0]
        assert os.read(child.stdout.fileno(), 128).startswith(b"\xff\xd8")
        child.stdout.close()
        _, errors = child.communicate(timeout=6)
        assert child.returncode != 0 and b"encoded " not in errors and not list(staging.iterdir())
    return {"invalidInput": results, "outputPreserved": True, "unavailableDirectory": True,
            "diskWriteFailureCleaned": True, "fifoConnectAndReadTimeouts": True,
            "sigtermCleaned": True, "downstreamFailureCleaned": True}


def file_digest(path):
    with path.open("rb") as file:
        return sha256_stream(file)


def sha256_stream(file):
    digest = sha256()
    for part in iter(lambda: file.read(65536), b""):
        digest.update(part)
    return digest.hexdigest()


def measure(binary, launcher, folder, staging):
    outcomes = []
    width, chunk = 1024, 65536
    for height in (1024, 4096, 12288):
        case = (width, height, 16, "raw-le", chunk, 2, 0, [])
        size = width * height * COMPONENTS * 2
        source = folder / "measure.raw"
        output = folder / "measure.jls"
        rng = random.Random(20261201 + height)
        with source.open("wb") as raw:
            for offset in range(0, size, chunk):
                raw.write(rng.randbytes(min(chunk, size - offset)))
        with output.open("wb") as sink:
            reference = subprocess.run(command(binary, case, source), stdout=sink, stderr=subprocess.PIPE,
                                       timeout=60, check=True)
        metrics(reference)
        reference_sha = file_digest(output)
        argv = [str(launcher), *spool_command(binary, case, "-", staging, size, timeout=10000)]
        with source.open("rb") as raw, output.open("wb") as sink:
            with subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=sink, stderr=subprocess.PIPE) as child:
                for part in iter(lambda: raw.read(chunk), b""):
                    child.stdin.write(part)
                child.stdin.close()
                child.stdin = None
                _, errors = child.communicate(timeout=60)
                result = subprocess.CompletedProcess(argv, child.returncode, b"", errors)
        assert file_digest(output) == reference_sha and not list(staging.iterdir())
        wall, rss = map(int, re.search(rb"^MOONJLS_BENCH_RESOURCE (\d+) (\d+)$", errors, re.M).groups())
        info = spool_metrics(result, size, chunk)
        assert info["spool_payload_peak_bytes"] <= 2 * chunk
        outcomes.append({"height": height, "sourceBytes": size, "sourceSha256": file_digest(source),
                         "wireSha256": reference_sha, "wallNs": wall, "rssKiB": rss, "metrics": info})
    for field in ("host_conversion_buffer_bytes", "host_output_buffer_bytes", "core_payload_bytes"):
        assert len({sample["metrics"][field] for sample in outcomes}) == 1
    return {"width": width, "components": COMPONENTS, "chunk": chunk, "launcherSha256": file_digest(launcher),
            "method": "Corrected child wait4 launcher, regular file output via redirected stdout, producer uses a pipe and 64 KiB blocks.",
            "cases": outcomes}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--deps", type=Path)
    parser.add_argument("--with-oracle", action="store_true")
    parser.add_argument("--launcher", type=Path, help="Run the separate 6/24/72 MiB RSS cases")
    parser.add_argument("--measure-only", action="store_true")
    args = parser.parse_args()
    if args.measure_only and args.launcher is None:
        parser.error("--measure-only requires --launcher")
    binary = args.binary.resolve(strict=True)
    with TemporaryDirectory(prefix="moonjls-spool-verify-") as temporary:
        folder = Path(temporary)
        staging = folder / "staging"
        staging.mkdir()
        if args.measure_only:
            print(json.dumps({"status": "passed", "binarySha256": file_digest(binary),
                              "platform": platform.platform(),
                              "resources": measure(binary, args.launcher.resolve(strict=True), folder, staging)}, indent=2))
            return
        small = check_small(binary, folder, staging, args.deps, args.with_oracle or args.deps is not None)
        failed = check_failures(binary, folder, staging)
        case = (128, 96, 8, "raw-le", 4096, 2, 0, [])
        raw = random.Random(941).randbytes(128 * 96 * COMPONENTS)
        regular = folder / "slow.raw"
        regular.write_bytes(raw)
        fifo = folder / "slow.fifo"
        os.mkfifo(fifo)
        expected = run(command(binary, case, regular))
        metrics(expected)
        slow = fifo_roundtrip(binary, case, fifo, staging, raw, expected.stdout)
        resources = measure(binary, args.launcher.resolve(strict=True), folder, staging) if args.launcher else None
    print(json.dumps({"status": "passed", "binarySha256": file_digest(binary), "platform": platform.platform(),
                      "small": small, "failures": failed, "slowFifo": slow, "resources": resources}, indent=2))


if __name__ == "__main__":
    main()
