"""Focused host regressions for raw rows and publication before Native integration."""

from argparse import Namespace
from decimal import Decimal
from hashlib import sha256
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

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


if __name__ == "__main__":
    unittest.main()
