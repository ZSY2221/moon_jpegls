"""Focused host regressions for raw rows and publication before Native integration."""

from argparse import Namespace
from contextlib import contextmanager
from decimal import Decimal
import errno
from hashlib import sha256
from io import BufferedReader, BytesIO
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import MagicMock, patch

import exchange
import multiplane


class ExchangeHostTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name).resolve()
        self.first = self.path / "image.jls"
        self.last = self.path / "image.raster.json"
        self.limits = Namespace(max_file_bytes=1024, max_staging_bytes=1024, max_pixels=10)

    def test_canonical_row_bytes_preserve_source_identity_and_range(self):
        profile = exchange.Profile(2, 1, 12, 4095)
        canonical = bytes.fromhex("0100ff0f")
        for fmt, data in (("raw-u16le", canonical),
                          ("raw-u16be", bytes.fromhex("00010fff")),
                          ("pgm", b"P5\n2 1\n4095\n" + bytes.fromhex("00010fff"))):
            with self.subTest(fmt=fmt):
                with BufferedReader(BytesIO(data)) as stream:
                    reader = exchange.RasterReader(stream, len(data), fmt, profile, self.limits)
                    self.assertEqual(list(reader.rows(u16le=True)), [canonical])
                    self.assertEqual(reader.fingerprint()["sha256"], sha256(data).hexdigest())
        reader = exchange.RasterReader(BytesIO(bytes.fromhex("01000010")), 4, "raw-u16le", profile, self.limits)
        with self.assertRaisesRegex(ValueError, "exceeds MAXVAL"):
            list(reader.rows(u16le=True))

    def read_rows(self, data, fmt, profile):
        original = self.path / fmt
        original.write_bytes(data)
        with exchange.regular_reader(original, self.limits.max_file_bytes) as (file, size):
            source = exchange.RasterReader(file, size, fmt, profile, self.limits)
            rows = [list(row) for row in source.rows()]
            expected = {"bytes": len(data), "sha256": sha256(data).hexdigest()}
            for field, value in expected.items():
                self.assertEqual(source.fingerprint()[field], value)
        return rows

    def test_pgm_header_and_first_raster_byte(self):
        # A real CRLF header and a valid first sample equal to LF.
        self.assertEqual(self.read_rows(b"P5\r\n# comment\r\n3 1\r\n255\r\n\x0a\xff\x20", "pgm", None),
                         [[10, 255, 32]])
        # The CR delimiter is followed by a raster LF, with no CRLF header.
        self.assertEqual(self.read_rows(b"P5\n3 1\n255\r\x0a\xff\x20", "pgm", None), [[10, 255, 32]])

    def test_u16_input_layouts(self):
        profile = exchange.Profile(2, 1, 16, 65535)
        for fmt, payload in (
            ("pgm", b"P5\n2 1\n65535\n\x81\x25\x00\x99"),
            ("raw-u16be", b"\x81\x25\x00\x99"),
            ("raw-u16le", b"\x25\x81\x99\x00"),
        ):
            with self.subTest(fmt=fmt):
                self.assertEqual(self.read_rows(payload, fmt, profile), [[33061, 153]])

    def test_invalid_sample_is_rejected(self):
        profile = exchange.Profile(2, 1, 12, 4095)
        with self.assertRaisesRegex(ValueError, "sample exceeds MAXVAL"):
            self.read_rows(b"\x14\x00\xff\xff", "raw-u16le", profile)

    def test_native_raw_storage_width_controls_range_check(self):
        full = exchange.Profile(2, 1, 16, 65535)
        for fmt in ("raw-u16le", "raw-u16be"):
            with self.subTest(fmt=fmt):
                self.assertEqual(self.read_rows(b"\0\0\xff\xff", fmt, full), [[0, 65535]])
                narrowed = exchange.Profile(2, 1, 8, 255)
                with self.assertRaisesRegex(ValueError, "sample exceeds MAXVAL"):
                    self.read_rows(b"\0\0\xff\xff", fmt, narrowed)
        with self.assertRaisesRegex(ValueError, "sample exceeds MAXVAL"):
            self.read_rows(b"P5\n2 1\n254\n\0\xff", "pgm", None)

    def test_compare_row_batch_marker_is_confined_to_decoder_children(self):
        marker = exchange.COMPARE_ROW_BATCH_ENV
        child = MagicMock()
        child.wait.return_value = 0
        child.__enter__.return_value = child
        with patch.dict(os.environ, {marker: "inherited"}), patch.object(exchange.subprocess, "Popen", return_value=child) as proc:
            for verb, enabled, value in (("decode-multi", False, None), ("decode-multi", True, "1"),
                                         ("budget", True, "inherited")):
                with self.subTest(verb=verb, enabled=enabled):
                    args = Namespace(consumer=Path(__file__), timeout_seconds=20, batch_decoded_rows=enabled)
                    with exchange.consumer_output(args, verb):
                        pass
                    environment = proc.call_args.kwargs["env"]
                    self.assertEqual((environment if environment is not None else os.environ).get(marker), value)

    def test_staging_quota_is_checked_before_a_write(self):
        self.limits.max_staging_bytes = 4
        disk = exchange.StageBudget(self.limits)
        output = self.path / "tmp"
        with output.open("xb") as file:
            disk.write(file, b"abcd", 0)
            with self.assertRaisesRegex(ValueError, "staging byte limit"):
                disk.write(file, b"e", 4)
        self.assertEqual(output.read_bytes(), b"abcd")

    def test_component_budget_results_are_local_to_each_job_and_component(self):
        profile = exchange.Profile(2, 1, 8, 255)

        def reply(args, selected_profile, physical, observed=None):
            scale = abs(Decimal(physical["scale"]))
            return 2, str(2 * scale), None if observed is None else str(observed * scale)

        first = {11: {"calibration": {"scale": "-0.25"}}, 19: {"calibration": {"scale": "0.125"}}}
        second = {11: {"calibration": {"scale": "-0.5"}}}
        with patch.object(multiplane, "budget", side_effect=reply) as tool:
            limits, verify = multiplane.component_budgets(self.limits, profile, first)
            self.assertEqual(limits, {11: 2, 19: 2})
            self.assertEqual(verify(11, 2, 1)["originalComparison"]["maxPhysicalError"], "0.25")
            self.assertEqual(verify(19, 2, 1)["originalComparison"]["maxPhysicalError"], "0.125")
            self.assertEqual(verify(11, 2, 1)["physicalErrorBound"], "0.50")
            self.assertEqual(verify(11, 2, None)["originalComparison"]["status"], "not_run")
            self.assertEqual(tool.call_count, 4)
            _, next_verify = multiplane.component_budgets(self.limits, profile, second)
            self.assertEqual(next_verify(11, 2, 1)["originalComparison"]["maxPhysicalError"], "0.5")
            self.assertEqual(tool.call_count, 6)

    def publish_pair(self):
        with exchange.stage_pair(self.first, self.last) as (staged_first, staged_last):
            staged_first.write_bytes(b"stream")
            staged_last.write_bytes(b"report")

    def test_partial_staging_write_leaves_no_final_files(self):
        with self.assertRaisesRegex(OSError, "write interrupted"):
            with exchange.stage_pair(self.first, self.last) as (staged_first, staged_last):
                staged_first.write_bytes(b"staged")
                staged_last.write_bytes(b"pre")
                raise OSError("write interrupted")
        self.assertFalse(self.first.exists())
        self.assertFalse(self.last.exists())
        self.assertEqual(list(self.path.iterdir()), [])
        self.publish_pair()
        self.assertEqual(self.first.read_bytes(), b"stream")
        self.assertEqual(self.last.read_bytes(), b"report")

    def test_target_created_between_check_and_commit(self):
        link = Path.hardlink_to

        def take_target(target, source):
            if target == self.last:
                self.assertEqual(self.first.read_bytes(), b"stream")
                self.last.write_bytes(b"belongs to another run")
            return link(target, source)

        with patch.object(Path, "hardlink_to", take_target):
            with self.assertRaises(FileExistsError):
                self.publish_pair()
        self.assertFalse(self.first.exists())
        self.assertEqual(self.last.read_bytes(), b"belongs to another run")
        with self.assertRaisesRegex(ValueError, "choose a new output path"):
            self.publish_pair()
        self.last.unlink()
        self.publish_pair()
        self.assertEqual(self.first.read_bytes(), b"stream")
        self.assertEqual(self.last.read_bytes(), b"report")


class NativeComparisonHostTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name).resolve()
        self.args = Namespace(operation="compare", cli=root / "cli", consumer=root / "consumer",
                              request=root / "request.json", jls=root / "winner.jls", sidecar=root / "winner.json",
                              max_file_bytes=4096, max_staging_bytes=4096, max_pixels=4, timeout_seconds=1)
        self.ids = [11, 4]
        self.originals = {11: b"\x01\x00\x02\x00", 4: b"\x00\x0a\x00\x14"}
        physical = {"source": "user_declared", "scale": "1", "offset": "0", "epsilon": "0", "unit": "count"}
        sources = root / "inputs"
        sources.mkdir()
        components = {}
        for id in self.ids:
            name = f"c{id}.raw"
            components[str(id)] = {
                "name": f"Plane {id}", "path": f"inputs/{name}",
                "format": "raw-u16le" if id == 11 else "raw-u16be", "calibration": physical,
            }
            (sources / name).write_bytes(self.originals[id])
        geometry = {"width": 2, "height": 1, "bits": 16, "maxval": 65535, "sofOrder": self.ids}
        original = {"schema": multiplane.REQUEST, **geometry, "components": components,
                    "scans": [{"componentIds": [id], "interleave": 0} for id in self.ids]}
        self.raw = json.dumps(original, separators=(",", ":")).encode()
        self.args.request.write_bytes(self.raw)
        self.plans = {"schema": multiplane.PLAN, **geometry, "plans": [
            {"id": "separate", "strategy": "independent", "scans": [self.plan_scan([id], 0) for id in self.ids]},
            {"id": "line", "strategy": "line", "scans": [self.plan_scan(self.ids, 1)]},
            {"id": "sample", "strategy": "sample", "scans": [self.plan_scan(self.ids, 2)]},
        ]}
        for plan in self.plans["plans"]:
            plan["components"] = [{"id": id, "nearLimit": 0, "actualNear": 0, "physicalErrorBound": "0"}
                                  for id in self.ids]
        self.trials = []

    def plan_scan(self, ids, interleave):
        return {"componentIds": ids, "interleave": interleave, "near": 0, "pointTransform": 0,
                "limitingComponentIds": ids}

    @contextmanager
    def plan_reply(self, args, verb, staged_request):
        self.assertEqual((args.consumer, verb), (self.args.cli, "plan-raster-scans"))
        self.assertEqual(staged_request.read_bytes(), self.raw)
        # Neither planner execution nor trial encoding may reread the caller's request.
        self.args.request.write_text("{}")
        yield BytesIO(json.dumps(self.plans).encode())

    def encode_fixture(self, args, target, profile, ids, components, paths, scans, verify_budget, disk, frozen=None):
        self.assertFalse(args.jls.exists())
        self.assertFalse(args.sidecar.exists())
        self.assertEqual(paths[11].read_bytes(), self.originals[11])
        self.assertEqual(paths[4].read_bytes(), b"\x0a\x00\x14\x00")
        first = scans[0]["interleave"]
        self.trials.append(first)
        if first == 0:
            (args.request.parent / "inputs" / "c11.raw").write_bytes(b"\x20\x00\x21\x00")
        # Line and sample tie. Their plan IDs decide the winner after scan count.
        wire = bytes([first]) * (100 if first == 0 else 60)
        with target.open("xb") as file, disk.measure("candidateJlsWrittenBytes"):
            disk.write(file, wire, 0)
        summary = {"bytes": len(wire), "sha256": sha256(wire).hexdigest()}
        records = {id: {**record, **verify_budget(id, 0, 0), "reconstruction": summary}
                   for id, record in components.items()}
        return {"schema": multiplane.SCHEMA, "codec": {"scans": scans}, "components": records,
                "codestream": summary, "reconstruction": summary}, {"encodeMs": 1, "verifyMs": 2, "totalMs": 3}, {}

    def compare(self):
        with patch.object(multiplane, "budget", return_value=(0, "0", None)), \
             patch.object(multiplane, "consumer_output", self.plan_reply), \
             patch.object(multiplane, "encode_candidate", self.encode_fixture):
            receipt = multiplane.compare(self.args)
        self.assertEqual(list(self.args.jls.parent.glob(".moonjls-exchange-*")), [])
        return receipt

    def test_candidate_comparison_freezes_sources_and_publishes_only_the_winner(self):
        receipt = self.compare()
        self.assertEqual(receipt["status"], "passed")
        self.assertEqual(self.trials, [0, 1, 2])
        self.assertEqual(receipt["requestSha256"], sha256(self.raw).hexdigest())
        self.assertEqual(receipt["sourceStagedBytes"], 8)
        self.assertEqual(receipt["originals"][11]["sha256"], sha256(self.originals[11]).hexdigest())
        self.assertEqual(receipt["winner"]["id"], "line")
        raw_sidecar = self.args.sidecar.read_bytes()
        self.assertEqual(receipt["winner"]["sidecar"]["sha256"], sha256(raw_sidecar).hexdigest())
        self.assertEqual(self.args.jls.read_bytes(), b"\x01" * 60)
        self.assertEqual(receipt["stagingBytes"], len(self.raw) + 8 + 100 + 60 + 60 + len(raw_sidecar))
        ledger = receipt["writeLedger"]
        self.assertEqual(ledger, {"inputSnapshotWrittenBytes": 8, "candidateJlsWrittenBytes": 220,
                                  "canonicalWrittenBytes": 0, "metadataWrittenBytes": len(self.raw) + len(raw_sidecar),
                                  "cumulativeWrittenBytes": receipt["stagingBytes"]})
        self.assertEqual([row["status"] for row in receipt["candidates"]], ["passed"] * 3)

    def test_cumulative_quota_cleans_up_a_verified_provisional_winner(self):
        self.args.max_staging_bytes = len(self.raw) + 8 + 100 + 60 - 1
        receipt = self.compare()
        self.assertEqual(receipt["status"], "failed")
        self.assertIn("staging byte limit", receipt["error"])
        self.assertEqual(receipt["errorKind"], "quota_exceeded")
        self.assertEqual(receipt["candidates"][2]["notRunReason"], "quota_exceeded")
        self.assertEqual([row["status"] for row in receipt["candidates"]], ["passed", "failed", "not_run"])
        self.assertNotIn("winner", receipt)
        self.assertFalse(self.args.jls.exists())
        self.assertFalse(self.args.sidecar.exists())

    def test_native_plan_disagreement_stops_before_any_trial(self):
        self.plans["plans"][1]["scans"][0]["near"] = 1
        receipt = self.compare()
        self.assertEqual(receipt["status"], "failed")
        self.assertIn("exact v2 scan limits", receipt["error"])
        self.assertEqual(self.trials, [])
        self.assertFalse(self.args.jls.exists())
        self.assertFalse(self.args.sidecar.exists())

    def test_preflight_refuses_only_known_required_writes(self):
        self.args.max_staging_bytes = len(self.raw) + 8 - 1
        receipt = self.compare()
        self.assertEqual(receipt["errorKind"], "quota_exceeded")
        self.assertEqual(receipt["resourcePreflight"]["knownWriteLowerBoundBytes"], len(self.raw) + 8)
        self.assertIsNone(receipt["resourcePreflight"]["candidateJlsBytes"])
        self.assertEqual(receipt["writeLedger"]["inputSnapshotWrittenBytes"], 0)
        self.assertEqual(receipt["writeLedger"]["cumulativeWrittenBytes"], len(self.raw))
        self.assertEqual([row["status"] for row in receipt["candidates"]], ["not_run"] * 3)
        self.assertEqual(self.trials, [])

    def test_write_failures_report_distinct_reasons_and_rollback(self):
        for error, kind in ((OSError(errno.ENOSPC, "filesystem full"), "enospc"),
                            (exchange.StagingWriteError("short_write", "short staged write", partial_bytes=1),
                             "short_write"), (KeyboardInterrupt(), "cancelled")):
            with self.subTest(kind=kind), patch.object(multiplane, "snapshot_sources", side_effect=error):
                self.args.request.write_bytes(self.raw)
                receipt = self.compare()
                self.assertEqual(receipt["errorKind"], kind)
                self.assertEqual([row["notRunReason"] for row in receipt["candidates"]], [kind] * 3)
                self.assertFalse(self.args.jls.exists())
                self.assertFalse(self.args.sidecar.exists())
                if kind == "short_write":
                    self.assertEqual(receipt["partialFailedWriteBytes"], 1)
        self.args.request.write_bytes(self.raw)
        self.args.jls.write_bytes(b"existing")
        self.assertEqual(self.compare()["errorKind"], "output_conflict")
        self.assertEqual(self.args.jls.read_bytes(), b"existing")


if __name__ == "__main__":
    unittest.main()
