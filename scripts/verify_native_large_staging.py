"""Verify Native interleaved planar row staging across tiny sinks and late write errors."""

import argparse
import hashlib
import json
from pathlib import Path
import resource
import signal
import subprocess
import sys
from tempfile import TemporaryFile


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--deps", type=Path, help="Pinned NumPy and imagecodecs installation")
    args = parser.parse_args()
    binaries = [file.resolve(strict=True) for file in (args.baseline, args.candidate)]
    if args.deps:
        sys.path.insert(0, str(args.deps.resolve()))
    import imagecodecs
    import numpy
    import oracle

    oracle.verify_version()
    width, height, components = 257, 86, 3
    c, y, x = numpy.ogrid[:components, :height, :width]
    planes = numpy.where(y == 0, 0, (x * 31 + y * 47 + c * 97 + ((x ^ y) & 7) * 19) % 256).astype(numpy.uint8)
    raw = planes.tobytes()
    expected = planes.transpose(1, 0, 2).tobytes()
    cases = []

    for ilv in (1, 2):
        def command(binary, chunk):
            return [str(binary), "encode-planar", str(width), str(height), "8", str(components),
                    "0", "-", "-", "raw-le", str(chunk), "--ilv", str(ilv)]

        baseline = subprocess.run(command(binaries[0], 4096), input=raw, capture_output=True, check=True, timeout=30)
        decoded = oracle.decode_native(baseline.stdout)
        assert numpy.array_equal(decoded, planes), (decoded.shape, ilv)
        case = {"ilv": ilv, "wireSha256": sha256(baseline.stdout), "wireBytes": len(baseline.stdout), "chunks": []}
        for chunk in (1, 7):
            encoded = subprocess.run(command(binaries[1], chunk), input=raw, capture_output=True, check=True, timeout=30)
            assert encoded.stdout == baseline.stdout, (ilv, chunk)
            assert f"host_reorder_staging_bytes={0 if ilv == 1 else width * components * 4}".encode() in encoded.stderr
            native = subprocess.run([str(binaries[1]), "decode", "-", "-", "raw-le", str(chunk)],
                                    input=encoded.stdout, capture_output=True, check=True, timeout=30)
            assert native.stdout == expected, (ilv, chunk)

            # Keep stdout as a real regular-file sink. Its first 8192 bytes succeed;
            # subsequent writes get EFBIG. Ignore SIGXFSZ in the child so the CLI
            # must receive and handle the write error instead of being killed.
            limit = 8192

            def stop_writes_after_limit():
                signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
                resource.setrlimit(resource.RLIMIT_FSIZE, (limit, limit))

            with TemporaryFile() as sink:
                failure = subprocess.run(command(binaries[1], chunk), input=raw, stdout=sink,
                                         stderr=subprocess.PIPE, preexec_fn=stop_writes_after_limit, timeout=30)
                sink.seek(0)
                prefix = sink.read()
            assert 0 < failure.returncode, failure.stderr
            assert b"host_conversion_buffer_bytes" not in failure.stderr, failure.stderr
            assert len(prefix) == limit and prefix == baseline.stdout[:limit]
            case["chunks"].append({"chunkBytes": chunk, "prefixBytesBeforeWriteError": len(prefix),
                                   "exitCode": failure.returncode, "stderr": failure.stderr.decode().strip()})
        cases.append(case)
    print(json.dumps({"status": "passed", "width": width, "height": height, "components": components,
                      "samples": len(raw), "inputSha256": sha256(raw),
                      "reference": imagecodecs.jpegls_version(), "referenceMethod": "Direct same-stream lossless decode",
                      "binarySha256": [sha256(file.read_bytes()) for file in binaries], "cases": cases}, indent=2))


if __name__ == "__main__":
    main()
