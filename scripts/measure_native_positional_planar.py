#!/usr/bin/env python3
"""Measure the regular-file planar working-set trend with the isolated Linux RSS launcher."""

import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import platform
import random
import re
from statistics import median
import subprocess
from tempfile import TemporaryDirectory


WIDTH = 512
COMPONENTS = 3
HEIGHTS = (1024, 4096, 8192)
CHUNK = 65536
ORDERS = (("baseline", "candidate"), ("candidate", "baseline"),
          ("candidate", "baseline"), ("baseline", "candidate"))


def digest(path):
    with path.open("rb") as file:
        return sha256(file.read()).hexdigest()


def trial(launcher, binary, path, output, height, ilv):
    command = [str(launcher), str(binary), "encode-planar", str(WIDTH), str(height),
               "16", str(COMPONENTS), "0", str(path), "-", "raw-le", str(CHUNK), "--ilv", str(ilv)]
    with output.open("wb") as sink:
        result = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=sink,
                                stderr=subprocess.PIPE, timeout=60, check=True)
    stderr = result.stderr.decode()
    resource = re.search(r"^MOONJLS_BENCH_RESOURCE (\d+) (\d+)$", stderr, re.MULTILINE)
    assert resource, stderr
    summary, = [line for line in stderr.splitlines() if line.startswith("encoded ")]
    args = dict(re.findall(r"(\w+)=(\w+)", summary))
    return {"wallNs": int(resource.group(1)), "rssKiB": int(resource.group(2)),
            "inputBytes": int(args["input_bytes"]), "outputBytes": int(args["output_bytes"]),
            "corePayloadBytes": int(args["core_payload_bytes"]),
            "hostConversionBytes": int(args["host_conversion_buffer_bytes"]),
            "planarBytes": int(args["host_planar_buffer_bytes"]),
            "stagedBytes": int(args["host_reorder_staging_bytes"]),
            "rawReadBufferBytes": int(args.get("host_raw_read_buffer_bytes", 0)),
            "windowRows": int(args.get("host_raw_window_rows", 1)),
            "readCalls": int(args["input_read_calls"]) if "input_read_calls" in args else None,
            "inputHighWaterBytes": int(args["input_high_water"]),
            "outputHighWaterBytes": int(args["output_high_water"]),
            "outputBufferBytes": int(args.get("host_output_buffer_bytes", 0)),
            "inputMode": args.get("input_mode", "legacy_planar_buffer"),
            "outputSha256": digest(output)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("baseline", "candidate", "launcher"):
        parser.add_argument(name, type=lambda value: Path(value).resolve(strict=True))
    parser.add_argument("--rounds", type=int, choices=(2, 4), default=4, help="alternating pairs per case")
    args = parser.parse_args()
    orders = ORDERS[:args.rounds]
    start = datetime.now(timezone.utc).isoformat()
    binaries = {version: getattr(args, version) for version in ORDERS[0]}
    cases = []
    with TemporaryDirectory(prefix="moonjls-planar-rss-") as directory:
        path = Path(directory) / "input.raw"
        output = Path(directory) / "output.jls"
        for height in HEIGHTS:
            size = WIDTH * height * COMPONENTS * 2
            seed = 20261201 + height
            path.write_bytes(random.Random(seed).randbytes(size))
            input_sha = digest(path)
            for ilv in (1, 2):
                samples = {version: [] for version in binaries}
                for order in orders:
                    for version in order:
                        observed = trial(args.launcher, binaries[version], path, output, height, ilv)
                        assert observed["inputBytes"] == size
                        samples[version].append(observed)
                observed = [item for version in samples.values() for item in version]
                assert len({sample["outputSha256"] for sample in observed}) == 1
                assert len({sample["corePayloadBytes"] for sample in observed}) == 1
                assert all(sample["outputBytes"] == output.stat().st_size for sample in observed)
                staging = WIDTH * 4 * (1 if ilv == 1 else COMPONENTS)
                for sample in samples["candidate"]:
                    assert sample["stagedBytes"] == staging
                    assert sample["planarBytes"] == 0 and sample["inputMode"] == "positional_regular"
                    row_bytes = WIDTH * 2
                    raw_bytes = row_bytes
                    if sample["readCalls"] is not None:
                        rows = min(CHUNK, 16384) // row_bytes
                        assert sample["windowRows"] == rows
                        assert sample["readCalls"] == COMPONENTS * ((height + rows - 1) // rows)
                        raw_bytes *= rows * COMPONENTS
                    assert sample["rawReadBufferBytes"] == raw_bytes
                    assert sample["hostConversionBytes"] == staging + raw_bytes
                    assert sample["outputBufferBytes"] in (0, min(CHUNK, 65536))
                cases.append({"height": height, "ilv": ilv, "inputSeed": seed, "inputSha256": input_sha,
                              "samples": samples,
                              "median": {version: {key: median(sample[key] for sample in values)
                                                   for key in ("rssKiB", "wallNs")}
                                         for version, values in samples.items()}})
    source = Path(__file__).resolve().parents[1] / "reports/round2-20261201/native-rss.c"
    print(json.dumps({"status": "passed", "startUtc": start,
                      "environment": {"platform": platform.platform(), "python": platform.python_version(),
                                      "distro": platform.freedesktop_os_release()["PRETTY_NAME"],
                                      "compiler": subprocess.check_output(["gcc", "--version"], text=True).splitlines()[0]},
                      "sha256": {**{version: digest(binary) for version, binary in binaries.items()},
                                 "launcher": digest(args.launcher), "launcherSource": digest(source)},
                      "width": WIDTH, "bits": 16, "components": COMPONENTS, "chunk": CHUNK,
                      "stdin": "DEVNULL", "output": "regular file via stdout", "order": orders,
                      "cases": cases}, indent=2))


if __name__ == "__main__":
    main()
