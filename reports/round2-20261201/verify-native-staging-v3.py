"""Check Native planar staging against a frozen binary and independent expected pixels."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--deps", type=Path, required=True)
    args = parser.parse_args()

    sys.dont_write_bytecode = True
    sys.path.insert(0, str(args.deps.resolve()))
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
    import imagecodecs
    import numpy as np
    import oracle

    oracle.verify_version()
    commands = [str(p.resolve(strict=True)) for p in (args.baseline, args.candidate)]
    results = []

    def run(binary, verb, raw, *parameters, stdout=subprocess.PIPE):
        return subprocess.run([binary, verb, *map(str, parameters)], input=raw,
                              stdout=stdout, stderr=subprocess.PIPE, timeout=30)

    def validate(case, flags=(), reference="direct", table=None, source_max=None,
                 dimensions=(13, 11), chunks=(1, 7, 4096)):
        name, ilv, components, bits, near, pt = case
        width, height = dimensions
        c, y, x = np.ogrid[:components, :height, :width]
        limit = (2 ** bits - 1) if source_max is None else source_max
        planes = np.where(y == 0, 0, (x * 541 + y * 903 + c * 1951 +
                          ((x ^ y) & 3) * 791) % (limit + 1)).astype(np.uint16)
        fmt = "raw-le" if bits == 8 or ilv == 1 else "raw-be"
        dtype = "u1" if bits <= 8 else (">u2" if fmt == "raw-be" else "<u2")
        raw = planes.astype(dtype).tobytes()
        order = ",".join(str(3 + i * 7) for i in range(components))
        order_flags = ("--comp-ids", order, "--scan-order", order)
        wire = None
        reconstruction_hash = None
        max_error = None
        reference_checks = []
        print(f"checking {name}", file=sys.stderr, flush=True)
        for chunk in chunks:
            params = (width, height, bits, components, near, "-", "-", fmt,
                      chunk, "--ilv", ilv, *order_flags, *flags)
            encoded = [run(binary, "encode-planar", raw, *params) for binary in commands]
            for item in encoded:
                assert item.returncode == 0, item.stderr
            assert encoded[0].stdout == encoded[1].stdout, (name, chunk)
            if wire is None:
                wire = encoded[0].stdout
            assert encoded[1].stdout == wire
            if table:
                output_format, decoder_flags, entries = table
                params = ("-", "-", output_format, chunk, *decoder_flags)
                actual = run(commands[1], "decode", wire, *params)
                baseline = run(commands[0], "decode", wire, *params)
                assert actual.returncode == 0, actual.stderr
                assert baseline.returncode == 0 and baseline.stdout == actual.stdout, baseline.stderr
                expected = b"".join(entries[int(n)] for n in planes.transpose(1, 0, 2).flat)
                assert actual.stdout == expected
                reconstruction_hash = sha256(expected)
            else:
                params = ("-", "-", "raw32-le", chunk)
                actual = run(commands[1], "decode", wire, *params)
                baseline = run(commands[0], "decode", wire, *params)
                assert actual.returncode == 0, actual.stderr
                assert baseline.returncode == 0 and baseline.stdout == actual.stdout, baseline.stderr
                reconstruction = np.frombuffer(actual.stdout, "<u4").reshape(
                    height, components, width).transpose(1, 0, 2)
                error = np.abs(reconstruction.astype(np.int64) - planes).max()
                max_error = int(error)
                assert error <= (near << pt) + (1 << pt) - 1
                if reference == "direct" and chunk == chunks[0]:
                    try:
                        independent = oracle.decode_native(wire)
                    except imagecodecs.JpeglsError as error:
                        if "parameter value that is not supported" not in str(error):
                            raise
                        reference_checks.append({"status": "reference_unsupported", "message": str(error)})
                        if near == 0:
                            assert np.array_equal(reconstruction, planes), name
                            reference_checks.append({"status": "passed", "reference": "exact lossless source"})
                    else:
                        assert np.array_equal(reconstruction, independent), (name, reconstruction.shape, independent.shape)
                        reference_checks.append({"status": "passed", "reference": "CharLS 2.4.5 direct same-stream"})
                reconstruction_hash = sha256(reconstruction.astype("<u4").tobytes())
        results.append({"case": name, "ilv": ilv, "components": components, "bits": bits,
                        "near": near, "pointTransform": pt, "chunks": list(chunks), "width": width, "height": height,
                        "inputSha256": sha256(raw), "wireSha256": sha256(wire),
                        "reconstructionSha256": reconstruction_hash, "maxError": max_error,
                        "reference": reference, "referenceChecks": reference_checks,
                        "samples": width * height * components})

    for ilv in (1, 2):
        for components in (2, 3, 4):
            for bits in (8, 12, 16):
                near = 3 if (ilv + components + bits // 4) % 2 else 0
                validate((f"plain-{ilv}-{components}-{bits}", ilv, components, bits, near, 0))
        validate((f"restart-{ilv}", ilv, 3, 8, 3, 0), ("--restart", 1))
        validate((f"pt-{ilv}", ilv, 3, 12, 3, 2), ("--pt", 2),
                 reference="reference_unsupported: see the separate Pt fixed-vector check")
        validate((f"restart-dnl-{ilv}", ilv, 3, 8, 0, 0), ("--restart", 1, "--dnl"),
                 reference="reference_unsupported: see the separate DNL/RST standards vectors")

    with TemporaryDirectory(prefix="moonjls-planar-staging-") as tmp:
        entries = [bytes((17 + i, 37 + 3 * i, 211 - i)) for i in range(16)]
        payload = b"".join(entries)
        bank = Path(tmp) / "bank.jls"
        bank.write_bytes(bytes.fromhex("ffd8fff80035020703") + payload + bytes.fromhex("ffd9"))
        values = Path(tmp) / "entries.raw"
        values.write_bytes(payload)
        for ilv in (1, 2):
            validate((f"external-map-{ilv}", ilv, 2, 8, 0, 0),
                     ("--maxval", 15, "--mapping-selectors", "7,7", "--table-stream",
                      bank, "--dnl", "--restart", 2),
                     reference="independent exact opaque lookup of original indices",
                     table=("mapped-bytes", ("--table-stream", bank), entries), source_max=15)
            validate((f"embedded-map-{ilv}", ilv, 2, 8, 0, 0),
                     ("--maxval", 15, "--mapping-selectors", "7,7",
                      "--scan-wide-table", f"0,7,3,{values}"),
                     reference="independent exact opaque lookup of original indices",
                     table=("mapped-bytes", (), entries), source_max=15)

    for ilv in (1, 2):
        validate((f"block-limit-exact-{ilv}", ilv, 4, 8, 0, 0),
                 dimensions=(256, 64), chunks=(4096, 8192))
        validate((f"block-limit-above-{ilv}", ilv, 4, 12, 3, 0), ("--restart", 1),
                 dimensions=(256, 65), chunks=(4096, 8192))
        validate((f"large-pt-{ilv}", ilv, 3, 16, 3, 2), ("--pt", 2),
                 reference="reference_unsupported: see the separate Pt fixed-vector check",
                 dimensions=(257, 87), chunks=(4096, 8192))

    for ilv in (1, 2):
        params = (13, 2, 8, 2, 0, "-", "-", "raw-le", 7, "--ilv", ilv)
        for count in (51, 53):
            invalid = [run(binary, "encode-planar", b"\x00" * count, *params) for binary in commands]
            assert all(item.returncode != 0 and item.stdout == b"" for item in invalid)
            assert invalid[0].stderr == invalid[1].stderr

    if Path("/dev/full").is_file() or Path("/dev/full").exists():
        with open("/dev/full", "wb") as sink:
            params = (13, 2, 8, 2, 0, "-", "-", "raw-le", 7, "--ilv", 2)
            for op in commands:
                failed = run(op, "encode-planar", b"\x00" * 52, *params, stdout=sink)
                assert failed.returncode != 0 and b"host_conversion_buffer_bytes" not in failed.stderr

    print(json.dumps({"status": "passed", "variants": results,
                      "shortAndExtraRawInput": "passed", "outputFailure": "passed on /dev/full" if Path("/dev/full").exists() else "not_run",
                      "artifactSha256": [sha256(Path(binary).read_bytes()) for binary in commands]},
                     indent=2))


if __name__ == "__main__":
    main()
