#!/usr/bin/env python3
"""Encode and independently recover an ID-bound multicomponent raster exchange."""

import argparse
from contextlib import ExitStack
import hashlib
import json
from pathlib import Path
import sys
from types import SimpleNamespace

from exchange import (
    HEADER_LIMIT, SIDECAR_LIMIT, Profile, RasterReader, StageBudget, add_exchange_limits,
    budget, calibration, consumer_output, copy_stream, exchange_outputs, int_field, layout, match_fingerprint,
    regular_reader, require, unique_keys, valid_fingerprint, values, write_json,
)

SCHEMA = "moonjls.raster-exchange/v2"
REQUEST = "moonjls.raster-exchange-request/v2"
REPORT = "moonjls.raster-restore/v2"
SCAN_FIELDS = ("componentIds", "interleave", "near", "pointTransform")


def read_document(path, limits, schema):
    with regular_reader(path, min(limits.max_file_bytes, SIDECAR_LIMIT)) as (file, size):
        data = file.read(size + 1)
        require(len(data) == size, "exchange document size changed")
    document = json.loads(data, object_pairs_hook=unique_keys)
    require(isinstance(document, dict) and document.get("schema") == schema,
            f"expected exchange schema {schema}")
    return document, hashlib.sha256(data).hexdigest()


def component_ids(ids, minimum, maximum):
    require(type(ids) is list and minimum <= len(ids) <= maximum and
            all(type(item) is int and 0 <= item <= 255 for item in ids) and len(set(ids)) == len(ids),
            "invalid or duplicate component IDs")
    return ids


def read_profile(raster, codec, ids, limits):
    profile = Profile(int_field(raster, "width", 1, 65535),
                      int_field(raster, "height", 1, 65535),
                      int_field(codec, "bits", 2, 16),
                      int_field(codec, "maxval", 1, 65535))
    profile.check(limits)
    require(profile.samples * len(ids) <= limits.max_pixels, "total sample limit exceeded")
    require(profile.samples * len(ids) * 2 <= limits.max_file_bytes, "planar U16LE byte limit exceeded")
    return profile


def raster_layout(profile, ids):
    return {**profile.raster(), "components": len(ids), "layout": "planar-sof", "sampleBytes": 2}


def component_metadata(id, record, profile):
    name = record["name"]
    require(type(name) is str and name == name.strip() and 1 <= len(name) <= 80 and name.isprintable(),
            f"missing or invalid name for component {id}")
    physical = calibration(record["calibration"])
    require(physical["source"] == "user_declared", "multicomponent calibration must be user_declared")
    return {"id": id, "name": name, "width": profile.width, "height": profile.height,
            "samples": profile.samples, "calibration": physical}


def component_budgets(args, profile, components):
    limits = {}
    errors = {}
    for id, record in components.items():
        near, bound, _ = budget(args, profile, record["calibration"])
        limits[id] = near
        errors[id] = {near: bound}

    def verify(id, near, observed):
        physical = components[id]["calibration"]
        exact = errors[id]
        for value in (near, observed):
            if value is not None and value not in exact:
                _, _, exact[value] = budget(args, profile, physical, value)
        comparison = {"status": "not_run", "verifiedSamples": 0, "maxSampleError": None, "maxPhysicalError": None}
        if observed is not None:
            comparison.update(status="passed", verifiedSamples=profile.samples, maxSampleError=observed,
                              maxPhysicalError=exact[observed])
        return {"nearLimit": limits[id], "actualNear": near, "physicalErrorBound": exact[near],
                "originalComparison": comparison, "reference": {"status": "not_run"}}

    return limits, verify


def choose_scans(args, profile, ids, components, scans, *, request):
    require(type(scans) is list and 1 <= len(scans) <= len(ids), "invalid scan count")
    limits, verify_budget = component_budgets(args, profile, components)
    remaining = set(ids)
    chosen = []
    # Keep scan order from the request. Core validates JPEG-LS scan order constraints.
    for scan in scans:
        ilv = int_field(scan, "interleave", 0, 2)
        selected = component_ids(scan["componentIds"], 2 if ilv else 1, len(ids) if ilv else 1)
        require(set(selected) <= remaining, "scan selects a repeated or unknown component")
        remaining.difference_update(selected)
        near = min(limits[id] for id in selected)
        actual = {"componentIds": selected, "interleave": ilv, "near": near, "pointTransform": 0}
        if request:
            require(set(scan) == {"componentIds", "interleave"}, "unsupported exchange scan option")
            chosen.append(actual)
        else:
            require(type(scan["near"]) is int and type(scan["pointTransform"]) is int and
                    all(scan[key] == value for key, value in actual.items()),
                    "declared scan disagrees with the exact component budget")
            preset = scan["preset"]
            require(int_field(preset, "maxval", 1, 65535) == profile.maxval, "unexpected preset MAXVAL")
            for key in ("t1", "t2", "t3", "reset"):
                int_field(preset, key, 1, 65535)
            chosen.append({**actual, "preset": preset})
    require(not remaining, "scan sequence omits a frame component")
    return chosen, verify_budget


def stage_original(args, path, source, profile, disk):
    stride = 1 if profile.bits <= 8 else 2
    with regular_reader(path, args.max_file_bytes) as (file, size):
        original = RasterReader(file, size, source["format"], profile, args)
        with source["staged"].open("xb") as out:
            for y, row in enumerate(original.rows()):
                if stride == 2 and sys.byteorder == "big":
                    row.byteswap()
                data = row.tobytes() if stride == 2 else bytes(row.tolist())
                disk.write(out, data, y * profile.width * stride)
        return original.fingerprint()


def canonical_rows(file, profile):
    width = profile.width
    stride = 1 if profile.bits <= 8 else 2
    for _ in range(profile.height):
        data = file.read(width * stride)
        require(len(data) == width * stride, "staged original ended inside a row")
        yield values(data, stride, "little")
    require(not file.read(1), "staged original has trailing bytes")


def decode(args, stream, sink, disk, profile, ids, scans, originals):
    slots = {id: index for index, id in enumerate(ids)}
    rows = dict.fromkeys(ids, 0)
    errors = dict.fromkeys(originals, 0)
    digests = {id: hashlib.sha256() for id in ids}
    actual = []
    with consumer_output(args, "decode-multi", stream, profile.width, profile.height, profile.bits,
                         profile.maxval, ",".join(map(str, ids)), args.chunk_bytes,
                         args.max_pixels, args.max_metadata_bytes) as output:
        while tag := output.read(1):
            if tag == b"S":
                index = len(actual)
                header = output.readline(1024)
                require(header.endswith(b"\n") and index < len(scans), "unexpected Native SOS record")
                scan = json.loads(header, object_pairs_hook=unique_keys)
                require(all(scan.get(key) == value for key, value in scans[index].items()),
                        f"actual SOS {index} disagrees with the exchange")
                actual.append(scan)
                continue
            require(tag == b"R" and actual, "unexpected Native row record")
            identity = output.read(3)
            raw = output.read(profile.row_bytes)
            require(len(identity) == 3 and len(raw) == profile.row_bytes, "incomplete Native row record")
            id = identity[0]
            y = int.from_bytes(identity[1:], "little")
            scan = actual[-1]
            require(id in scan["componentIds"] and y == rows[id] and y < profile.height,
                    "Native row identity or order disagrees with the exchange")
            if id in originals:
                expected = next(originals[id], None)
                require(expected is not None, f"missing original row for component {id}")
                error = max(abs(a - b) for a, b in zip(expected, values(raw, 2, "little"), strict=True))
                require(error <= scan["near"], f"component {id} row {y} exceeds NEAR")
                errors[id] = max(errors[id], error)
            digests[id].update(raw)
            position = (slots[id] * profile.height + y) * profile.row_bytes
            sink.seek(position)
            disk.write(sink, raw, position)
            rows[id] += 1
    require(len(actual) == len(scans) and all(count == profile.height for count in rows.values()),
            "incomplete reconstruction scan or row count")
    require(all(next(original, None) is None for original in originals.values()), "unexpected original rows")
    digest = hashlib.sha256()
    sink.seek(0)
    while block := sink.read(args.chunk_bytes):
        digest.update(block)
    size = sink.tell()
    require(size == profile.samples * 2 * len(ids), "combined reconstruction length mismatch")
    planes = {id: {"bytes": profile.samples * 2, "sha256": sha.hexdigest()} for id, sha in digests.items()}
    return actual, planes, {"bytes": size, "sha256": digest.hexdigest()}, errors


def encode(args):
    document, request_sha = read_document(args.request, args, REQUEST)
    require(set(document) == {"schema", "width", "height", "bits", "maxval", "sofOrder", "components", "scans"},
            "unsupported request field")
    ids = component_ids(document["sofOrder"], 2, 4)
    profile = read_profile(document, document, ids, args)
    sources = document["components"]
    require(type(sources) is dict and set(sources) == set(map(str, ids)), "component records must match SOF IDs")
    components = {id: component_metadata(id, sources[str(id)], profile) for id in ids}
    scans, verify_budget = choose_scans(args, profile, ids, components, document["scans"], request=True)
    disk = StageBudget(args)
    with exchange_outputs(args, args.jls, args.sidecar) as ((staged_jls, staged_sidecar), inputs):
        inputs["requestSha256"] = request_sha
        staged_planes = {}
        for id in ids:
            source = sources[str(id)]
            require(set(source) == {"path", "format", "name", "calibration"}, "unsupported component field")
            plane = staged_jls.parent / f"c{id}.raw"
            path = args.request.parent / source["path"]
            components[id]["original"] = stage_original(args, path, {**source, "staged": plane}, profile, disk)
            staged_planes[id] = plane
        inputs["originals"] = {id: record["original"] for id, record in components.items()}
        config = staged_jls.parent / "scans.json"
        write_json(config, {"schema": "moonjls.encode-scans/1", "width": profile.width, "height": profile.height,
                            "bits": profile.bits, "components": [{"id": id, "path": str(staged_planes[id])} for id in ids],
                            "scans": [{**scan, "preset": {"maxval": profile.maxval}} for scan in scans]}, disk)
        cli = SimpleNamespace(consumer=args.cli, timeout_seconds=args.timeout_seconds)
        with consumer_output(cli, "encode-scans", config, "-", args.chunk_bytes,
                             "--max-width", profile.width, "--max-height", profile.height) as output:
            stream = copy_stream(output, staged_jls, args.chunk_bytes, disk)
        with ExitStack() as files:
            originals = {id: canonical_rows(files.enter_context(path.open("rb")), profile)
                         for id, path in staged_planes.items()}
            sink = files.enter_context((staged_jls.parent / "canonical.raw").open("x+b"))
            actual, plane_hashes, reconstruction, errors = decode(
                args, staged_jls, sink, disk, profile, ids, scans, originals)
        near_by_id = {id: scan["near"] for scan in actual for id in scan["componentIds"]}
        for id, record in components.items():
            record["reconstruction"] = plane_hashes[id]
            record.update(verify_budget(id, near_by_id[id], errors[id]))
        sidecar = {
            "schema": SCHEMA, "raster": raster_layout(profile, ids),
            "codec": {"bits": profile.bits, "maxval": profile.maxval, "sofOrder": ids, "scans": actual},
            "components": components, "codestream": stream, "reconstruction": reconstruction,
        }
        write_json(staged_sidecar, sidecar, disk)
    return {"status": "passed", **sidecar, "stagingBytes": disk.filled}


def read_sidecar(args):
    sidecar, checksum = read_document(args.sidecar, args, SCHEMA)
    codec = sidecar["codec"]
    ids = component_ids(codec["sofOrder"], 2, 4)
    profile = read_profile(sidecar["raster"], codec, ids, args)
    require(sidecar["raster"] == raster_layout(profile, ids), "unsupported reconstruction layout")
    records = sidecar["components"]
    require(type(records) is dict and set(records) == set(map(str, ids)), "sidecar components disagree with SOF IDs")
    components = {id: records[str(id)] for id in ids}
    for id, record in components.items():
        metadata = component_metadata(id, record, profile)
        require(all(type(record[key]) is int for key in ("id", "width", "height", "samples")) and
                all(record[key] == value for key, value in metadata.items()),
                f"identity, geometry or calibration disagrees for component {id}")
        for field in ("original", "reconstruction"):
            valid_fingerprint(record[field], args.max_file_bytes)
        original = record["original"]
        stride, endian = layout(original["format"], profile)
        require(type(original["sampleBytes"]) is int and original["sampleBytes"] == stride and
                original["byteOrder"] == endian, "unsupported original layout")
        header = original["bytes"] - profile.samples * stride
        require(1 <= header <= HEADER_LIMIT if original["format"] == "pgm" else header == 0,
                "original bytes disagree with geometry")
        require(record["reconstruction"]["bytes"] == profile.samples * 2, "component reconstruction length mismatch")
    for field in ("codestream", "reconstruction"):
        valid_fingerprint(sidecar[field], args.max_file_bytes)
    require(sidecar["reconstruction"]["bytes"] == profile.samples * 2 * len(ids), "combined reconstruction length mismatch")
    scans, verify_budget = choose_scans(args, profile, ids, components, codec["scans"], request=False)
    near_by_id = {id: scan["near"] for scan in scans for id in scan["componentIds"]}
    for id, record in components.items():
        measured = record["originalComparison"]
        require(measured["status"] in ("passed", "not_run"), "invalid producer comparison status")
        error = int_field(measured, "maxSampleError", 0, near_by_id[id]) if measured["status"] == "passed" else None
        declared = verify_budget(id, near_by_id[id], error)
        require(all(record[key] == value for key, value in declared.items()), "component verification fields disagree")
    return sidecar, checksum, profile, ids, components, scans, verify_budget, near_by_id


def restore(args):
    sidecar, checksum, profile, ids, components, scans, verify_budget, near_by_id = read_sidecar(args)
    supplied = {}
    for entry in args.original:
        raw_id, delimiter, path = entry.partition("=")
        require(delimiter and path and raw_id in map(str, ids) and int(raw_id) not in supplied,
                "use one --original ID=PATH per supplied component")
        supplied[int(raw_id)] = Path(path)
    disk = StageBudget(args)
    with exchange_outputs(args, args.out, args.report) as ((staged_raw, staged_report), inputs):
        staged_jls = staged_raw.parent / "input.jls"
        with regular_reader(args.jls, args.max_file_bytes) as (source, size):
            require(size == sidecar["codestream"]["bytes"], "JPEG-LS length disagrees with sidecar")
            stream = copy_stream(source, staged_jls, args.chunk_bytes, disk)
        match_fingerprint(stream, sidecar["codestream"], "JPEG-LS")
        inputs.update(codestream=stream, sidecarSha256=checksum)
        with ExitStack() as files:
            originals = {}
            for id, path in supplied.items():
                file, size = files.enter_context(regular_reader(path, args.max_file_bytes))
                originals[id] = RasterReader(file, size, components[id]["original"]["format"], profile, args)
            sink = files.enter_context(staged_raw.open("x+b"))
            _, planes, reconstruction, errors = decode(
                args, staged_jls, sink, disk, profile, ids, scans, {id: reader.rows() for id, reader in originals.items()})
        match_fingerprint(reconstruction, sidecar["reconstruction"], "combined reconstruction")
        verified = {}
        for id, record in components.items():
            match_fingerprint(planes[id], record["reconstruction"], f"component {id} reconstruction")
            if id in originals:
                match_fingerprint(originals[id].fingerprint(), record["original"], f"component {id} original")
            checked = verify_budget(id, near_by_id[id], errors.get(id))
            if id in originals and record["originalComparison"]["status"] == "passed":
                require(checked["originalComparison"] == record["originalComparison"],
                        f"component {id} original comparison disagrees with sidecar")
            verified[id] = {**component_metadata(id, record, profile), **checked, "reconstruction": planes[id]}
        report = {"schema": REPORT, "status": "passed", "sidecarSha256": checksum, "codestream": stream,
                  "reconstruction": reconstruction, "raster": sidecar["raster"], "codec": sidecar["codec"],
                  "components": verified}
        inputs["originals"] = {id: reader.fingerprint() for id, reader in originals.items()}
        write_json(staged_report, report, disk)
    return {**report, "stagingBytes": disk.filled}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="operation", required=True)
    encoder, decoder = (commands.add_parser(name) for name in ("encode", "restore"))
    for command in (encoder, decoder):
        add_exchange_limits(command)
    encoder.add_argument("--cli", type=Path, required=True, help="MoonJLS Native CLI 0.9.0 or later")
    encoder.add_argument("--request", type=Path, required=True)
    encoder.set_defaults(execute=encode)
    decoder.add_argument("--original", action="append", default=[], metavar="ID=PATH")
    decoder.add_argument("--out", type=Path, required=True)
    decoder.add_argument("--report", type=Path, required=True)
    decoder.set_defaults(execute=restore)
    args = parser.parse_args()
    print(json.dumps(args.execute(args), indent=2))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError) as failure:
        raise SystemExit(str(failure))
