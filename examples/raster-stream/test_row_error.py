"""Strict integer row error checks against the frozen scalar definition."""

from argparse import Namespace
from array import array
from hashlib import sha256
from io import BytesIO
from struct import pack
import unittest

from exchange import Profile, StageBudget, compare_rows, max_abs_error
from multiplane import PackedRowError


class RowErrorTests(unittest.TestCase):
    def test_packed_row_preserves_the_measured_maximum_and_late_outliers(self):
        for width in (1, 2, 257, 4096, 65535):
            check = PackedRowError(width)
            for previous in (0, 1, 2, 255, 65534, 65535):
                original = [65535 if slot % 2 else 0 for slot in range(width)]
                for magnitude in (max(0, previous - 1), previous, min(65535, previous + 1)):
                    output = [sample - previous if sample else previous for sample in original]
                    output[-1] = 65535 - magnitude if original[-1] else magnitude
                    expected = max(previous, max(abs(a-b) for a, b in zip(original, output, strict=True)))
                    with self.subTest(width=width, previous=previous, magnitude=magnitude):
                        self.assertEqual(check.extend(pack(f"<{width}H", *original),
                                                      pack(f"<{width}H", *output), previous), expected)
                        self.assertEqual(check.extend(pack(f"<{width}H", *output),
                                                      pack(f"<{width}H", *original), previous), expected)
        with self.assertRaisesRegex(ValueError, "mismatched canonical row widths"):
            PackedRowError(2).extend(b"\0\0", b"\0\0", 0)

    def test_unsigned_extremes_in_both_directions(self):
        low, high = array("H", [0]), array("H", [65535])
        self.assertEqual(max_abs_error(low, high), 65535)
        self.assertEqual(max_abs_error(high, low), 65535)

    def test_first_middle_and_last_maxima_at_supported_widths(self):
        for width in (1, 5, 4096, 65535):
            expected = array("H", [29000]) * width
            for at in sorted({0, width // 2, width - 1}):
                with self.subTest(width=width, at=at):
                    reconstructed = array("H", [28999]) * width
                    reconstructed[at] = 29255 if at % 2 else 28745
                    frozen = max(abs(a - b) for a, b in zip(expected, reconstructed, strict=True))
                    self.assertEqual(frozen, 255)
                    self.assertEqual(max_abs_error(expected, reconstructed), frozen)

    def test_rejects_empty_and_mismatched_widths_in_both_directions(self):
        for first, second in (([], []), ([7], []), ([7], [7, 8]), ([7, 8], [7])):
            with self.subTest(first=first, second=second):
                with self.assertRaisesRegex(ValueError, "nonempty and have equal widths"):
                    max_abs_error(array("H", first), array("H", second))

    def test_exact_near_thresholds_and_late_excess_before_write(self):
        for near, maxval in ((0, 255), (1, 15), (3, 4095), (255, 65535)):
            profile = Profile(3, 1, max(2, maxval.bit_length()), maxval)
            samples = array("H", [0, maxval, 0])
            for last_error in (near, near + 1):
                with self.subTest(near=near, maxval=maxval, last_error=last_error):
                    raw = pack("<3H", near, maxval - near, last_error)
                    recovered = BytesIO()
                    disk = StageBudget(Namespace(max_file_bytes=6, max_staging_bytes=6))
                    if last_error > near:
                        with self.assertRaisesRegex(ValueError, "compression error exceeds NEAR on row 0"):
                            compare_rows(BytesIO(raw), profile, near, original=iter([samples]), sink=recovered, disk=disk)
                        self.assertEqual(recovered.getvalue(), b"")
                        self.assertEqual(disk.filled, 0)
                    else:
                        fingerprint, comparison = compare_rows(
                            BytesIO(raw), profile, near, original=iter([samples]), sink=recovered, disk=disk)
                        self.assertEqual(comparison,
                                         {"status": "passed", "verifiedSamples": 3, "maxSampleError": near})
                        self.assertEqual(fingerprint, {"bytes": 6, "sha256": sha256(raw).hexdigest()})
                        self.assertEqual(recovered.getvalue(), raw)

    def test_row_geometry_strict_termination_and_omitted_original(self):
        profile = Profile(2, 1, 16, 65535)
        raw = pack("<2H", 13, 65535)
        row = array("H", [13, 65535])
        for incomplete in ([], [row[:1]], [row + array("H", [4])]):
            with self.subTest(incomplete=incomplete):
                with self.assertRaisesRegex(ValueError, "missing original row"):
                    compare_rows(BytesIO(raw), profile, 0, original=iter(incomplete))
        with self.assertRaisesRegex(ValueError, "unexpected original raster rows"):
            compare_rows(BytesIO(raw), profile, 0, original=iter([row, row]))
        with self.assertRaisesRegex(ValueError, "did not deliver a complete row"):
            compare_rows(BytesIO(raw[:-1]), profile, 0)
        with self.assertRaisesRegex(ValueError, "unexpected extra Native reconstruction bytes"):
            compare_rows(BytesIO(raw + b"\x00"), profile, 0)
        _, observed = compare_rows(BytesIO(raw), profile, 255, original=iter([array("H", [11, 65534])]))
        self.assertEqual(observed, {"status": "passed", "verifiedSamples": 2, "maxSampleError": 2})
        self.assertEqual(compare_rows(BytesIO(raw), profile, 0)[1],
                         {"status": "not_run", "verifiedSamples": 0, "maxSampleError": None})


if __name__ == "__main__":
    unittest.main()
