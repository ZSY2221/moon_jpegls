#!/usr/bin/env python3
"""Run bounded v2 height sweeps and independently decode the largest stream."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
import platform
import resource
import subprocess
import sys

from verify import digest, run
from verify_multiplane import CODE, PHYSICAL, plan

WIDTH = 4096
HEIGHTS = (128, 512, 2731)
IDS = (11, 4, 19)
CHUNK = 65536


def fixture(root, height, np):
    original = {}
    components = {}
    x = np.arange(WIDTH, dtype=np.uint32)
    for index, id in enumerate(IDS):
        original[id] = name = root / f"c{id}.u16le"
        with name.open("xb") as output:
            for y in range(height):
                values = x * 173 + y * 47 + ((x ^ y) & 255) * 17 + ((x + y) & 2) * 127 + index * 3331
                output.write((values & 65535).astype("<u2").tobytes())
        scale, epsilon, unit = PHYSICAL[index]
        components[id] = {"name": f"Synthetic component {id}", "format": "raw-u16le", "path": name.name,
                          "calibration": {"source": "user_declared", "scale": scale, "offset": str(index),
                                          "epsilon": epsilon, "unit": unit}}
    document = {"schema": "moonjls.raster-exchange-request/v2", "width": WIDTH, "height": height, "bits": 16,
                "maxval": 65535, "sofOrder": IDS, "components": components, "scans": [plan(list(IDS), 2)]}
    request = root / "request.json"
    request.write_text(json.dumps(document))
    return request, original


def measure(root, height, args, np):
    root.mkdir()
    request, original = fixture(root, height, np)
    jls, sidecar = root / "encoded.jls", root / "raster.json"
    raw, report = root / "recovered.u16le", root / "restore.json"
    common = ["--consumer", str(args.consumer), "--jls", str(jls), "--sidecar", str(sidecar),
              "--max-pixels", str(WIDTH * height * len(IDS)), "--chunk-bytes", str(CHUNK),
              "--max-file-bytes", str(128 * 1024**2), "--max-staging-bytes", str(256 * 1024**2)]
    encode = [sys.executable, str(CODE), "encode", *common, "--cli", str(args.cli), "--request", str(request)]
    restore = [sys.executable, str(CODE), "restore", *common, "--out", str(raw), "--report", str(report),
               *(word for id, path in original.items() for word in ("--original", f"{id}={path}"))]
    producer = run(encode, measured_child=args.consumer)
    consumer = run(restore, measured_child=args.consumer)
    encoded, decoded = producer["result"], consumer["result"]
    assert encoded["codec"]["scans"][0]["near"] == 0
    assert encoded["codestream"]["sha256"] == digest(jls)
    assert encoded["reconstruction"] == decoded["reconstruction"]
    assert decoded["reconstruction"]["sha256"] == digest(raw)
    for id, source in original.items():
        record = encoded["components"][str(id)]
        observed = decoded["components"][str(id)]
        assert record["original"]["sha256"] == digest(source) == observed["reconstruction"]["sha256"]
        assert record["originalComparison"] == observed["originalComparison"] == {
            "status": "passed", "verifiedSamples": WIDTH * height, "maxSampleError": 0, "maxPhysicalError": "0",
        }
    assert not list(root.glob(".moonjls-exchange-*"))
    return {"height": height, "sourceBytes": sum(path.stat().st_size for path in original.values()),
            "encode": producer, "restore": consumer}


def charls(jls, raw, height, oracle, imagecodecs):
    # The oracle deliberately keeps a whole decoded image. Run outside product RSS samples.
    reference = oracle.decode_native(jls.read_bytes())
    assert reference.shape == (len(IDS), height, WIDTH), reference.shape
    combined = sha256()
    planes = {}
    with raw.open("rb") as actual:
        for id, plane in zip(IDS, reference, strict=True):
            checksum = sha256()
            for row in plane:
                data = memoryview(row).cast("B")
                assert data == memoryview(actual.read(WIDTH * 2)), (id, "different reference row")
                checksum.update(data)
                combined.update(data)
            planes[id] = checksum.hexdigest()
        assert not actual.read(1)
    return {"status": "passed", "sourceSha256": digest(jls), "method": "direct same-stream decode and full planar LE comparison",
            "wheel": imagecodecs.__version__, "nativeLibrary": imagecodecs.jpegls_version(), "shape": list(reference.shape),
            "sampleCount": reference.size, "planeSha256": planes, "canonicalSha256": combined.hexdigest(),
            "oraclePeakRssKiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, required=True)
    parser.add_argument("--deps", type=Path, required=True)
    parser.add_argument("--consumer", type=Path)
    parser.add_argument("--cli", type=Path)
    parser.add_argument("--oracle-only", action="store_true")
    args = parser.parse_args()
    sys.path.insert(0, str(args.deps.resolve(strict=True)))
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
    import imagecodecs
    import numpy as np
    import oracle

    oracle.verify_version()
    root = args.directory.resolve()
    if args.oracle_only:
        print(json.dumps(charls(root / "encoded.jls", root / "recovered.u16le", HEIGHTS[-1], oracle, imagecodecs)))
        return
    if not args.consumer or not args.cli:
        parser.error("--consumer and --cli are required")
    args.consumer = args.consumer.resolve(strict=True)
    args.cli = args.cli.resolve(strict=True)
    root.mkdir()
    cases = [measure(root / str(height), height, args, np) for height in HEIGHTS]
    maximum = subprocess.run([sys.executable, __file__, "--directory", str(root / str(HEIGHTS[-1])),
                              "--deps", str(args.deps), "--oracle-only"], check=True, capture_output=True, timeout=90)
    reference = json.loads(maximum.stdout)
    assert reference["canonicalSha256"] == cases[-1]["restore"]["result"]["reconstruction"]["sha256"]
    receipt = {"status": "passed", "platform": platform.platform(), "python": platform.python_version(),
               "width": WIDTH, "componentIdsSofOrder": IDS, "chunkBytes": CHUNK,
               "source": "synthetic uint16 LE: (173*x+47*y+17*((x^y)&255)+127*((x+y)&2)+3331*c)&65535",
               "method": "10 ms Linux /proc VmHWM for the Python host and matching Native decoder, CharLS separate",
               "consumerSha256": digest(args.consumer), "publicCliSha256": digest(args.cli),
               "cases": cases, "reference": reference}
    print(json.dumps(receipt, indent=2))


if __name__ == "__main__":
    main()
