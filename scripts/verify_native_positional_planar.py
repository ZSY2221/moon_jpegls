#!/usr/bin/env python3
"""Verify regular-file planar encoding against sequential input and an optional frozen CLI."""

import argparse
import hashlib
import json
import os
import random
import re
import select
import subprocess
import sys
import time
from pathlib import Path
from tempfile import TemporaryDirectory


COMPONENTS = 3
IDS = "11,4,19"


def command(binary, case, source, output="-", frame_order=False):
    width, height, bits, layout, chunk, ilv, near, flags = case
    scan_order = "19,11,4" if ilv == 1 and not frame_order else IDS
    return [str(binary), "encode-planar", str(width), str(height), str(bits),
            str(COMPONENTS), str(near), str(source), str(output), layout, str(chunk),
            "--ilv", str(ilv), "--comp-ids", IDS, "--scan-order", scan_order, *flags]


def run(argv, data=None):
    return subprocess.run(argv, input=data, capture_output=True, timeout=40, check=False)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def input_planes(width, height, bits, layout):
    storage = 1 if bits <= 8 else 2
    endianness = "little" if layout == "raw-le" else "big"
    mask = (1 << bits) - 1
    planes = [[(i * 211 + i // width * 29 + c * 53 + (i % 7) * 13) & mask
               for i in range(width * height)] for c in range(COMPONENTS)]
    wire = b"".join(value.to_bytes(storage, endianness) for plane in planes for value in plane)
    return planes, wire


def metrics(result):
    assert result.returncode == 0, result.stderr.decode(errors="replace")
    line, = [line for line in result.stderr.decode().splitlines() if line.startswith("encoded ")]
    return dict(re.findall(r"([a-z_]+)=([a-z_]+|\d+)", line))


def check_case(candidate, baseline, folder, case):
    width, height, bits, layout, chunk, ilv, near, flags = case
    planes, raw = input_planes(width, height, bits, layout)
    source = folder / "planar.raw"
    source.write_bytes(raw)
    regular = run(command(candidate, case, source))
    sequential = run(command(candidate, case, "-"), raw)
    report = metrics(regular)
    fallback = metrics(sequential)
    assert regular.stdout == sequential.stdout
    assert int(fallback["host_planar_buffer_bytes"]) == width * height * COMPONENTS * 4
    assert "input_mode" not in fallback
    if baseline:
        previous = run(command(baseline, case, source))
        metrics(previous)
        assert previous.stdout == regular.stdout

    rows = (2, 0, 1) if ilv == 1 else (0, 1, 2)
    decoded = run([str(candidate), "decode", "-", "-", "raw-le", str(chunk)], regular.stdout)
    assert decoded.returncode == 0, decoded.stderr.decode(errors="replace")
    step = 1 if bits <= 8 else 2
    values = [int.from_bytes(decoded.stdout[i:i + step], "little")
              for i in range(0, len(decoded.stdout), step)]
    expected = [value for y in range(height) for plane in rows
                for value in planes[plane][y * width:(y + 1) * width]]
    assert len(values) == len(expected)
    max_error = max(abs(actual - source) for actual, source in zip(values, expected))
    bound = 3 if "--pt" in flags else near
    assert max_error <= bound, (case, max_error, bound)

    storage = 1 if bits <= 8 else 2
    raw_bytes = int(report["host_raw_read_buffer_bytes"])
    staged_bytes = int(report["host_reorder_staging_bytes"])
    conversion_bytes = int(report["host_conversion_buffer_bytes"])
    assert report["input_mode"] == "positional_regular"
    assert int(report["host_planar_buffer_bytes"]) == 0
    row_bytes = width * storage
    if "host_raw_window_rows" in report:
        window_rows = max(1, min(chunk, 16384) // row_bytes)
        slots = 1 if window_rows == 1 else COMPONENTS
        assert int(report["host_raw_window_rows"]) == window_rows
        assert raw_bytes == row_bytes * window_rows * slots
        if window_rows > 1:
            assert int(report["input_read_calls"]) == COMPONENTS * ((height + window_rows - 1) // window_rows)
        if "host_output_buffer_bytes" in report:
            output_buffer = min(chunk, 65536) if window_rows > 1 and chunk >= 1024 else 0
            assert int(report["host_output_buffer_bytes"]) == output_buffer
    else:
        assert raw_bytes == row_bytes
    assert staged_bytes == width * (1 if ilv == 1 else COMPONENTS) * 4
    assert conversion_bytes == raw_bytes + staged_bytes
    assert 0 < int(report["input_high_water"]) <= chunk
    assert 0 < int(report["output_high_water"]) <= chunk
    assert int(report["input_bytes"]) == len(raw)
    assert int(report["output_bytes"]) == len(regular.stdout)
    return {"width": width, "height": height, "bits": bits, "format": layout, "chunk": chunk,
            "ilv": ilv, "near": near, "flags": flags, "inputBytes": len(raw), "maxError": max_error,
            "rawReadBufferBytes": raw_bytes, "sampleStagingBytes": staged_bytes, "conversionBytes": conversion_bytes,
            "outputBufferBytes": (int(report["host_output_buffer_bytes"])
                                  if "host_output_buffer_bytes" in report else None),
            "streamSha256": digest(regular.stdout), "baseline": "matched" if baseline else "not_run"}


def check_bad_sources(candidate, baseline, folder):
    case = (9, 5, 16, "raw-be", 7, 2, 0, [])
    _, raw = input_planes(*case[:3], case[3])
    cases = [(raw[:-2], "truncated raw planes"), (raw[:-1], "incomplete 16-bit sample"),
             (raw + b"!", "incomplete 16-bit sample"), (raw + b"!!", "extra samples after raw planes"),
             (raw + b"!!!", "extra samples after raw planes")]
    source = folder / "bad.raw"
    out = folder / "bad.jls"
    outcomes = []
    for data, error in cases:
        source.write_bytes(data)
        failed = run(command(candidate, case, source, out))
        assert failed.returncode != 0 and not failed.stdout and not out.exists()
        assert error in failed.stderr.decode() and b"encoded " not in failed.stderr
        if baseline:
            prior = run(command(baseline, case, source, out))
            assert prior.returncode == failed.returncode and prior.stderr == failed.stderr
            assert not out.exists()
        outcomes.append({"bytes": len(data), "error": error})

    source.write_bytes(raw)
    sentinel = b"previous output"
    out.write_bytes(sentinel)
    failed = run(command(candidate, case, source, out))
    assert failed.returncode != 0 and not failed.stdout and b"encoded " not in failed.stderr
    assert out.read_bytes() == sentinel
    alias = run(command(candidate, case, source, source))
    assert alias.returncode != 0 and source.read_bytes() == raw
    return {"sizeRejections": outcomes, "existingOutputPreserved": True, "inputOutputAliasPreserved": True}


def check_pipe_behavior(candidate, folder):
    if os.name != "posix":
        return {"status": "not_run", "reason": "POSIX pipe and FIFO tests"}
    import array
    import fcntl
    import termios

    case = (9, 5, 8, "raw-le", 7, 1, 0, [])
    _, raw = input_planes(*case[:3], case[3])
    expected = run(command(candidate, case, "-"), raw)
    metrics(expected)
    fifo = folder / "named-input"
    os.mkfifo(fifo)
    # Keep the writer connected until the child has opened the FIFO and read the fixture.
    with os.fdopen(os.open(fifo, os.O_RDONLY | os.O_NONBLOCK), "rb") as anchor:
        writer = os.fdopen(os.open(fifo, os.O_WRONLY | os.O_NONBLOCK), "wb")
        process = subprocess.Popen(command(candidate, case, fifo), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            with writer:
                writer.write(raw)
                writer.flush()
                queued = array.array("i", [0])
                deadline = time.monotonic() + 10
                while True:
                    fcntl.ioctl(anchor.fileno(), termios.FIONREAD, queued, True)
                    if queued[0] == 0:
                        break
                    assert process.poll() is None and time.monotonic() < deadline, "Child did not read FIFO"
                    time.sleep(0.01)
            stdout, stderr = process.communicate(timeout=10)
            fifo_result = subprocess.CompletedProcess(process.args, process.returncode, stdout, stderr)
            assert fifo_result.stdout == expected.stdout
            assert "input_mode" not in metrics(fifo_result)
        finally:
            if process.poll() is None:
                process.kill()
                process.communicate()

    case = (384, 384, 8, "raw-le", 4096, 1, 0, [])
    raw = random.Random(217).randbytes(case[0] * case[1] * COMPONENTS)
    results = []
    for name in ["truncate", "append", "same_size_rewrite", "sink_closed"]:
        source = folder / (name + ".raw")
        source.write_bytes(raw)
        process = subprocess.Popen(command(candidate, case, source), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            assert select.select([process.stdout], [], [], 15)[0], "Timed out waiting for first output"
            prefix = os.read(process.stdout.fileno(), 128)
            assert prefix.startswith(b"\xff\xd8")
            if name == "truncate":
                os.truncate(source, len(raw) // 2)
            elif name == "append":
                with source.open("ab") as file:
                    file.write(b"!")
            elif name == "same_size_rewrite":
                with source.open("r+b") as file:
                    file.seek(len(raw) - 1)
                    file.write(bytes((raw[-1] ^ 255,)))
            else:
                process.stdout.close()
            stdout, stderr = process.communicate(timeout=20)
            assert process.returncode != 0 and b"encoded " not in stderr
            if name == "truncate":
                assert b"truncated raw planes" in stderr and not stdout.endswith(b"\xff\xd9")
            if name in ["append", "same_size_rewrite"]:
                assert b"raw planes changed while encoding" in stderr and not stdout.endswith(b"\xff\xd9")
            results.append({"case": name, "exit": process.returncode, "prefixReadBytes": len(prefix),
                            "successTerminal": False})
        finally:
            if process.poll() is None:
                process.kill()
                process.communicate()
    return {"status": "passed", "namedInputFifoMatchedStdin": True, "interrupted": results}


def check_charls(candidate, folder, dependencies):
    if dependencies is not None:
        sys.path.insert(0, str(dependencies.resolve(strict=True)))
    import imagecodecs
    import numpy
    import oracle

    oracle.verify_version()
    source = folder / "charls-planar.raw"
    outcomes = []
    for ilv in (1, 2):
        for bits, layout in [(8, "raw-le"), (16, "raw-be")]:
            width, height = 19, 7
            case = (width, height, bits, layout, 7, ilv, 0, [])
            planes, raw = input_planes(width, height, bits, layout)
            source.write_bytes(raw)
            encoded = run(command(candidate, case, source, frame_order=True))
            assert metrics(encoded)["input_mode"] == "positional_regular"
            decoded = oracle.decode_native(encoded.stdout)
            expected = numpy.asarray(planes).reshape(COMPONENTS, height, width)
            assert numpy.array_equal(decoded, expected), (ilv, bits, decoded.shape)
            outcomes.append({"ilv": ilv, "bits": bits, "samples": int(expected.size),
                             "streamSha256": digest(encoded.stdout)})
    return {"status": "passed", "reference": imagecodecs.jpegls_version(),
            "method": "Direct same-wire lossless decode in frame component order", "cases": outcomes}


def check_buffered_output(candidate, folder):
    if not sys.platform.startswith("linux"):
        return {"status": "not_run", "reason": "Linux pipe and file-size limits"}
    apply_limit = """
import os, resource, signal, sys
limit = int(sys.argv[1])
signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
resource.setrlimit(resource.RLIMIT_FSIZE, (limit, limit))
os.execv(sys.argv[2], sys.argv[2:])
"""
    results = []
    for layout in (1, 2):
        pipe = (128, 129, 8, "raw-le", 65536, layout, 0, [])
        pipe_source = folder / "batched-pipe.raw"
        pipe_source.write_bytes(random.Random(941).randbytes(pipe[0] * pipe[1] * COMPONENTS))
        named_output = folder / f"batched-{layout}.jls"
        named = run(command(candidate, pipe, pipe_source, named_output))
        assert metrics(named)["host_output_buffer_bytes"] == "65536"
        expected = named_output.read_bytes()
        assert len(expected) > 4096
        piped = subprocess.run(command(candidate, pipe, pipe_source), capture_output=True,
                               pipesize=4096, timeout=20, check=False)
        assert metrics(piped)["output_bytes"] == str(len(expected))
        assert piped.stdout == expected

        flush = (31, 9, 8, "raw-le", 4096, layout, 0, [])
        flush_source = folder / "batched-final-flush.raw"
        flush_source.write_bytes(input_planes(flush[0], flush[1], flush[2], flush[3])[1])
        complete = run(command(candidate, flush, flush_source))
        assert metrics(complete)["host_output_buffer_bytes"] == "4096" and len(complete.stdout) < 4096
        assert complete.stdout.endswith(b"\xff\xd9")
        limit = len(complete.stdout) - 1

        limited_path = folder / f"limited-{layout}.jls"
        limited = subprocess.run([sys.executable, "-c", apply_limit, str(limit),
                                  *command(candidate, flush, flush_source, limited_path)],
                                 capture_output=True, timeout=20)
        assert limited.returncode != 0 and b"encoded " not in limited.stderr
        assert b"WriterError.TransportError" in limited.stderr, limited.stderr
        assert limited_path.read_bytes() == complete.stdout[:limit]
        results.append({"ilv": layout, "pipeCapacityBytes": 4096, "pipeWireSha256": digest(expected),
                        "pipeWireBytes": len(expected), "limitedOutputBytes": limit,
                        "finalFlushExit": limited.returncode, "successTerminal": False})
    return {"status": "passed", "cases": results}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--deps", type=Path, help="Pinned NumPy and imagecodecs installation")
    parser.add_argument("--with-oracle", action="store_true", help="Use oracle wheels installed in this interpreter")
    args = parser.parse_args()
    candidate = args.candidate.resolve(strict=True)
    baseline = args.baseline.resolve(strict=True) if args.baseline else None
    shapes = [(9, 5, 8, "raw-le", 1, 0, []), (11, 7, 16, "raw-le", 7, 0, []),
              (13, 5, 16, "raw-be", 4096, 3, ["--restart", "2"]),
              (11, 7, 12, "raw-be", 7, 1, ["--pt", "1", "--restart", "2", "--dnl"]),
              (8209, 2, 16, "raw-le", 65536, 0, []),
              (257, 87, 16, "raw-be", 4096, 0, []), (257, 174, 16, "raw-be", 4096, 0, [])]
    cases = [(width, height, bits, layout, chunk, ilv, near, flags)
             for ilv in (1, 2) for width, height, bits, layout, chunk, near, flags in shapes]
    with TemporaryDirectory(prefix="moonjls-positional-") as directory:
        folder = Path(directory)
        outcomes = [check_case(candidate, baseline, folder, case) for case in cases]
        failure = check_bad_sources(candidate, baseline, folder)
        pipes = check_pipe_behavior(candidate, folder)
        reference = (check_charls(candidate, folder, args.deps) if args.deps or args.with_oracle
                     else {"status": "not_run", "reason": "Pinned Python oracle not requested"})
        batching = (check_buffered_output(candidate, folder)
                    if any(item["outputBufferBytes"] is not None for item in outcomes)
                    else {"status": "not_run", "reason": "Candidate has no positioned output buffer"})
    print(json.dumps({"status": "passed", "candidateSha256": digest(candidate.read_bytes()),
                      "baselineSha256": digest(baseline.read_bytes()) if baseline else None,
                      "regularVsSequential": outcomes, "preflight": failure, "pipeBehavior": pipes,
                      "independentReference": reference, "outputBatching": batching}, indent=2))


if __name__ == "__main__":
    main()
