"""Exercise G3 with real normalized files and a controlled Native row stream."""

from argparse import Namespace
from contextlib import contextmanager
from dataclasses import replace
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
from struct import pack
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import exchange
import multiplane


def fingerprint(data):
    return {"bytes": len(data), "sha256": sha256(data).hexdigest()}


def physical_budget(_args, _profile, calibration, observed=None):
    # The fixtures use exact integer scale=1, offset=0 and epsilon=0 or 1.
    near = int(calibration["epsilon"])
    return near, str(near), None if observed is None else str(observed)


class CandidateInput:
    def __init__(self, root, bits, count, *, mixed=False, offset=0):
        root.mkdir()
        self.width, self.height = 3, 2
        self.maxval = (1 << bits) - 1
        self.stride = 1 if bits <= 8 else 2
        self.ids = [11, 4, 19, 0][:count]
        self.input = {}
        self.canonical = {}
        components = {}
        formats = ("raw-u16be", "pgm", "raw-u16le", "pgm")
        for slot, id in enumerate(self.ids):
            base = slot * 17 + offset
            samples = [base, 2 + base, self.maxval - base, 8 + base, 3 + base, 7 + base]
            self.canonical[id] = pack("<6H", *samples)
            form = formats[slot]
            if form == "pgm":
                header = f"P5\n# test {id}\n3 2\n{self.maxval}\n".encode()
                payload = bytes(samples) if bits <= 8 else pack(">6H", *samples)
                self.input[id] = header + payload
            else:
                self.input[id] = pack(">6H", *samples) if form == "raw-u16be" else self.canonical[id]
            source = f"source-{id}.plane"
            (root / source).write_bytes(self.input[id])
            components[str(id)] = {"name": f"Original {id}", "path": source, "format": form,
                                   "calibration": {"source": "user_declared", "scale": "1", "offset": "0",
                                                   "epsilon": "1" if mixed and id == self.ids[-1] else "0",
                                                   "unit": "count"}}
        scans = ([{"componentIds": self.ids[:-1], "interleave": 2},
                  {"componentIds": self.ids[-1:], "interleave": 0}] if mixed else
                 [{"componentIds": self.ids, "interleave": 2}])
        self.request = {"schema": multiplane.REQUEST, "width": self.width, "height": self.height,
                        "bits": bits, "maxval": self.maxval, "sofOrder": self.ids, "components": components,
                        "scans": scans}
        self.args = Namespace(operation="encode", cli=root / "cli", consumer=root / "consumer",
                              request=root / "request.json", jls=root / "output.jls", sidecar=root / "output.json",
                              out=root / "restored.raw", report=root / "restore.json", original=[],
                              timeout_seconds=5, chunk_bytes=7, max_file_bytes=16384, max_pixels=100,
                              max_metadata_bytes=16384, max_staging_bytes=16384)
        self.args.request.write_text(json.dumps(self.request), encoding="utf-8")

    def combined(self):
        return b"".join(self.canonical[id] for id in self.ids)


class TaggedChild:
    def __init__(self, fixture, *, tamper=None, alter_rows=lambda rows: rows,
                 alter_scan=lambda scan: scan, tail=b"", exit_code=0):
        self.fixture = fixture
        self.tamper = tamper
        self.alter_rows = alter_rows
        self.alter_scan = alter_scan
        self.tail = tail
        self.exit_code = exit_code
        self.decoded = {}
        self.scans = []
        self.staged = None
        self.decode_started = False

    @staticmethod
    def mutate_plane(path, stride, *, preserve_mtime=True):
        before = path.stat()
        with path.open("r+b") as file:
            file.seek(-stride, os.SEEK_END)
            value = int.from_bytes(file.read(stride), "little")
            file.seek(-stride, os.SEEK_END)
            file.write((value + 1).to_bytes(stride, "little"))
        mtime = before.st_mtime_ns if preserve_mtime else before.st_mtime_ns + 2_000_000_000
        os.utime(path, ns=(before.st_atime_ns, mtime))
        after = path.stat()
        assert (before.st_dev, before.st_ino, before.st_size, mtime) == (
            after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns)

    @contextmanager
    def output(self, _args, verb, path, *_rest):
        if verb == "encode-scans":
            config = json.loads(path.read_bytes())
            self.scans = config["scans"]
            paths = {record["id"]: Path(record["path"]) for record in config["components"]}
            chosen = paths[self.fixture.ids[0]]
            self.staged = chosen
            if self.tamper == "before-encode":
                self.mutate_plane(chosen, self.fixture.stride)
            for id, plane in paths.items():
                data = plane.read_bytes()
                self.decoded[id] = pack("<6H", *data) if self.fixture.stride == 1 else data
            yield BytesIO(b"simulated JLS" + sha256(b"".join(self.decoded.values())).digest())
            if self.tamper == "after-encode":
                self.mutate_plane(chosen, self.fixture.stride)
        elif verb == "decode-multi":
            self.decode_started = True
            payload = bytearray()
            for scan in self.scans:
                # Fields returned by the production tagged consumer. The test asserts
                # only common MAXVAL, rather than reconstructing the default thresholds.
                actual = {**scan, "preset": {"maxval": self.fixture.maxval, "t1": 3, "t2": 7, "t3": 21, "reset": 64}}
                payload.extend(b"S" + json.dumps(self.alter_scan(actual)).encode() + b"\n")
                rows = [(id, y, self.decoded[id][6 * y:6 * (y + 1)])
                        for y in range(self.fixture.height) for id in scan["componentIds"]]
                for id, y, row in self.alter_rows(rows):
                    payload.extend(b"R" + pack("<BH", id, y) + row)
            payload.extend(self.tail)
            if self.exit_code:
                args = Namespace(consumer=Path(sys.executable), timeout_seconds=5)
                script = f"import sys; sys.stdout.buffer.write(bytes.fromhex({payload.hex()!r})); sys.exit({self.exit_code})"
                with exchange.consumer_output(args, "-c", script) as stream:
                    yield stream
            else:
                yield BytesIO(payload)
                if self.tamper == "after-exact-rows":
                    self.mutate_plane(self.staged, self.fixture.stride, preserve_mtime=False)
        else:
            raise AssertionError(f"unexpected child operation {verb}")


class SnapshotProofTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def encode(self, fixture, child):
        with patch.object(multiplane, "budget", physical_budget), \
             patch.object(multiplane, "consumer_output", child.output):
            return multiplane.encode(fixture.args)

    def assert_unpublished(self, fixture):
        self.assertFalse(fixture.args.jls.exists())
        self.assertFalse(fixture.args.sidecar.exists())
        self.assertFalse(list(fixture.args.jls.parent.glob(".moonjls-exchange-*")))

    def test_canonical_frozen_bytes_from_eight_twelve_and_sixteen_bit_sources(self):
        for bits, count in ((8, 2), (12, 3), (16, 4)):
            with self.subTest(bits=bits, count=count):
                source = CandidateInput(self.root / f"p{bits}", bits, count)
                encoded = self.encode(source, TaggedChild(source))
                self.assertEqual(encoded["status"], "passed")
                self.assertEqual(encoded["reconstruction"], fingerprint(source.combined()))
                for id in source.ids:
                    record = encoded["components"][id]
                    self.assertEqual(record["reconstruction"], fingerprint(source.canonical[id]))
                    self.assertEqual(record["original"]["sha256"], fingerprint(source.input[id])["sha256"])
                    self.assertEqual(record["original"]["bytes"], len(source.input[id]))
                    self.assertEqual(record["originalComparison"]["maxSampleError"], 0)
                self.assertEqual(encoded["verification"]["digestMethod"], "frozen_input_lossless_proof")
                self.assertEqual(encoded["verification"]["canonicalWrittenBytes"], 0)
                self.assertEqual(encoded["verification"]["perPlaneDigestMethod"], "decoded_bytes_sha256")
                sidecar = json.loads(source.args.sidecar.read_bytes())
                self.assertNotIn("verification", sidecar)
                self.assertEqual(sidecar["reconstruction"], encoded["reconstruction"])

    def test_tampered_staged_plane_cannot_become_the_new_original(self):
        for timing in ("before-encode", "after-encode"):
            with self.subTest(timing=timing):
                source = CandidateInput(self.root / timing, 16, 2)
                child = TaggedChild(source, tamper=timing)
                with self.assertRaisesRegex(ValueError, r"changed|frozen|exceeds NEAR|lossless"):
                    self.encode(source, child)
                if timing == "before-encode":
                    # The same changed bytes are offered by the child and the staging file.
                    self.assertNotEqual(child.decoded[11], source.canonical[11])
                else:
                    self.assertEqual(child.decoded[11], source.canonical[11])
                self.assert_unpublished(source)

    def test_decoded_digests_are_checked_by_component_id(self):
        source = CandidateInput(self.root / "wrong-binding", 12, 2)
        args = source.args
        document, _, profile, ids, components = multiplane.read_request(args)
        child = TaggedChild(source)
        with patch.object(multiplane, "budget", physical_budget), \
             patch.object(multiplane, "consumer_output", child.output):
            scans, verify_budget = multiplane.choose_scans(args, profile, ids, components, document["scans"], request=True)
            disk = exchange.StageBudget(args)
            work = self.root / "staging"
            work.mkdir()
            paths, frozen = multiplane.snapshot_sources(args, document["components"], profile, components, work, disk)
            self.assertEqual(frozen.planes, {id: fingerprint(source.canonical[id]) for id in ids})
            self.assertEqual(frozen.combined, fingerprint(source.combined()))
            swapped = replace(frozen, planes={11: frozen.planes[4], 4: frozen.planes[11]})
            with self.assertRaisesRegex(ValueError, r"fingerprint|digest|frozen"):
                multiplane.encode_candidate(args, work / "trial.jls", profile, ids, components,
                                            paths, scans, verify_budget, disk, frozen=swapped)
        self.assertTrue(child.decode_started)
        self.assert_unpublished(source)

    def test_late_sample_and_tag_errors_prevent_publication(self):
        changes = {
            "last-sample": lambda rows: [*rows[:-1], (rows[-1][0], rows[-1][1], rows[-1][2][:-2] + b"\x11\x00")],
            "missing-row": lambda rows: rows[:-1],
            "repeat-row": lambda rows: [*rows, rows[-1]],
            "unknown-component": lambda rows: [*rows[:-1], (250, *rows[-1][1:])],
        }
        for label, alter in changes.items():
            with self.subTest(label=label):
                source = CandidateInput(self.root / label, 16, 2)
                with self.assertRaisesRegex(ValueError, r"exceeds NEAR|lossless|row identity|row count"):
                    self.encode(source, TaggedChild(source, alter_rows=alter))
                self.assert_unpublished(source)

    def test_complete_rows_followed_by_nonzero_child_exit_fail(self):
        source = CandidateInput(self.root / "late-exit", 16, 2)
        with self.assertRaisesRegex(ValueError, r"Native .* failed"):
            self.encode(source, TaggedChild(source, exit_code=7))
        self.assert_unpublished(source)

    def test_exact_rows_cannot_override_an_unexpected_actual_sos_or_trailing_record(self):
        source = CandidateInput(self.root / "different-sos", 16, 2)
        with self.assertRaisesRegex(ValueError, r"actual SOS 0 disagrees"):
            self.encode(source, TaggedChild(source, alter_scan=lambda scan: {**scan, "near": 1}))
        self.assert_unpublished(source)

        trailing = CandidateInput(self.root / "trailing-tag", 16, 2)
        with self.assertRaisesRegex(ValueError, r"unexpected Native SOS record"):
            self.encode(trailing, TaggedChild(trailing, tail=b"S{}\n"))
        self.assert_unpublished(trailing)

    def test_boolean_actual_scan_values_cannot_alias_integers(self):
        for label, change in (
            ("near", {"near": False}),
            ("point-transform", {"pointTransform": False}),
            ("component-id", {"componentIds": [11, 4, 19, False]}),
        ):
            with self.subTest(field=label):
                source = CandidateInput(self.root / label, 16, 4)
                child = TaggedChild(source, alter_scan=lambda scan: {**scan, **change})
                with self.assertRaisesRegex(ValueError, r"invalid .*SOS 0 fields"):
                    self.encode(source, child)
                self.assert_unpublished(source)

    def test_snapshot_identity_is_rechecked_after_all_exact_rows(self):
        source = CandidateInput(self.root / "identity-after-rows", 16, 2)
        child = TaggedChild(source, tamper="after-exact-rows")
        with self.assertRaisesRegex(ValueError, r"staged source changed for component 11"):
            self.encode(source, child)
        self.assertEqual(child.decoded, source.canonical)
        self.assert_unpublished(source)

    def test_incomplete_snapshot_write_never_reaches_the_encoder(self):
        source = CandidateInput(self.root / "failed-write", 16, 2)
        child = TaggedChild(source)
        write = exchange.StageBudget.write

        def fail_second_plane(disk, file, data, position):
            if Path(file.name).name == "c4.raw":
                raise OSError("injected normalization write failure")
            return write(disk, file, data, position)

        with patch.object(exchange.StageBudget, "write", fail_second_plane):
            with self.assertRaisesRegex(OSError, "normalization write failure"):
                self.encode(source, child)
        self.assertEqual(child.decoded, {})
        self.assert_unpublished(source)

    def test_mixed_near_and_separate_lossless_tasks(self):
        mixed = CandidateInput(self.root / "mixed", 12, 3, mixed=True)
        old = self.encode(mixed, TaggedChild(mixed))
        self.assertEqual([scan["near"] for scan in old["codec"]["scans"]], [0, 1])
        self.assertEqual(old["verification"]["digestMethod"], "canonical_file_readback")
        self.assertEqual(old["verification"]["canonicalWrittenBytes"], len(mixed.combined()))
        outputs = []
        for offset in (0, 8):
            source = CandidateInput(self.root / f"task-{offset}", 16, 2, offset=offset)
            result = self.encode(source, TaggedChild(source))
            self.assertEqual(result["reconstruction"], fingerprint(source.combined()))
            outputs.append(result["reconstruction"]["sha256"])
        self.assertNotEqual(*outputs)

    def test_restore_with_no_original_still_materializes_canonical_bytes(self):
        source = CandidateInput(self.root / "restore", 8, 2)
        child = TaggedChild(source)
        encoded = self.encode(source, child)
        with patch.object(multiplane, "budget", physical_budget), \
             patch.object(multiplane, "consumer_output", child.output):
            restored = multiplane.restore(source.args)
        self.assertEqual(source.args.out.read_bytes(), source.combined())
        self.assertEqual(restored["reconstruction"], encoded["reconstruction"])
        self.assertTrue(all(record["originalComparison"]["status"] == "not_run"
                            for record in restored["components"].values()))


if __name__ == "__main__":
    unittest.main()
