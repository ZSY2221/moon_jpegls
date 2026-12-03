"""Checks for hashing decoded planes without staging a canonical file."""

from contextlib import contextmanager
from hashlib import sha256
from io import BytesIO
import json
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import multiplane
from exchange import Profile


def scan(ids, interleave=0):
    return {"componentIds": ids, "interleave": interleave, "near": 0, "pointTransform": 0}


def header(scan_record):
    return b"S" + json.dumps(scan_record).encode() + b"\n"


def row(id, y, sample):
    return b"R" + bytes([id]) + y.to_bytes(2, "little") + sample.to_bytes(2, "little")


class OrderedHashTests(unittest.TestCase):
    def test_scope_and_reconstruction_identity(self):
        for ids, bits in (([11, 4], 8), ([11, 4, 19], 12), ([11, 4, 19, 8], 16)):
            with self.subTest(ids=ids, bits=bits):
                scans = [scan([id]) for id in ids]
                self.assertTrue(multiplane.scans_in_sof_order(ids, scans))
                self.assertFalse(multiplane.scans_in_sof_order(ids, list(reversed(scans))))
                for interleave in (1, 2):
                    self.assertFalse(multiplane.scans_in_sof_order(ids, [scan(ids, interleave)]))
                    if len(ids) > 2:
                        self.assertFalse(multiplane.scans_in_sof_order(ids, [scan(ids[:2], interleave), *scans[2:]]))
                proof = b"".join(header(s) + row(id, 0, id) + row(id, 1, id+1)
                                 for id, s in zip(ids, scans, strict=True))
                _, hashes, combined, errors = self.decode(ids, scans, proof, bits=bits)
                canonical_planes = {id: bytes([id, 0, id+1, 0]) for id in ids}
                expected = b"".join(canonical_planes.values())
                self.assertEqual(combined, {"bytes": len(expected), "sha256": sha256(expected).hexdigest()})
                self.assertEqual(hashes, {id: {"bytes": 4, "sha256": sha256(plane).hexdigest()}
                                          for id, plane in canonical_planes.items()})
                self.assertEqual(errors, dict.fromkeys(ids, 0))

    def test_corruption_or_child_failure_cannot_accept_a_digest(self):
        ids = [11, 4]
        scans = [scan([id]) for id in ids]
        start, next_scan = map(header, scans)
        first, second = row(11, 0, 11), row(11, 1, 12)
        third, last = row(4, 0, 4), row(4, 1, 5)
        good = start + first + second + next_scan + third + last
        bad_rows = {
            "missing": good[:-len(last)], "duplicate": start + first + first,
            "unknown": start + row(99, 0, 11), "short": good[:-1], "extra": good + last,
            "out of order": start + second, "plane arrives early": start + next_scan + third,
            "trailing": good + b"X", "extra scan": good + start,
        }
        for case, data in bad_rows.items():
            with self.subTest(case=case), self.assertRaises(ValueError):
                self.decode(ids, scans, data)
        with self.assertRaisesRegex(ValueError, "child rejected trailing input"):
            self.decode(ids, scans, good, late_failure=True)

    def test_exact_ordered_plane_checks_the_last_sample(self):
        ids = [11, 4]
        near = {**scan([11]), "near": 2}
        lossless = scan([4])
        initial = header(near) + row(11, 0, 13) + row(11, 1, 11) + header(lossless) + row(4, 0, 4)
        good = initial + row(4, 1, 5)
        _, _, _, errors = self.decode(ids, [near, lossless], good, exact_ids={4})
        self.assertEqual(errors, {11: 2, 4: 0})
        with self.assertRaisesRegex(ValueError, "component 4 row 1 exceeds NEAR"):
            self.decode(ids, [near, lossless], initial + row(4, 1, 6), exact_ids={4})

    def test_packed_positive_near_rejects_a_late_excess_after_reaching_near(self):
        ids = [11, 4]
        near = {**scan([11]), "near": 2}
        lossless = scan([4])
        start = header(near) + row(11, 0, 13)
        with self.assertRaisesRegex(ValueError, "component 11 row 1 exceeds NEAR"):
            self.decode(ids, [near, lossless], start + row(11, 1, 15), packed=True, exact_ids={4})

    def decode(self, ids, scans, data, *, bits=8, late_failure=False, exact_ids=frozenset(), packed=False):
        @contextmanager
        def output(*unused):
            yield BytesIO(data)
            if late_failure:
                raise ValueError("child rejected trailing input")

        args = SimpleNamespace(chunk_bytes=1, max_pixels=32, max_metadata_bytes=4096)
        profile = Profile(1, 2, bits, (1 << bits) - 1)
        originals = {id: iter((row(id, 0, id)[4:], row(id, 1, id+1)[4:])) if packed or id in exact_ids
                     else iter(([id], [id+1])) for id in ids}
        reducer = multiplane.PackedRowError(1) if packed else None
        with patch.object(multiplane, "consumer_output", output):
            return multiplane.decode(args, None, None, None, profile, ids, scans, originals,
                                     exact_ids=exact_ids, row_error=reducer)


if __name__ == "__main__":
    unittest.main()
