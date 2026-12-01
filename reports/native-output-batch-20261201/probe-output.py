from hashlib import sha256
import json
import os
from pathlib import Path
import random
import re
import subprocess
import sys
from tempfile import TemporaryDirectory


library, binary = [str(Path(value).resolve(strict=True)) for value in sys.argv[1:]]
cases = []
with TemporaryDirectory(prefix="moonjls-output-probe-") as temp:
    source = Path(temp) / "source.raw"
    output = Path(temp) / "coded.jls"
    source.write_bytes(random.Random(20269393).randbytes(512 * 8192 * 3 * 2))
    for ilv in (1, 2):
        with output.open("wb") as sink:
            result = subprocess.run([binary, "encode-planar", "512", "8192", "16", "3", "0", str(source), "-", "raw-le",
                                     "65536", "--ilv", str(ilv)], stdout=sink, stderr=subprocess.PIPE,
                                    env={**os.environ, "LD_PRELOAD": library}, timeout=60, check=True)
        log = result.stderr.decode()
        counts = re.search(r"^stdout writes=(\d+) bytes=(\d+) max=(\d+)$", log, re.MULTILINE)
        assert counts, log
        calls, output_bytes, max_request = map(int, counts.groups())
        assert output.stat().st_size == output_bytes
        cases.append({"ilv": ilv, "calls": calls, "bytes": output_bytes, "maxRequestBytes": max_request,
                      "outputSha256": sha256(output.read_bytes()).hexdigest(), "cliMetrics": log.splitlines()[0]})
print(json.dumps({"binarySha256": sha256(Path(binary).read_bytes()).hexdigest(), "cases": cases}, indent=2))
