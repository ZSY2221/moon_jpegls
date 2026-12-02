#!/usr/bin/env python3
"""Measure Linux raster exchange and verify the same codestream with CharLS."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import platform
import re
import subprocess
import sys
import tempfile
from time import monotonic, sleep

WIDTH = 4096
HEIGHTS = (256, 1024, 8192)
CHUNK = 65536


def digest(path):
    checksum = sha256()
    with path.open("rb") as file:
        while data := file.read(CHUNK):
            checksum.update(data)
    return checksum.hexdigest()


def proc_hwm(pid):
    try:
        lines = Path(f"/proc/{pid}/status").read_text().splitlines()
    except (FileNotFoundError, ProcessLookupError):
        return 0
    return next((int(line.split()[1]) for line in lines if line.startswith("VmHWM:")), 0)


def run(command, *, measured_child=None, expected_exit=0):
    # Files keep our driver out of the measured process and avoid pipe deadlock.
    with tempfile.TemporaryFile() as stdout, tempfile.TemporaryFile() as stderr:
        started = monotonic()
        with subprocess.Popen(command, stdout=stdout, stderr=stderr) as process:
            host = child = 0
            while process.poll() is None:
                if monotonic() - started > 300:
                    process.kill()
                    raise TimeoutError(command)
                if measured_child is not None:
                    host = max(host, proc_hwm(process.pid))
                    children = Path(f"/proc/{process.pid}/task/{process.pid}/children")
                    try:
                        for pid in children.read_text().split():
                            try:
                                executed = os.readlink(f"/proc/{pid}/exe")
                            except (FileNotFoundError, ProcessLookupError):
                                continue
                            if executed == str(measured_child):
                                child = max(child, proc_hwm(pid))
                    except (FileNotFoundError, ProcessLookupError):
                        pass
                sleep(0.01)
            returncode = process.returncode
        wall = round((monotonic() - started) * 1000, 3)
        stdout.seek(0)
        stderr.seek(0)
        output = stdout.read(65537).decode()
        errors = stderr.read(65537).decode()
    if returncode != expected_exit:
        raise RuntimeError(f"unexpected exit {returncode}, expected {expected_exit}: {errors}")
    result = {"exitCode": returncode, "wallMs": wall}
    if errors:
        result["stderr"] = errors
    if output:
        result["result"] = json.loads(output)
    if measured_child is not None:
        assert host > 0 and child > 0
        result["hostObservedVmHwmKiB"] = host
        result["nativeChildObservedVmHwmKiB"] = child
    return result


def generate(path, height, np):
    x = np.arange(WIDTH, dtype=np.uint32)
    with path.open("xb") as output:
        for y in range(height):
            values = (x * 173 + y * 47 + ((x ^ y) & 255) * 17 + ((x + y) & 2) * 127) & 65535
            output.write(values.astype("<u2").tobytes())


def assert_rolled_back(directory, output, report):
    assert not output.exists() and not report.exists()
    assert not list(directory.glob(".moonjls-exchange-*"))


def own_fixture(root, consumer, script, np, oracle, height):
    directory = root / f"4096x{height}"
    directory.mkdir()
    raw, jls, sidecar = (directory / name for name in ("original.u16le", "image.jls", "image.raster.json"))
    restored, report = (directory / name for name in ("restored.u16le", "restore.json"))
    generate(raw, height, np)
    mixed = ["--consumer", str(consumer), "--jls", str(jls), "--sidecar", str(sidecar),
             "--max-pixels", str(WIDTH * height), "--max-file-bytes", str(128 * 1024**2),
             "--max-staging-bytes", str(160 * 1024**2), "--chunk-bytes", str(CHUNK)]
    encode = [sys.executable, str(script), "encode", *mixed, "--input", str(raw),
              "--format", "raw-u16le", "--width", str(WIDTH), "--height", str(height),
              "--maxval", "65535", "--scale", "-0.25", "--offset", "12.5",
              "--epsilon", "0.74999999999999", "--unit", "count"]
    restore = [sys.executable, str(script), "restore", *mixed]
    def recovery(out, record):
        return [*restore, "--out", str(out), "--report", str(record)]
    encoded = run(encode, measured_child=consumer)
    first = encoded["result"]
    assert first["status"] == "passed"
    assert first["near"] == first["originalComparison"]["maxSampleError"] == 2
    assert first["physicalErrorBound"] == first["maxPhysicalError"] == "0.5"
    assert first["originalComparison"]["verifiedSamples"] == WIDTH * height
    assert first["original"]["bytes"] == raw.stat().st_size == WIDTH * height * 2
    assert first["original"]["sha256"] == digest(raw)
    assert first["codestream"] == {"sha256": digest(jls), "bytes": jls.stat().st_size}
    recovered = run([*recovery(restored, report), "--original", str(raw)], measured_child=consumer)
    second = recovered["result"]
    assert second["samples"] == WIDTH * height
    assert second["originalComparison"] == first["originalComparison"]
    assert second["reconstructionSha256"] == first["reconstruction"]["sha256"] == digest(restored)
    assert second["sidecarSha256"] == digest(sidecar)
    record = {
        "width": WIDTH, "height": height, "rawBytes": raw.stat().st_size,
        "encode": encoded, "restore": recovered,
    }
    if height == min(HEIGHTS):
        alternate = directory / "deliberate.jls"
        modified = directory / "deliberate.raster.json"
        bad_raw, bad_report = directory / "provisional.u16le", directory / "provisional.report.json"
        doc = json.loads(sidecar.read_text())
        with jls.open("rb") as file:
            wire = file.read(jls.stat().st_size + 1)
        for name, data in (("trailing", wire + b"\0"), ("truncated", wire[:-1])):
            alternate.write_bytes(data)
            doc["codestream"] = {"bytes": len(data), "sha256": sha256(data).hexdigest()}
            modified.write_text(json.dumps(doc))
            result = run([*recovery(bad_raw, bad_report), "--jls", str(alternate), "--sidecar", str(modified)],
                         expected_exit=1)
            expected_message = "trailing bytes after EOI" if name == "trailing" else "Truncated"
            assert expected_message in result["stderr"]
            assert_rolled_back(directory, bad_raw, bad_report)
            record[name] = result
        altered = json.loads(sidecar.read_text())
        altered["raster"]["width"] += 1
        altered["original"]["bytes"] += 2 * height
        altered["reconstruction"]["bytes"] += 2 * height
        modified.write_text(json.dumps(altered))
        result = run([*recovery(bad_raw, bad_report), "--sidecar", str(modified),
                      "--max-pixels", str((WIDTH + 1) * height)], expected_exit=1)
        assert "JPEG-LS frame disagrees with exchange metadata" in result["stderr"]
        assert_rolled_back(directory, bad_raw, bad_report)
        record["wrongGeometry"] = result

    if height == max(HEIGHTS):
        # This oracle deliberately uses complete buffers and is outside both RSS runs.
        with jls.open("rb") as file:
            coded = file.read(jls.stat().st_size + 1)
        reference = oracle.decode_native(coded)
        assert reference.shape == (height, WIDTH)
        reference_sha = sha256(memoryview(reference).cast("B")).hexdigest()
        assert reference_sha == second["reconstructionSha256"]
        with raw.open("rb") as file:
            max_error = 0
            for row in reference:
                original = np.frombuffer(file.read(WIDTH * 2), dtype="<u2")
                difference = original.astype("int32") - row.astype("int32")
                max_error = max(max_error, int(np.max(np.abs(difference))))
            assert not file.read(1)
        assert max_error == second["originalComparison"]["maxSampleError"] == 2
        record["reference"] = {"status": "passed", "method": "direct same-stream decode using whole-image CharLS",
                               "samples": reference.size, "maxError": max_error, "sha256U16LE": reference_sha}
        bad_raw, bad_report = directory / "fault.u16le", directory / "fault.json"
        quota = jls.stat().st_size + 2 * WIDTH * 2
        result = run([*recovery(bad_raw, bad_report), "--max-staging-bytes", str(quota)], expected_exit=1)
        assert "staging byte limit exceeded" in result["stderr"]
        assert_rolled_back(directory, bad_raw, bad_report)
        record["stagingFailure"] = {"limitBytes": quota, "completedRowsBeforeQuota": 2, "rollback": "passed", **result}
        no_original = directory / "no-original.u16le"
        absent_dir = directory / "report-directory"
        absent = absent_dir / "recovered.json"
        retry = recovery(no_original, absent)
        failure = run(retry, expected_exit=1)
        assert_rolled_back(directory, no_original, absent)
        absent_dir.mkdir()
        result = run(retry, measured_child=consumer)
        assert result["result"]["originalComparison"]["status"] == "not_run"
        assert digest(no_original) == reference_sha
        record["sameArgumentsRetryWithoutOriginal"] = {"first": {"exitCode": failure["exitCode"],
            "missingReportDirectory": True, "rollback": "passed"}, "retry": result}
    return record


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--consumer", type=Path, required=True)
    parser.add_argument("--consumer-source", type=Path, required=True,
                        help="Outside MoonBit project used to build --consumer")
    parser.add_argument("--dependency-tree", type=Path, required=True)
    parser.add_argument("--deps", type=Path, required=True, help="Installed pinned CharLS and NumPy wheels")
    parser.add_argument("--work-directory", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    sys.path.insert(0, str(args.deps.resolve(strict=True)))
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
    import imagecodecs
    import numpy as np
    import oracle
    oracle.verify_version()

    directory = args.work_directory.resolve()
    directory.mkdir()
    script = Path(__file__).resolve().with_name("exchange.py")
    consumer = args.consumer.resolve(strict=True)
    project = args.consumer_source.resolve(strict=True)
    names = ("main.mbt", "multi.mbt", "moon.mod", "moon.pkg")
    identities = {name: digest(project / name) for name in names}
    assert identities == {name: digest(script.with_name(name)) for name in names}
    tree = json.loads(args.dependency_tree.read_text())
    registry = [module for module in tree["modules"] if module["name"] == "ZSY2221/moon_jpegls"]
    version = re.search(r'"ZSY2221/moon_jpegls@([^"\s]+)"', (project / "moon.mod").read_text())[1]
    assert registry == [{"name": "ZSY2221/moon_jpegls", "version": version, "source": {"kind": "registry"},
                         "workspace_member": False}]
    report = {
        "status": "running", "platform": platform.platform(), "python": platform.python_version(),
        "sourceFormat": "deterministic synthetic unsigned uint16 little-endian, 1 component, MAXVAL 65535",
        "sourceFormula": "(173*x + 47*y + 17*((x ^ y) & 255) + 127*((x + y) & 2)) & 65535",
        "reference": {"wheel": imagecodecs.__version__, "nativeLibrary": imagecodecs.jpegls_version(),
                      "measurementScope": "independent complete-buffer decode, outside recorded streaming peaks"},
        "resourceMethod": "10 ms Linux /proc VmHWM polling for the Python host and its direct children "
                          "after /proc/PID/exe matches the Native consumer. Observed high-water samples "
                          "can miss peaks of short-lived processes.",
        "caps": {"fileBytes": 128 * 1024**2, "stagingBytes": 160 * 1024**2, "chunkBytes": CHUNK},
        "dependency": registry[0], "outsideConsumerSourceSha256": identities,
        "consumerSha256": digest(consumer), "hostSha256": digest(script), "verifierSha256": digest(Path(__file__)),
        "cases": [],
    }
    try:
        for height in HEIGHTS:
            report["cases"].append(own_fixture(directory, consumer, script, np, oracle, height))
        report["status"] = "passed"
    except BaseException as error:
        report.update(status="failed", error=f"{type(error).__name__}: {error}")
        raise
    finally:
        with args.output.open("x", encoding="utf-8") as file:
            json.dump(report, file, indent=2)
            file.write("\n")


if __name__ == "__main__":
    main()
