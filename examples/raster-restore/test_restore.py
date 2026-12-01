import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import restore


class RestoreOutputTests(unittest.TestCase):
    def setUp(self):
        working = tempfile.TemporaryDirectory()
        self.addCleanup(working.cleanup)
        self.root = Path(working.name).resolve()
        self.out = self.root / "raw-dir" / "result.u16le"
        self.report = self.root / "report-dir" / "result.json"
        self.out.parent.mkdir()
        self.report.parent.mkdir()

        self.reconstruction = b"\x05\x00\x08\x00"
        original = b"\x04\x00\x08\x00"
        codestream = b"test input"
        sidecar = {
            "schema": restore.SCHEMA,
            "raster": {"width": 2, "height": 1, "components": 1, "dtype": "uint16",
                       "layout": "row-major", "byteOrder": "little"},
            "codec": {"bits": 8, "maxval": 255, "near": 2, "pointTransform": 0,
                      "mappingSelector": 0},
            "calibration": {"scale": "-0.25", "offset": "12.5", "epsilon": "0.74999999999999",
                            "unit": "count", "source": "user_declared"},
            "original": {"bytes": len(original), "sha256": restore.sha(original),
                         "format": "raw-u16le", "byteOrder": "little", "sampleBytes": 2},
            "codestream": {"bytes": len(codestream), "sha256": restore.sha(codestream)},
            "reconstruction": {"bytes": len(self.reconstruction),
                               "sha256": restore.sha(self.reconstruction)},
        }
        self.jls = self.root / "input.jls"
        self.sidecar = self.root / "input.json"
        self.original = self.root / "original.raw"
        self.jls.write_bytes(codestream)
        self.sidecar.write_text(json.dumps(sidecar), encoding="utf-8")
        self.original.write_bytes(original)

    def consumer(self, args, **kwargs):
        Path(args[3]).write_bytes(self.reconstruction)
        return subprocess.CompletedProcess(args, 0, stdout="0.5\n", stderr="")

    def run_restore(self, include_original=True):
        args = ["restore.py", "--consumer", str(self.root / "consumer"),
                "--jls", str(self.jls), "--sidecar", str(self.sidecar),
                "--out", str(self.out), "--report", str(self.report)]
        if include_original:
            args.extend(("--original", str(self.original)))
        with patch.object(sys, "argv", args), patch.object(
            restore.subprocess, "run", side_effect=self.consumer,
        ):
            restore.main()

    def assert_no_staging(self):
        for parent in (self.out.parent, self.report.parent):
            self.assertEqual(list(parent.glob(".moonjls-restore-*")), [])

    def assert_clean_retry(self):
        self.assertFalse(self.out.exists())
        self.assertFalse(self.report.exists())
        self.assert_no_staging()
        self.run_restore()
        self.assertEqual(self.out.read_bytes(), self.reconstruction)
        self.assertEqual(json.loads(self.report.read_bytes())["status"], "passed")
        self.assert_no_staging()

    def test_missing_report_parent_fails_before_decoding_and_allows_retry(self):
        self.report.parent.rmdir()
        with patch.object(self, "consumer") as consumer:
            with self.assertRaises(FileNotFoundError):
                self.run_restore()
            consumer.assert_not_called()
        self.report.parent.mkdir()
        self.assert_clean_retry()

    def test_failed_report_publication_rolls_back_raw(self):
        link = Path.hardlink_to

        def deny_report(path, staged):
            if path == self.report:
                self.assertEqual(self.out.read_bytes(), self.reconstruction)
                raise PermissionError("report publication denied")
            return link(path, staged)

        with patch.object(Path, "hardlink_to", deny_report):
            with self.assertRaisesRegex(PermissionError, "report publication denied"):
                self.run_restore()
        self.assert_clean_retry()

    def test_report_serialization_fails_before_publication(self):
        with patch.object(restore.json, "dumps", side_effect=TypeError("cannot serialize report")):
            with self.assertRaisesRegex(TypeError, "cannot serialize report"):
                self.run_restore()
        self.assert_clean_retry()

    def test_raw_write_interruption(self):
        write_bytes = Path.write_bytes

        def interrupt_raw(path, data):
            if path.name == "raster":
                write_bytes(path, data[:1])
                raise OSError("raw write interrupted")
            return write_bytes(path, data)

        with patch.object(Path, "write_bytes", interrupt_raw):
            with self.assertRaisesRegex(OSError, "raw write interrupted"):
                self.run_restore()
        self.assert_clean_retry()

    def test_report_write_interruption(self):
        write_text = Path.write_text

        def interrupt_report(path, data, **kwargs):
            if path.name == "report":
                write_text(path, data[:1], **kwargs)
                raise OSError("report write interrupted")
            return write_text(path, data, **kwargs)

        with patch.object(Path, "write_text", interrupt_report):
            with self.assertRaisesRegex(OSError, "report write interrupted"):
                self.run_restore()
        self.assert_clean_retry()

    def test_existing_files_are_protected(self):
        for target, other in ((self.out, self.report), (self.report, self.out)):
            with self.subTest(target=target.name):
                target.write_bytes(b"preserve me")
                with self.assertRaisesRegex(ValueError, "already exists"):
                    self.run_restore()
                self.assertEqual(target.read_bytes(), b"preserve me")
                self.assertFalse(other.exists())
                self.assert_no_staging()
                target.unlink()
        self.assert_clean_retry()

    def test_targets_taken_after_preflight_are_protected(self):
        link = Path.hardlink_to

        for target, other in ((self.out, self.report), (self.report, self.out)):
            with self.subTest(target=target.name):
                def take_target(path, staged):
                    if path == target:
                        path.write_bytes(b"concurrent output")
                    return link(path, staged)

                with patch.object(Path, "hardlink_to", take_target):
                    with self.assertRaises(FileExistsError):
                        self.run_restore()
                self.assertEqual(target.read_bytes(), b"concurrent output")
                self.assertFalse(other.exists())
                self.assert_no_staging()
                target.unlink()
        self.assert_clean_retry()

    def test_rollback_preserves_replacement_raw(self):
        link = Path.hardlink_to

        def fail_after_replacement(path, staged):
            if path == self.report:
                self.out.unlink()
                self.out.write_bytes(b"replacement")
                raise PermissionError("report publication denied")
            return link(path, staged)

        with patch.object(Path, "hardlink_to", fail_after_replacement):
            with self.assertRaises(PermissionError):
                self.run_restore()
        self.assertEqual(self.out.read_bytes(), b"replacement")
        self.assertFalse(self.report.exists())
        self.assert_no_staging()

    def test_success_without_original_commits_report_last(self):
        link = Path.hardlink_to

        def check_order(path, staged):
            if path == self.report:
                self.assertEqual(self.out.read_bytes(), self.reconstruction)
            return link(path, staged)

        with patch.object(Path, "hardlink_to", check_order):
            self.run_restore(include_original=False)
        report = json.loads(self.report.read_bytes())
        self.assertEqual(report["reconstructionSha256"], restore.sha(self.reconstruction))
        self.assertEqual(report["originalComparison"], {
            "status": "not_run", "verifiedSamples": 0, "maxSampleError": None,
        })
        self.assert_no_staging()


if __name__ == "__main__":
    unittest.main()
