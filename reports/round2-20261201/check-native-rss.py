"""Check that Linux peak RSS tracks target memory and disregards input it never reads."""

import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import platform
import re
from statistics import median
import subprocess
import sys

MIB = 1024 * 1024
SIZES = (0, 1, 8, 32)
RUNS = 3
TOUCH = """import os
import sys

memory = bytearray(int(sys.argv[1]))
for offset in range(0, len(memory), os.sysconf("SC_PAGE_SIZE")):
    memory[offset] = 1
print(len(memory))
"""


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def trials(command, payload, expected_stdout=b""):
    observed = []
    for _ in range(RUNS):
        proc = subprocess.run(command, input=payload, capture_output=True, timeout=30, check=True)
        stderr = proc.stderr.decode()
        match = re.fullmatch(r"\nMOONJLS_BENCH_RESOURCE (\d+) (\d+)\n", stderr)
        if proc.stdout != expected_stdout or match is None:
            raise ValueError(f"unexpected control output: {proc.stdout!r}, {stderr!r}")
        observed.append({"stdout": proc.stdout.decode(), "stderr": stderr,
                         "wallNs": int(match[1]), "rssKiB": int(match[2])})
    return {"samples": observed, "medianKiB": median(x["rssKiB"] for x in observed)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--legacy-driver", type=Path, required=True, help="Frozen ab-02 Python driver")
    parser.add_argument("--launcher", type=Path, required=True)
    args = parser.parse_args()
    legacy = args.legacy_driver.resolve(strict=True)
    launcher = args.launcher.resolve(strict=True)
    target = Path("/usr/bin/true")
    old_command = [sys.executable, str(legacy), "--resource-child", "20", str(target)]
    new_command = [str(launcher), str(target)]
    touch_command = [str(launcher), sys.executable, "-c", TOUCH]
    report = {
        "timeUtc": datetime.now(timezone.utc).isoformat(),
        "environment": {
            "platform": platform.platform(), "distro": platform.freedesktop_os_release()["PRETTY_NAME"],
            "python": platform.python_version(), "compiler": subprocess.check_output(["cc", "--version"], text=True).splitlines()[0],
            "pageBytes": os.sysconf("SC_PAGE_SIZE"), "logicalCpu": os.cpu_count(),
            "cpu": next(line.split(":", 1)[1].strip() for line in Path("/proc/cpuinfo").read_text().splitlines()
                        if line.startswith("model name")),
            "memory": dict(line.split(":", 1) for line in Path("/proc/meminfo").read_text().splitlines()
                           if line.split(":", 1)[0] in ("MemTotal", "MemAvailable", "SwapTotal", "SwapFree")),
        },
        "identities": {
            "legacyDriverSha256": digest(legacy), "targetSha256": digest(target),
            "launcherSha256": digest(launcher), "launcherSourceSha256": digest(Path(__file__).with_name("native-rss.c")),
            "controlSourceSha256": digest(Path(__file__)),
        },
        "commands": {"legacyNoRead": old_command, "launcherNoRead": new_command, "launcherTouchMemory": touch_command},
        "legacyNoRead": [], "launcherNoRead": [], "launcherTouchMemory": [],
    }
    for size in SIZES:
        payload = b"x" * (size * MIB)
        report["legacyNoRead"].append({"inputMiB": size, **trials(old_command, payload)})
        report["launcherNoRead"].append({"inputMiB": size, **trials(new_command, payload)})
        count = size * MIB
        report["launcherTouchMemory"].append({
            "targetMemoryMiB": size,
            **trials([*touch_command, str(count)], b"", f"{count}\n".encode()),
        })
    old = [row["medianKiB"] for row in report["legacyNoRead"]]
    new = [row["medianKiB"] for row in report["launcherNoRead"]]
    touch = [row["medianKiB"] for row in report["launcherTouchMemory"]]
    checks = {
        "legacyMedianGrowthAtLeast24MiB": old[-1] - old[0] >= 24 * 1024,
        "newNoReadMedianSpreadAtMost2MiB": max(new) - min(new) <= 2 * 1024,
        "newKnownMemoryGrowthWithin2MiB": all(
            abs(touch[index] - touch[0] - SIZES[index] * 1024) <= 2 * 1024 for index in range(1, len(SIZES))
        ),
    }
    report.update(status="passed" if all(checks.values()) else "failed", checks=checks)
    print(json.dumps(report, indent=2))
    return 0 if all(checks.values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())
