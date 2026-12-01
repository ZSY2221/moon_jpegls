"""Run the three 0.8.1 sampled JPEG-LS controls against the pinned HP decoder."""

import argparse
import hashlib
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from dnl_restart_sampling_reference import FRAME, SCAN, SOURCE
from sampled_point_transform_reference import build, decode, geometry, thresholds, word

REVISION = "62e75284df727b7688f7bf7f6d0d25847673164d"
HP_SHA256 = "7cbc4c9506c9031a53b863793ad27c6bcb90f83c7fa257c53a90e83c5a6d5e86"
FIXTURE = ROOT / "tests/fixtures/dnl-restart-sampling.json"
EOI = b"\xff\xd9"


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def execute(argv, data=None, cwd=ROOT):
    return subprocess.run(list(map(str, argv)), input=data, cwd=cwd, capture_output=True, timeout=45)


def output(result):
    assert result.returncode == 0, result.stderr.decode("utf-8", "replace")
    return result.stdout


def text(data):
    return data.decode("utf-8", "replace").replace("\r\n", "\n").strip()


def markers(wire):
    assert wire[:2] == b"\xff\xd8"
    result = {"SOI": 0}
    position = 2
    names = {0xf7: "SOF55", 0xf8: "LSE1", 0xdd: "DRI", 0xda: "SOS"}
    while "SOS" not in result:
        assert wire[position] == 255
        name = names[wire[position + 1]]
        assert name not in result
        result[name] = position
        length = int.from_bytes(wire[position + 2:position + 4], "big")
        position += 2 + length
    result["entropy"] = position
    result["restarts"] = []
    while position < len(wire):
        if wire[position] != 255:
            position += 1
            continue
        code = wire[position + 1]
        if code >= 128:
            if code == 0xd9:
                assert position + 2 == len(wire)
                result["EOI"] = position
                return result
            assert code == 0xd0 + len(result["restarts"])
            result["restarts"].append({"name": f"RST{code - 0xd0}", "offset": position})
        position += 2
    raise AssertionError("EOI missing")


def controls():
    prior = next(case for case in json.loads(FIXTURE.read_text())["cases"] if case["restartInterval"] == 1)
    original = bytes.fromhex(prior["knownHeightHex"])
    deferred = bytes.fromhex(prior["deferredHex"])
    assert original[prior["entropyOffset"]:-2] == deferred[prior["entropyOffset"]:prior["dnlOffset"]]
    assert sha256(original[prior["entropyOffset"]:-2]) == prior["scanSha256"]
    preset = [255, *thresholds(255, SCAN["near"]), SCAN["lse"][4]]
    assert preset == [255, 6, 12, 28, 4]
    for label, height, restart in (("even-rst", 4, 1), ("even-no-rst", 4, 0), ("odd-no-rst", 5, 0)):
        frame = {**FRAME, "height": height}
        sizes = geometry(frame)
        source = [plane[:w * h] for plane, (w, h) in zip(SOURCE, sizes)]
        if restart:
            end = prior["restartOffsets"][1]
            wire = original[:7] + word(height) + original[9:end] + EOI
            expected = [plane[:w * h] for plane, (w, h) in zip(prior["planes"], sizes)]
            assert wire[prior["entropyOffset"]:-2] == deferred[prior["entropyOffset"]:end]
            changes = ["Resolve SOF55 Y, set Y=4, end the stream before RST1 and append EOI"]
            padding_rows = 0
        else:
            wire, expected, padding = build(frame, [SCAN], source)
            assert decode(wire)["samples"] == expected
            padding_rows = sum(padding)
            changes = ["Encode one independent known-height scan with DRI and RST absent"]
        layout = markers(wire)
        assert int.from_bytes(wire[7:9], "big") == height
        assert layout["SOF55"] == 2 and layout["LSE1"] > 2
        assert len(layout["restarts"]) == restart
        if restart:
            dri = layout["DRI"]
            assert wire[dri:dri + 6] == b"\xff\xdd\x00\x04\x00\x01"
            boundary = prior["restartOffsets"][0]
            assert layout["restarts"][0]["offset"] == boundary
            height_two = wire[:7] + word(2) + wire[9:dri] + wire[dri + 6:layout["entropy"]]
            strips = (wire[layout["entropy"]:boundary], wire[boundary + 2:-2])
            independent = [[*first, *second] for first, second in zip(
                *(decode(height_two + entropy + EOI)["samples"] for entropy in strips))]
            assert independent == expected
        else:
            assert "DRI" not in layout
        normalized = bytearray(wire)
        sof, lse, sos = (layout[key] for key in ("SOF55", "LSE1", "SOS"))
        assert normalized[sof + 10:sof + 14:3] == bytes(SCAN["ids"])
        assert normalized[sos + 5:sos + 8:2] == bytes(SCAN["ids"])
        normalized[sof + 10] = normalized[sos + 5] = 1
        normalized[sof + 13] = normalized[sos + 7] = 2
        assert normalized[lse + 5:lse + 13] == bytes(8)
        normalized[lse + 5:lse + 13] = b"".join(map(word, preset[:4]))
        assert markers(normalized) == layout
        assert normalized[layout["entropy"]:] == wire[layout["entropy"]:]
        assert max(abs(x - y) for a, b in zip(source, expected) for x, y in zip(a, b)) == 1
        yield {
            "id": label,
            "parameters": {**frame, "near": 1, "reset": 4, "interleave": 1,
                           "componentIdsNormalized": [1, 2], "restartInterval": restart,
                           "mcus": (height + 1) // 2, "codedPaddingRows": padding_rows},
            "sourcePlanes": source,
            "stream": {
                "bytes": len(normalized), "sha256": sha256(normalized), "hex": normalized.hex(),
                "beforeNormalizationSha256": sha256(wire), "markers": layout,
                "entropyAndRestartSha256": sha256(normalized[layout["entropy"]:-2]),
                "normalizationPreservedEntropy": True,
                "preservedOriginalVectorEntropy": bool(restart),
                "originalEntropyByteRange": [prior["entropyOffset"], end] if restart else None,
                "changes": [*changes, "Relabel SOF55/SOS component IDs in order from 3,9 to 1,2",
                            "Replace zero LSE defaults by MAXVAL=255 and T1/T2/T3=6/12/28"],
            },
            "reference": {"status": "passed", "sizes": sizes, "planes": expected, "maxError": 1,
                          "method": "Independently decode both retained restart intervals and match the pinned planes" if restart
                          else "Independent Python encode and decode"},
        }


def hp_plane(path, index, item):
    data = path.read_bytes()
    header = re.match(rb"P5\n(\d+) (\d+)\n255\n", data)
    assert header, path.name
    width, height = map(int, header.groups())
    pixels = data[header.end():]
    expected = item["reference"]["planes"][index]
    size = item["reference"]["sizes"][index]
    mismatch = None
    for i, sample in enumerate(expected):
        observed = pixels[i] if i < len(pixels) else None
        if sample != observed:
            mismatch = {"componentId": index + 1, "x": i % size[0], "y": i // size[0],
                        "expected": sample, "observed": observed}
            break
    return {
        "componentId": index + 1, "width": width, "height": height,
        "expectedWidth": size[0], "expectedHeight": size[1],
        "payloadBytes": len(pixels), "expectedPayloadBytes": len(expected),
        "geometryMatches": (width, height) == size and len(pixels) == len(expected),
        "sha256": sha256(data), "payloadSha256": sha256(pixels),
        "firstMismatch": mismatch,
    }


def run_hp(exe, item, work):
    name = item["id"]
    source = name + ".jls"
    pgms = [name + suffix for suffix in ("-1.pgm", "-2.pgm")]
    (work / source).write_bytes(bytes.fromhex(item["stream"]["hex"]))
    args = [source, *pgms]
    run = execute([exe, *args], cwd=work)
    planes = [hp_plane(work / name, i, item) for i, name in enumerate(pgms)]
    mismatch = next((plane["firstMismatch"] for plane in planes if plane["firstMismatch"]), None)
    geometry_ok = all(plane["geometryMatches"] for plane in planes)
    diagnostics = text(run.stdout).splitlines()
    version = diagnostics[0]
    start = next(i for i, line in enumerate(diagnostics) if line.startswith("Input  file:"))
    return {
        "argv": [exe.name, *args], "exit": run.returncode, "versionBanner": version,
        "status": "passed" if run.returncode == 0 and geometry_ok and mismatch is None else "samples_mismatch",
        "geometryStatus": "passed" if geometry_ok else "mismatch",
        "realSamplesStatus": "passed" if mismatch is None else "samples_mismatch",
        "firstMismatch": mismatch, "planes": planes,
        "stdout": "\n".join(diagnostics[start:]), "stderr": text(run.stderr),
    }


def native_run(args, item):
    prefix = ["wsl.exe", "-d", args.wsl, "--exec"] if args.wsl else []
    exe = text(output(execute([*prefix, "wslpath", "-a", "-u", args.native]))) if prefix else args.native
    codec = [*prefix, exe]
    stream = bytes.fromhex(item["stream"]["hex"])
    decoded = execute([*codec, "decode", "-", "-", "raw-le", 7], stream)
    observed = output(decoded)
    expected = bytearray()
    for mcu in range(item["parameters"]["mcus"]):
        for c, plane in enumerate(item["reference"]["planes"]):
            rows = FRAME["components"][c]["vSampling"]
            expected.extend(plane[mcu * rows * 9:(mcu + 1) * rows * 9])
    assert observed == expected
    info = json.loads(output(execute([*codec, "inspect", "-", 7, "--json"], stream)))
    sizes = [(c["width"], c["height"]) for c in info["components"]]
    assert sizes == item["reference"]["sizes"]
    assert info["inputBytes"] == len(stream) and info["samples"] == len(expected)
    assert info["scans"][0].get("restartCount", 0) == len(item["stream"]["markers"]["restarts"])
    stderr = decoded.stderr
    if args.wsl and stderr.startswith(b"w\x00s\x00l\x00:\x00"):
        startup, separator, stderr = stderr.partition(b"decoded width=")
        assert startup.endswith(b"\n\x00") and separator
        stderr = separator + stderr
    return {"status": "passed", "argv": ["moonjls", "decode", "-", "-", "raw-le", 7],
            "exit": decoded.returncode, "stdoutSha256": sha256(observed),
            "stderr": text(stderr), "sizes": sizes,
            "samples": info["samples"], "consumed": info["inputBytes"]}


JS = """
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodePlanarImage, loadCore } from './sdk/index.mjs';
const cases = JSON.parse(readFileSync(0));
const results = {};
for (const backend of ['js','wasm-gc']) {
  const core = await loadCore({backend});
  results[backend] = {};
  for (const item of cases) {
    const wire = Buffer.from(item.stream.hex, 'hex');
    const result = await decodePlanarImage(core, wire, { inputChunkSize: 7 });
    assert.deepEqual(result.planes.map(plane => [...plane]), item.reference.planes);
    assert.equal(result.stats.inputConsumed, wire.length);
    results[backend][item.id] = {status:'passed', consumed:result.stats.inputConsumed,
      samples:result.stats.outputProduced, eoiOffset:result.structure.eoiOffset};
  }
}
console.log(JSON.stringify(results));
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hp", type=Path, required=True)
    parser.add_argument("--hp-archive", type=Path, required=True)
    parser.add_argument("--native", type=Path, required=True)
    parser.add_argument("--wsl")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    for name in ("hp", "hp_archive", "native"):
        setattr(args, name, getattr(args, name).resolve())
    output(execute(["git", "diff", "--exit-code", REVISION, "--", "core", "cmd", "sdk",
                    "raster", "moon.mod", "scripts/dnl_restart_sampling_reference.py",
                    "scripts/sampled_point_transform_reference.py", FIXTURE.relative_to(ROOT)]))
    assert sha256(args.hp.read_bytes()) == HP_SHA256
    with ZipFile(args.hp_archive) as archive:
        files = archive.namelist()
        assert sha256(archive.read("nlocod.exe")) == HP_SHA256
    assert all(Path(name).suffix.lower() in (".exe", ".txt", ".pgm") for name in files)
    results = list(controls())
    with tempfile.TemporaryDirectory(prefix="moonjls-hp-controls-") as path:
        for item in results:
            item["hp"] = run_hp(args.hp, item, Path(path))
            item["moonJls"] = {"native": native_run(args, item)}
    sdk_results = json.loads(output(execute(["node", "--input-type=module", "-e", JS], json.dumps(results).encode("utf-8"))))
    for item in results:
        item["moonJls"].update({backend: records[item["id"]] for backend, records in sdk_results.items()})
    observed = [case["hp"]["status"] for case in results]
    assert observed == ["samples_mismatch", "passed", "samples_mismatch"], observed
    assert results[0]["hp"]["firstMismatch"] == {"componentId": 1, "x": 3, "y": 2, "expected": 33, "observed": 0}
    assert results[2]["hp"]["firstMismatch"] is None and results[2]["hp"]["geometryStatus"] == "mismatch"
    receipt = {
        "status": "completed", "testedProductSourceSha": REVISION, "packageVersion": "0.8.1",
        "toolchain": {
            "hp": {"name": "nlocod.exe", "version": "HP JPEG-LS Reference Decoder 1.00N",
                   "executableSha256": HP_SHA256, "sourceArchiveSha256": sha256(args.hp_archive.read_bytes()),
                   "sourceArchiveContainsSource": False, "archiveEntries": files},
            "independentPython": {"version": sys.version.split()[0],
                                  "modelSha256": sha256((ROOT / "scripts/sampled_point_transform_reference.py").read_bytes())},
            "node": text(output(execute(["node", "--version"]))),
            "native": {"executableSha256": sha256(args.native.read_bytes())},
            "sdkCores": {name: sha256((ROOT / "sdk/generated" / name).read_bytes())
                         for name in ("core.mjs", "core.wasm")},
        },
        "inputFixtureSha256": sha256(FIXTURE.read_bytes()),
        "results": results,
        "attribution": {
            "category": "reference_implementation_limitation", "productDefectConfirmed": False,
            "fullStreamReferenceStatus": "samples_mismatch",
            "subfindings": ["The HP executable's pre-SOS marker scanner skips DRI",
                            "The HP executable's odd-height PGM headers use truncated component geometry, and padding remains in payloads"],
            "binaryEvidence": {
                "preSosMarkerDispatch": "0x401608-0x40169e, SOS and LSE branches; DRI loops into scanner at 0x405860",
                "componentHeightDivision": "0x4019e4-0x4019f6, multiply then signed divide with truncation",
            },
            "additionalControl": "not_run",
        },
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps({"status": receipt["status"], "results": observed, "output": str(args.output)}))


if __name__ == "__main__":
    main()
