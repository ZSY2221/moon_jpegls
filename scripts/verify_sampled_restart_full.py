"""Calibrate and test unchanged sampled DNL/RST streams end to end."""

import argparse
import hashlib
import json
import subprocess
import sys
from pathlib import Path

import sampled_restart_reference as reference
from dnl_restart_sampling_reference import FRAME
from sampled_point_transform_reference import build

ROOT = Path(__file__).resolve().parents[1]
CHUNKS = (1, 7, 4096)
FIXTURE = ROOT / "tests/fixtures/dnl-restart-sampling.json"
HP_RECEIPT = ROOT / "reports/t87-m3b-20261126/annex-e-final-hp.json"
HP_ARCHIVE_SHA256 = "a0bbe83fdef589eadc2e1f735c0944b3b17348d516ec15e53f796a84b9a2bb88"


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def load_json(path):
    return json.loads(path.read_bytes())


def invoke(argv, data=None):
    return subprocess.run(list(map(str, argv)), input=data, capture_output=True, cwd=ROOT, timeout=60)


def completed(run):
    if run.returncode != 0:
        raise RuntimeError(run.stderr.decode("utf-8", "replace").replace("\0", ""))
    return run.stdout


def calibration(fixtures):
    manifest = load_json(ROOT / "tests/conformance/manifest.json")
    assert sha256(HP_RECEIPT.read_bytes()) == HP_ARCHIVE_SHA256
    hp = load_json(HP_RECEIPT)
    evidence = []
    for number in (7, 8):
        known = next(case for case in manifest["cases"] if case["id"] == number)
        archived = next(case for case in hp["cases"] if case["id"] == number)
        wire = (fixtures / known["file"]).read_bytes()
        assert sha256(wire) == known["sha256"]
        actual = reference.decode(wire)
        reconstruction = b"".join(value.to_bytes(2, "little")
                                  for plane in actual["planes"] for value in plane)
        assert sha256(reconstruction) == archived["reference"]["planarU16leSha256"]
        source = []
        for name, plane in zip(known["sourceFiles"], actual["planes"]):
            pgm = (fixtures / name).read_bytes()
            assert sha256(pgm) == manifest["sourceFiles"][name]["sha256"]
            source.append(list(pgm[-len(plane):]))
        regenerated, rebuilt, _ = build(actual["frame"], [actual["scan"]], source)
        assert regenerated == wire
        assert rebuilt == actual["planes"]
        evidence.append({"id": known["test_id"], "file": known["file"],
                         "sha256": sha256(wire), "samples": len(reconstruction) // 2,
                         "archivedHpReconstructionSha256": sha256(reconstruction),
                         "independentEncodingExact": True, "firstMismatch": None})
    return {"status": "passed", "archivedHpReceiptSha256": HP_ARCHIVE_SHA256, "cases": evidence}


def rollover_case():
    height = 19
    frame = {**FRAME, "height": height}
    scan = {"near": 1, "reset": 4, "restartInterval": 1}
    plane1 = []
    for y in range(height):
        row = ([2+y, 2+y, 0, 28+y, 28+y, 5, 19, 200+y, 251] if y % 2 == 0
               else [0, 0, 0, 29+y, 29+y, 7, 21, 220-y, 250])
        plane1.extend(row)
    plane2 = []
    for mcu in range((height + 1) // 2):
        row = [0] * 9 if mcu % 3 == 0 else [0, 0, 0, 38+mcu, 38+mcu, 41+mcu, 103, 103, 200]
        plane2.extend(row)
    source = [plane1, plane2]
    wire, encoded = reference.encode(frame, scan, source)
    decoded = reference.decode(wire)
    assert [marker["code"] for marker in decoded["restarts"]] == [*range(0xd0, 0xd8), 0xd0]
    assert decoded["planes"] == encoded["planes"]
    assert decoded["mcus"] == 10 and decoded["paddedRows"] == 1 and len(decoded["rows"]) == 29
    assert max(abs(a - b) for xs, ys in zip(source, decoded["planes"]) for a, b in zip(xs, ys)) == 1
    boundary = decoded["intervals"][0]["finalState"]
    assert boundary["regularContexts"] and boundary["interruptionContextsChanged"]
    assert any(boundary["runIndices"]) and boundary["nonzeroPredictorRows"] and boundary["nonzeroPredictorCorners"]
    return wire, decoded, {"frame": frame, "scan": scan, "planes": source}


def assert_rows(case, actual):
    expected = case["decoded"]["rows"]
    max_rows = max(len(expected), len(actual))
    for index in range(max_rows):
        if index >= len(expected) or index >= len(actual):
            raise AssertionError({"case": case["id"], "failure": "row count", "index": index,
                                  "expectedRows": len(expected), "observedRows": len(actual)})
        cid, y, row = expected[index]
        actual_id, actual_y, observed = actual[index]
        if (actual_id, actual_y, len(observed)) != (cid, y, len(row)):
            raise AssertionError({"case": case["id"], "failure": "row coordinates or width",
                                  "expected": [cid, y, len(row)],
                                  "observed": [actual_id, actual_y, len(observed)]})
        for x, (want, received) in enumerate(zip(row, observed)):
            if want != received:
                raise AssertionError({"case": case["id"], "componentId": cid, "x": x, "y": y,
                                      "expected": want, "observed": received})


def native_command(executable, distro):
    if distro:
        prefix = ["wsl.exe", "--distribution", distro, "--exec"]
        executable = completed(invoke([*prefix, "wslpath", "-a", "-u", executable])).decode().strip()
        return [*prefix, executable]
    return [executable]


def native_decode(command, case, chunk):
    wire = bytes.fromhex(case["wire"])
    result = completed(invoke([*command, "decode", "-", "-", "raw-le", chunk], wire))
    rows = []
    offset = 0
    for cid, y, expected in case["decoded"]["rows"]:
        row = result[offset:offset + len(expected)]
        rows.append((cid, y, row))
        offset += len(row)
    assert_rows(case, rows)
    assert offset == len(result)
    info = json.loads(completed(invoke([*command, "inspect", "-", chunk, "--json"], wire)))
    model = case["decoded"]
    assert info["inputBytes"] == model["consumed"] and info["eoiOffset"] == model["eoiOffset"]
    assert info["rows"] == len(rows) and info["samples"] == len(result)
    component_layout = [(c["id"], c["width"], c["height"]) for c in info["components"]]
    assert component_layout == [(c["id"], w, h) for c, (w, h) in zip(model["frame"]["components"], model["sizes"])]
    assert info["scans"][0]["restartCount"] == len(model["restarts"])
    if model["dnl"]:
        assert info["firstRowInputConsumed"] == model["dnl"]["offset"] + 6
    return {"status": "passed", "chunk": chunk, "consumed": info["inputBytes"],
            "rows": info["rows"], "samples": info["samples"], "firstMismatch": None}


def rejects(wire, decoded, command):
    wrap = decoded["restarts"][-1]["offset"]
    changed_rst = wire[:wrap+1] + b"\xd1" + wire[wrap+2:]
    height = decoded["dnl"]["offset"] + 4
    changed_height = wire[:height] + b"\x00\x11" + wire[height+2:]
    cases = [("wrong-rst-rollover", changed_rst, "RST sequence", 0xd1),
             ("dnl-mcu-count", changed_height, "restart count", 0xd0)]
    evidence = []
    for name, invalid, expected, marker in cases:
        try:
            reference.decode(invalid)
        except AssertionError as error:
            assert expected in str(error)
        else:
            raise AssertionError(f"reference accepted {name}")
        item = {"id": name, "wire": invalid.hex(), "reference": {"status": "rejected", "reason": expected},
                "expectedProductLocation": {"marker": marker, "offset": wrap}}
        if command:
            result = invoke([*command, "decode", "-", "-", "raw-le", 7], invalid)
            assert result.returncode != 0
            diagnostic = result.stderr.decode("utf-8", "replace").replace("\0", "").splitlines()
            item["native"] = {"status": "rejected", "exit": result.returncode,
                              "diagnostic": next(line for line in reversed(diagnostic) if line.strip())}
        evidence.append(item)
    return evidence


JS_CHECK = """
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {decodeStream, encodePlanarImage, loadCore} from './sdk/index.mjs';
const {cases, chunks, invalid} = JSON.parse(readFileSync(0));
const result = {};
function firstDifference(expected, observed) {
  for (let offset = 0; offset < Math.max(expected.length, observed.length); offset++) {
    if (expected[offset] !== observed[offset]) {
      return {offset, expected: expected[offset] ?? null, observed: observed[offset] ?? null};
    }
  }
  return null;
}
for (const backend of ['js', 'wasm-gc']) {
  const core = await loadCore({backend});
  const receipt = {cases: {}, invalid: []};
  for (const item of cases) {
    const wire = Buffer.from(item.wire, 'hex');
    const model = item.decoded;
    receipt.cases[item.id] = [];
    for (const chunk of chunks) {
      let consumed = 0;
      let rows = 0;
      const run = await decodeStream(core, {
        inputChunkSize: chunk,
        read(max) {
          if (consumed === wire.length) return null;
          const bytes = wire.subarray(consumed, consumed + max);
          consumed += bytes.length;
          return bytes;
        },
        onRow(row, _index, _frame, _stats, _preset, meta) {
          const [componentId, y, expected] = model.rows[rows++];
          assert.equal(meta.componentId, componentId, item.id + ' component');
          assert.equal(meta.rowIndex, y, item.id + ' row');
          const mismatch = firstDifference(expected, row);
          if (mismatch) {
            throw new Error(JSON.stringify({case: item.id, backend, chunk, componentId,
              x: mismatch.offset, y, expected: mismatch.expected, observed: mismatch.observed}));
          }
        },
      });
      assert.equal(rows, model.rows.length);
      assert.equal(run.stats.inputConsumed, model.consumed);
      assert.equal(run.stats.outputProduced, model.planes.flat().length);
      assert.equal(run.structure.eoiOffset, model.eoiOffset);
      assert.equal(run.structure.scans[0].restartCount, model.restarts.length);
      if (model.dnl) assert.equal(run.stats.firstRowInputConsumed, model.dnl.offset + 6);
      const check = {status: 'passed', chunk, consumed: run.stats.inputConsumed, rows,
        samples: run.stats.outputProduced, firstMismatch: null};
      if (item.source) {
        const {frame, scan, planes} = item.source;
        const encoded = await encodePlanarImage(core, {...frame, scans: [{
          componentIds: model.scan.ids, interleave: 1, near: scan.near,
          restartInterval: scan.restartInterval, preset: {reset: scan.reset},
        }]}, planes.map(plane => Uint16Array.from(plane)),
        {deferHeight: true, inputChunkSize: chunk, outputChunkSize: chunk});
        const difference = firstDifference(wire, encoded.bytes);
        assert.equal(difference, null, JSON.stringify({case: item.id, backend, chunk, ...difference}));
        check.exactIndependentCodestream = true;
      }
      receipt.cases[item.id].push(check);
    }
  }
  for (const item of invalid) {
    const wire = Buffer.from(item.wire, 'hex');
    let position = 0;
    let error;
    try {
      await decodeStream(core, {
        inputChunkSize: 7,
        read(max) {
          if (position === wire.length) return null;
          const bytes = wire.subarray(position, position + max);
          position += bytes.length;
          return bytes;
        },
      });
    } catch (caught) {
      error = caught;
    }
    assert.equal(error?.code, 'InvalidData', item.id + ' validation');
    assert.equal(error.location?.marker, item.expectedProductLocation.marker, item.id);
    assert.equal(error.location?.offset, item.expectedProductLocation.offset, item.id);
    receipt.invalid.push({id: item.id, status: 'rejected', code: error.code, location: error.location});
  }
  result[backend] = receipt;
}
console.log(JSON.stringify(result));
"""


def run(args):
    frozen = load_json(FIXTURE)
    fixed = []
    for item in frozen["cases"]:
        wire = bytes.fromhex(item["deferredHex"])
        decoded = reference.decode(wire)
        assert decoded["planes"] == item["planes"]
        assert [entry["offset"] for entry in decoded["restarts"]] == item["restartOffsets"]
        assert decoded["dnl"]["offset"] == item["dnlOffset"]
        assert decoded["paddedRows"] == item["codedPaddingRows"]
        fixed.append({"id": f"frozen-dnl-dri{item['restartInterval']}", "wire": wire.hex(), "decoded": decoded})

    previous = load_json(ROOT / "reports/081-evidence-closeout-20261201/sampled-restart-controls.json")
    even = next(item for item in previous["results"] if item["id"] == "even-rst")
    wire = bytes.fromhex(even["stream"]["hex"])
    assert sha256(wire) == even["stream"]["sha256"]
    replay = reference.decode(wire)
    assert replay["planes"] == even["reference"]["planes"]
    assert even["hp"]["status"] == "samples_mismatch"
    fixed.append({"id": "previous-hp-difference-even-rst", "wire": wire.hex(), "decoded": replay})
    wire, decoded, source = rollover_case()
    fixed.append({"id": "dnl-rst-rollover", "wire": wire.hex(), "decoded": decoded, "source": source})

    command = native_command(args.native_exe.resolve(), args.native_wsl) if args.native_exe else None
    invalid = rejects(wire, decoded, command)
    payload = json.dumps({"cases": fixed, "chunks": CHUNKS, "invalid": invalid}).encode()
    sdk = json.loads(completed(invoke(["node", "--input-type=module", "-e", JS_CHECK], payload)))
    cases = []
    for item in fixed:
        model = item["decoded"]
        stream = bytes.fromhex(item["wire"])
        backends = {backend: record["cases"][item["id"]] for backend, record in sdk.items()}
        if command:
            backends["native"] = [native_decode(command, item, chunk) for chunk in CHUNKS]
        cases.append({
            "id": item["id"], "bytes": len(stream), "sha256": sha256(stream), "hex": item["wire"],
            "source": item.get("source"), "scan": model["scan"], "sizes": model["sizes"],
            "sofHeight": model["sofHeight"], "dnl": model["dnl"], "restarts": model["restarts"],
            "eoiOffset": model["eoiOffset"], "consumed": model["consumed"],
            "mcus": model["mcus"], "codedPaddingRows": model["paddedRows"],
            "realRows": len(model["rows"]), "samples": sum(map(len, model["planes"])),
            "referencePlanarSha256": sha256(b"".join(bytes(plane) for plane in model["planes"])),
            "independentIntervals": model["intervals"], "backends": backends,
        })
    for item in invalid:
        for backend, record in sdk.items():
            item[backend] = next(value for value in record["invalid"] if value["id"] == item["id"])
    return {
        "status": "passed" if command else "partial",
        "reference": "Independent scalar Python full SOF55/DRI/RST/DNL/EOI parser and Annex A/B/D model",
        "hpFullStreamCompatibility": "samples_mismatch",
        "archivedHpControl": {
            "id": even["id"], "sha256": even["stream"]["sha256"],
            "firstMismatch": even["hp"]["firstMismatch"],
            "headerChanges": even["stream"]["changes"],
            "receipt": "reports/081-evidence-closeout-20261201/sampled-restart-controls.json",
            "decoderExecutedInThisRun": False,
        },
        "sourceIdentityNote": "Artifacts supplied to this probe are identified by exact SHA-256 below.",
        "inputChunks": CHUNKS, "officialCalibration": calibration(args.fixtures),
        "fixtureSha256": sha256(FIXTURE.read_bytes()),
        "referenceSourceSha256": {
            script: sha256((ROOT / "scripts" / script).read_bytes())
            for script in ("sampled_restart_reference.py", "sampled_point_transform_reference.py")
        },
        "python": sys.version.split()[0], "node": completed(invoke(["node", "--version"])).decode().strip(),
        "nativeSha256": sha256(args.native_exe.read_bytes()) if command else None,
        "sdkCoreSha256": {name: sha256((ROOT / "sdk" / "generated" / name).read_bytes())
                          for name in ("core.mjs", "core.wasm")},
        "cases": cases, "invalid": invalid,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fixtures", type=Path, required=True)
    parser.add_argument("--native-exe", type=Path)
    parser.add_argument("--native-wsl")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.native_wsl and not args.native_exe:
        parser.error("--native-wsl requires --native-exe")
    receipt = json.dumps(run(args), indent=2) + "\n"
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(receipt, encoding="utf-8", newline="\n")
    else:
        print(receipt, end="")
