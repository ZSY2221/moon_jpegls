#!/usr/bin/env python3
"""Encode and independently recover an ID-bound multicomponent raster exchange."""

import argparse
from contextlib import ExitStack
import hashlib
import json
from pathlib import Path
import sys
from time import perf_counter
from types import SimpleNamespace

from exchange import (
    HEADER_LIMIT, SIDECAR_LIMIT, Profile, RasterReader, StageBudget, add_exchange_limits,
    budget, calibration, consumer_output, copy_stream, exchange_outputs, int_field, layout, match_fingerprint,
    regular_reader, require, unique_keys, valid_fingerprint, values, write_json,
)

SCHEMA = "moonjls.raster-exchange/v2"
REQUEST = "moonjls.raster-exchange-request/v2"
REPORT = "moonjls.raster-restore/v2"
PLAN = "moonjls.raster-scan-plans/v1"
COMPARISON = "moonjls.native-raster-scan-comparison/v1"
COMPARISON_LIMIT = 64 * 1024
SCAN_FIELDS = ("componentIds", "interleave", "near", "pointTransform")


def read_document(path, limits, schema):
    with regular_reader(path, min(limits.max_file_bytes, SIDECAR_LIMIT)) as (file, size):
        data = file.read(size + 1)
        require(len(data) == size, "exchange document size changed")
    document = json.loads(data, object_pairs_hook=unique_keys)
    require(isinstance(document, dict) and document.get("schema") == schema,
            f"expected exchange schema {schema}")
    return document, data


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


def normalize_scans(profile, ids, limits, scans, *, request):
    require(type(scans) is list and 1 <= len(scans) <= len(ids), "invalid scan count")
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
    return chosen


def choose_scans(args, profile, ids, components, scans, *, request):
    limits, verify_budget = component_budgets(args, profile, components)
    return normalize_scans(profile, ids, limits, scans, request=request), verify_budget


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


def scans_in_sof_order(ids, scans):
    return len(ids) == len(scans) and all(
        scan["interleave"] == 0 and scan["componentIds"] == [id]
        for id, scan in zip(ids, scans, strict=True)
    )


def decode(args, stream, sink, disk, profile, ids, scans, originals):
    slots = {id: index for index, id in enumerate(ids)}
    rows = dict.fromkeys(ids, 0)
    errors = dict.fromkeys(originals, 0)
    digests = {id: hashlib.sha256() for id in ids}
    actual = []
    ordered_digest = hashlib.sha256() if sink is None else None
    ordered_size = 0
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
            if ordered_digest is not None:
                require(position == ordered_size, "Native row arrived outside canonical SOF order")
                ordered_digest.update(raw)
                ordered_size += len(raw)
            else:
                sink.seek(position)
                disk.write(sink, raw, position)
            rows[id] += 1
    require(len(actual) == len(scans) and all(count == profile.height for count in rows.values()),
            "incomplete reconstruction scan or row count")
    require(all(next(original, None) is None for original in originals.values()), "unexpected original rows")
    if ordered_digest is not None:
        digest, size = ordered_digest, ordered_size
    else:
        digest = hashlib.sha256()
        sink.seek(0)
        while block := sink.read(args.chunk_bytes):
            digest.update(block)
        size = sink.tell()
    require(size == profile.samples * 2 * len(ids), "combined reconstruction length mismatch")
    planes = {id: {"bytes": profile.samples * 2, "sha256": sha.hexdigest()} for id, sha in digests.items()}
    return actual, planes, {"bytes": size, "sha256": digest.hexdigest()}, errors


def read_request(args):
    document, raw = read_document(args.request, args, REQUEST)
    require(set(document) == {"schema", "width", "height", "bits", "maxval", "sofOrder", "components", "scans"},
            "unsupported request field")
    ids = component_ids(document["sofOrder"], 2, 4)
    profile = read_profile(document, document, ids, args)
    sources = document["components"]
    require(type(sources) is dict and set(sources) == set(map(str, ids)), "component records must match SOF IDs")
    components = {id: component_metadata(id, sources[str(id)], profile) for id in ids}
    return document, raw, profile, ids, components


def snapshot_sources(args, sources, profile, components, staging, disk):
    staged_planes = {}
    for id, record in components.items():
        source = sources[str(id)]
        require(set(source) == {"path", "format", "name", "calibration"}, "unsupported component field")
        plane = staging / f"c{id}.raw"
        path = args.request.parent / source["path"]
        record["original"] = stage_original(args, path, {**source, "staged": plane}, profile, disk)
        staged_planes[id] = plane
    return staged_planes


def encode_candidate(args, target, profile, ids, components, staged_planes, scans, verify_budget, disk):
    start = perf_counter()
    config = target.parent / "scans.json"
    canonical = target.parent / "canonical.raw"
    cli = SimpleNamespace(consumer=args.cli, timeout_seconds=args.timeout_seconds)
    try:
        write_json(config, {"schema": "moonjls.encode-scans/1", "width": profile.width, "height": profile.height,
                            "bits": profile.bits, "components": [{"id": id, "path": str(staged_planes[id])} for id in ids],
                            "scans": [{**scan, "preset": {"maxval": profile.maxval}} for scan in scans]}, disk)
        with consumer_output(cli, "encode-scans", config, "-", args.chunk_bytes,
                             "--max-width", profile.width, "--max-height", profile.height) as output:
            stream = copy_stream(output, target, args.chunk_bytes, disk)
        encoded = perf_counter()
        with ExitStack() as files:
            originals = {id: canonical_rows(files.enter_context(path.open("rb")), profile)
                         for id, path in staged_planes.items()}
            ordered = scans_in_sof_order(ids, scans)
            sink = None if ordered else files.enter_context(canonical.open("x+b"))
            before_canonical = disk.filled
            actual, plane_hashes, reconstruction, errors = decode(
                args, target, sink, disk, profile, ids, scans, originals)
            canonical_written = disk.filled - before_canonical
    finally:
        canonical.unlink(missing_ok=True)
        config.unlink(missing_ok=True)
    near_by_id = {id: scan["near"] for scan in actual for id in scan["componentIds"]}
    verified = {id: {**record, "reconstruction": plane_hashes[id], **verify_budget(id, near_by_id[id], errors[id])}
                for id, record in components.items()}
    sidecar = {
        "schema": SCHEMA, "raster": raster_layout(profile, ids),
        "codec": {"bits": profile.bits, "maxval": profile.maxval, "sofOrder": ids, "scans": actual},
        "components": verified, "codestream": stream, "reconstruction": reconstruction,
    }
    end = perf_counter()
    timing = {"encodeMs": (encoded - start) * 1000, "verifyMs": (end - encoded) * 1000,
              "totalMs": (end - start) * 1000}
    verification = {"digestMethod": "canonical_decoded_order" if ordered else "canonical_file_readback",
                    "logicalCanonicalBytes": reconstruction["bytes"],
                    "canonicalWrittenBytes": canonical_written,
                    "perPlaneDigestMethod": "decoded_bytes_sha256"}
    return sidecar, timing, verification


def encode(args):
    document, raw, profile, ids, components = read_request(args)
    scans, verify_budget = choose_scans(args, profile, ids, components, document["scans"], request=True)
    disk = StageBudget(args)
    with exchange_outputs(args, args.jls, args.sidecar) as ((staged_jls, staged_sidecar), inputs):
        inputs["requestSha256"] = hashlib.sha256(raw).hexdigest()
        staged_planes = snapshot_sources(args, document["components"], profile, components, staged_jls.parent, disk)
        inputs["originals"] = {id: record["original"] for id, record in components.items()}
        sidecar, _, verification = encode_candidate(
            args, staged_jls, profile, ids, components, staged_planes, scans, verify_budget, disk)
        write_json(staged_sidecar, sidecar, disk)
    return {"status": "passed", **sidecar, "stagingBytes": disk.filled, "verification": verification}


def read_plans(args, raw, profile, ids, limits, verify_budget, staging, disk):
    # The planner reads the same document bytes that the host parsed. The v2
    # relative source paths are resolved only when the host snapshots each file.
    config = staging / "scans.json"
    cli = SimpleNamespace(consumer=args.cli, timeout_seconds=args.timeout_seconds)
    try:
        with config.open("xb") as file:
            disk.write(file, raw, 0)
        with consumer_output(cli, "plan-raster-scans", config) as output:
            data = output.read(COMPARISON_LIMIT + 1)
            require(len(data) <= COMPARISON_LIMIT, "Native planner output exceeds the comparison metadata limit")
        reply = json.loads(data, object_pairs_hook=unique_keys)
    finally:
        config.unlink(missing_ok=True)
    geometry = {"schema": PLAN, "width": profile.width, "height": profile.height,
                "bits": profile.bits, "maxval": profile.maxval, "sofOrder": ids}
    require(isinstance(reply, dict) and all(reply.get(key) == value for key, value in geometry.items()),
            "Native plan disagrees with the request geometry or component order")
    plans = reply["plans"]
    require(type(plans) is list and 3 <= len(plans) <= 6, "invalid Native plan count")
    results = []
    plan_ids = set()
    strategies = set()
    for plan in plans:
        require(type(plan) is dict and set(plan) == {"id", "strategy", "scans", "components"},
                "invalid Native plan fields")
        strategy = plan["strategy"]
        require(strategy in ("independent", "line", "sample", "equal-line", "equal-sample", "manual") and
                strategy not in strategies, "invalid or repeated Native plan strategy")
        request_scans = [{key: scan[key] for key in ("componentIds", "interleave")} for scan in plan["scans"]]
        scans = normalize_scans(profile, ids, limits, request_scans, request=True)
        expected_scans = [{**scan, "limitingComponentIds": [id for id in scan["componentIds"]
                           if limits[id] == scan["near"]]} for scan in scans]
        require(plan["scans"] == expected_scans, "Native plan disagrees with exact v2 scan limits")
        near_by_id = {id: scan["near"] for scan in scans for id in scan["componentIds"]}
        expected_components = [{"id": id, "nearLimit": limits[id], "actualNear": near_by_id[id],
                                "physicalErrorBound": verify_budget(id, near_by_id[id], None)["physicalErrorBound"]}
                               for id in ids]
        require(plan["components"] == expected_components, "Native plan disagrees with exact component budgets")
        plan_id = plan["id"]
        require(type(plan_id) is str and 1 <= len(plan_id) <= 128 and plan_id.isascii() and
                all(char.isalnum() or char in "-_" for char in plan_id) and plan_id not in plan_ids,
                "invalid or repeated Native plan ID")
        if strategy == "independent":
            require([scan["componentIds"] for scan in scans] == [[id] for id in ids],
                    "invalid Native independent baseline")
        plan_ids.add(plan_id)
        strategies.add(strategy)
        results.append((plan_id, strategy, scans))
    require({"independent", "line", "sample"} <= strategies, "missing Native baseline plans")
    return results


def compare(args):
    start = perf_counter()
    disk = StageBudget(args)
    receipt = {"schema": COMPARISON, "status": "running", "maxStagingBytes": args.max_staging_bytes,
               "stagingAccounting": "cumulative_bytes_written", "candidates": []}
    current_record = None
    try:
        document, raw, profile, ids, components = read_request(args)
        receipt["requestSha256"] = hashlib.sha256(raw).hexdigest()
        with exchange_outputs(args, args.jls, args.sidecar) as ((staged_jls, staged_sidecar), inputs):
            inputs["requestSha256"] = receipt["requestSha256"]
            staging = staged_jls.parent
            planning = perf_counter()
            limits, verify_budget = component_budgets(args, profile, components)
            plans = read_plans(args, raw, profile, ids, limits, verify_budget, staging, disk)
            snapshot = perf_counter()
            receipt["planningMs"] = (snapshot - planning) * 1000
            receipt["candidates"] = [{"id": id, "strategy": strategy, "status": "not_run"} for id, strategy, _ in plans]
            before_sources = disk.filled
            paths = snapshot_sources(args, document["components"], profile, components, staging, disk)
            receipt["sourceStagedBytes"] = disk.filled - before_sources
            inputs["originals"] = {id: record["original"] for id, record in components.items()}
            receipt["originals"] = inputs["originals"]
            receipt["snapshotMs"] = (perf_counter() - snapshot) * 1000
            winner = None
            candidate_jls = staging / "input.jls"
            for current_record, (id, _, scans) in zip(receipt["candidates"], plans, strict=True):
                initial_bytes = disk.filled
                sidecar, timing, verification = encode_candidate(
                    args, candidate_jls, profile, ids, components, paths, scans, verify_budget, disk)
                wire = sidecar["codestream"]
                rank = (wire["bytes"], len(scans), id)
                current_record.update(
                    status="passed", timings=timing, stagingBytes=disk.filled - initial_bytes, **verification,
                    codestream=wire, reconstruction=sidecar["reconstruction"], scans=sidecar["codec"]["scans"],
                    components={key: {field: record[field] for field in (
                        "nearLimit", "actualNear", "physicalErrorBound", "originalComparison", "reconstruction")}
                        for key, record in sidecar["components"].items()},
                )
                if winner is None or rank < winner[0]:
                    candidate_jls.replace(staged_jls)
                    winner = (rank, sidecar)
                else:
                    candidate_jls.unlink()
                current_record = None
            rank, sidecar = winner
            write_json(staged_sidecar, sidecar, disk)
            _, sidecar_raw = read_document(staged_sidecar, args, SCHEMA)
            inputs["winnerPlanId"] = rank[2]
            receipt["winner"] = {"id": rank[2], "codestream": sidecar["codestream"],
                                 "sidecar": {"bytes": len(sidecar_raw), "sha256": hashlib.sha256(sidecar_raw).hexdigest()}}
            receipt["stagingBytes"] = disk.filled
            receipt["comparisonMs"] = (perf_counter() - start) * 1000
            require(len(json.dumps(receipt, indent=2).encode()) <= COMPARISON_LIMIT,
                    "comparison receipt exceeds the metadata limit")
        receipt["status"] = "passed"
    except (ValueError, OSError, KeyError, TypeError, KeyboardInterrupt) as failure:
        status = "cancelled" if isinstance(failure, KeyboardInterrupt) else "failed"
        message = (str(failure) or "comparison cancelled")[:512]
        if current_record is not None:
            current_record.update(status=status, error=message)
        receipt.pop("winner", None)
        receipt.update(status=status, error=message, stagingBytes=disk.filled,
                       comparisonMs=(perf_counter() - start) * 1000)
        if len(json.dumps(receipt, indent=2).encode()) > COMPARISON_LIMIT:
            receipt["candidates"] = [{field: row[field] for field in ("id", "strategy", "status")}
                                     for row in receipt["candidates"]]
            receipt["candidateDetailsOmitted"] = "comparison metadata limit"
    return receipt


def read_sidecar(args):
    sidecar, raw = read_document(args.sidecar, args, SCHEMA)
    checksum = hashlib.sha256(raw).hexdigest()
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
    encoder, decoder, comparison = (commands.add_parser(name) for name in ("encode", "restore", "compare"))
    for command in (encoder, decoder, comparison):
        add_exchange_limits(command)
    for command in (encoder, comparison):
        command.add_argument("--cli", type=Path, required=True, help="MoonJLS Native CLI")
        command.add_argument("--request", type=Path, required=True)
    encoder.set_defaults(execute=encode)
    comparison.set_defaults(execute=compare)
    decoder.add_argument("--original", action="append", default=[], metavar="ID=PATH")
    decoder.add_argument("--out", type=Path, required=True)
    decoder.add_argument("--report", type=Path, required=True)
    decoder.set_defaults(execute=restore)
    args = parser.parse_args()
    receipt = args.execute(args)
    print(json.dumps(receipt, indent=2))
    if args.operation == "compare" and receipt["status"] != "passed":
        raise SystemExit(130 if receipt["status"] == "cancelled" else 1)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError) as failure:
        raise SystemExit(str(failure))
