#!/usr/bin/env python3
"""Write or recover a row-bounded unsigned integer JPEG-LS exchange."""

import argparse
from array import array
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
import hashlib
import json
from operator import sub
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
from threading import Event, Timer
from unicodedata import category

SCHEMA = "moonjls.raster-exchange/v1"
MIB = 1024 * 1024
HEADER_LIMIT = 64 * 1024
SIDECAR_LIMIT = 16 * 1024
FORMATS = ("pgm", "raw-u16le", "raw-u16be")
WHITE = b" \t\r\n\v\f"


def require(condition, message):
    if not condition:
        raise ValueError(message)


@dataclass(frozen=True)
class Profile:
    width: int
    height: int
    bits: int
    maxval: int

    @property
    def samples(self):
        return self.width * self.height

    @property
    def row_bytes(self):
        return self.width * 2

    def check(self, limits):
        require(1 <= self.width <= 65535 and 1 <= self.height <= 65535,
                "width and height must be in 1..65535")
        require(2 <= self.bits <= 16 and 1 <= self.maxval < 1 << self.bits,
                "invalid coded precision or MAXVAL")
        require(self.samples <= limits.max_pixels, "pixel limit exceeded")
        require(self.samples * 2 <= limits.max_file_bytes, "U16LE file byte limit exceeded")

    def raster(self):
        return {"width": self.width, "height": self.height, "components": 1,
                "dtype": "uint16", "layout": "row-major", "byteOrder": "little"}


def from_geometry(width, height, maxval, limits):
    profile = Profile(width, height, max(2, maxval.bit_length()), maxval)
    profile.check(limits)
    return profile


@contextmanager
def regular_reader(path, limit):
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NONBLOCK", 0)
    with os.fdopen(os.open(path, flags), "rb") as file:
        info = os.fstat(file.fileno())
        require(stat.S_ISREG(info.st_mode), f"expected a regular file: {Path(path).name}")
        require(0 < info.st_size <= limit, f"file byte limit exceeded or empty: {Path(path).name}")
        yield file, info.st_size


def pgm_header(file, size, limits):
    header = bytearray()

    def next_byte():
        require(len(header) < HEADER_LIMIT, "PGM header byte limit exceeded")
        byte = file.read(1)
        require(byte, "truncated PGM header")
        header.extend(byte)
        return byte

    def token():
        while True:
            byte = file.peek(1)[:1]
            if byte and byte in WHITE:
                next_byte()
            elif byte == b"#":
                while next_byte() not in b"\r\n":
                    pass
            else:
                break
        start = len(header)
        while (byte := file.peek(1)[:1]) and byte not in WHITE + b"#":
            require(len(header) - start < 16, "PGM header token too long")
            next_byte()
        return header[start:]

    require(token() == b"P5", "expected a binary P5 PGM")
    tokens = [token() for _ in range(3)]
    require(all(value.isdigit() for value in tokens), "invalid PGM geometry or MAXVAL")
    profile = from_geometry(*map(int, tokens), limits)
    separator = next_byte()
    require(separator in WHITE, "missing PGM raster delimiter")
    stride = 2 if profile.maxval >= 256 else 1
    if (separator == b"\r" and size - len(header) == profile.samples * stride + 1
            and file.peek(1)[:1] == b"\n"):
        next_byte()
    return profile, bytes(header)


def layout(fmt, profile):
    if fmt == "pgm":
        return (2, "big") if profile.maxval >= 256 else (1, "not_applicable")
    require(fmt in FORMATS, "unsupported raster representation")
    return 2, "little" if fmt == "raw-u16le" else "big"


def values(data, stride, endian):
    if stride == 1:
        return array("H", iter(data))
    result = array("H")
    result.frombytes(data)
    if endian != sys.byteorder:
        result.byteswap()
    return result


def max_abs_error(expected, reconstructed):
    """Return the largest exact absolute difference between two sample rows."""
    width = len(expected)
    require(width > 0 and len(reconstructed) == width,
            "sample rows must be nonempty and have equal widths")
    return max(map(abs, map(sub, expected, reconstructed)))


class RasterReader:
    def __init__(self, file, size, fmt, profile, limits):
        self.file = file
        self.format = fmt
        self.checksum = hashlib.sha256()
        header = b""
        if fmt == "pgm":
            actual, header = pgm_header(file, size, limits)
            if profile is not None:
                require((profile.width, profile.height, profile.maxval)
                        == (actual.width, actual.height, actual.maxval),
                        "PGM geometry or MAXVAL disagrees with sidecar")
            else:
                profile = actual
        require(profile is not None, "raw input requires width, height, and MAXVAL")
        self.profile = profile
        self.stride, self.endian = layout(fmt, profile)
        self.size = len(header) + profile.samples * self.stride
        require(size == self.size, "original file length disagrees with raster geometry")
        self.checksum.update(header)

    def rows(self, *, u16le=False):
        length = self.profile.width * self.stride
        has_restricted_range = self.profile.maxval < (1 << (8 * self.stride)) - 1
        for _ in range(self.profile.height):
            data = self.file.read(length)
            require(len(data) == length, "truncated original raster row")
            self.checksum.update(data)
            if u16le and self.stride == 2 and self.endian == "little" and not has_restricted_range:
                yield data
                continue
            row = values(data, self.stride, self.endian)
            if has_restricted_range:
                require(max(row) <= self.profile.maxval, "original sample exceeds MAXVAL")
            if u16le:
                if sys.byteorder != "little":
                    row.byteswap()
                yield row.tobytes()
            else:
                yield row
        require(not self.file.read(1), "trailing bytes after original raster")

    def fingerprint(self):
        return {"format": self.format, "bytes": self.size, "sha256": self.checksum.hexdigest(),
                "sampleBytes": self.stride, "byteOrder": self.endian}


def calibration(data):
    numeric = {key: data[key] for key in ("scale", "offset", "epsilon")}
    require(all(type(value) is str and 0 < len(value) <= 48 for value in numeric.values()),
            "scale, offset and epsilon must be exact decimal strings of up to 48 characters")
    unit = data["unit"]
    require(isinstance(unit, str) and unit.strip() == unit and
            0 < len(unit.encode("utf-16-le")) // 2 <= 32 and
            unit.casefold() not in ("unknown", "unspecified", "未知") and
            not any(category(char) in ("Cc", "Zl", "Zp") for char in unit), "missing or invalid unit")
    source = data["source"]
    require(source in ("user_declared", "nasa_fixture"), "invalid calibration source")
    return {**numeric, "unit": unit, "source": source}


COMPARE_ROW_BATCH_ENV = "MOONJLS_INTERNAL_COMPARE_ROW_BATCH"


@contextmanager
def consumer_output(args, *command):
    environment = None
    if command[0] == "decode-multi":
        environment = os.environ.copy()
        environment.pop(COMPARE_ROW_BATCH_ENV, None)
        if getattr(args, "batch_decoded_rows", False):
            environment[COMPARE_ROW_BATCH_ENV] = "1"
    with subprocess.Popen([args.consumer.resolve(strict=True), *map(str, command)], env=environment,
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE) as proc:
        expired = Event()

        def abort_on_timeout():
            expired.set()
            if proc.poll() is None:
                proc.kill()

        timer = Timer(args.timeout_seconds, abort_on_timeout)
        timer.daemon = True
        timer.start()
        try:
            yield proc.stdout
            require(proc.wait() == 0, f"Native {command[0]} failed")
        except BaseException:
            if proc.poll() is None:
                proc.kill()
            if expired.is_set():
                raise ValueError(f"Native {command[0]} exceeded its time limit") from None
            raise
        finally:
            timer.cancel()


def budget(args, profile, physical, observed=None):
    argv = ["budget", profile.maxval, *(physical[key] for key in ("scale", "offset", "epsilon"))]
    if observed is not None:
        argv.append(observed)
    with consumer_output(args, *argv) as output:
        data = output.read(2049)
        require(len(data) <= 2048, "Native budget reply exceeded its length limit")
    lines = data.decode("ascii").splitlines()
    require(len(lines) == (2 if observed is None else 3), "invalid Native budget reply")
    return int(lines[0]), lines[1], lines[2] if observed is not None else None


def open_codec(args, verb, filename, profile, near):
    return consumer_output(args, verb, filename, profile.width, profile.height, profile.bits,
                           profile.maxval, near, args.chunk_bytes, args.max_pixels, args.max_metadata_bytes)


class StagingWriteError(ValueError):
    def __init__(self, code, message, *, partial_bytes=0):
        super().__init__(message)
        self.code = code
        self.partial_bytes = partial_bytes


class OutputConflict(ValueError):
    pass


class StageBudget:
    def __init__(self, limits):
        self.file_limit = limits.max_file_bytes
        self.total_limit = limits.max_staging_bytes
        self.filled = 0
        self.write_counts = dict.fromkeys(("inputSnapshotWrittenBytes", "candidateJlsWrittenBytes",
                                            "canonicalWrittenBytes", "metadataWrittenBytes"), 0)

    @contextmanager
    def measure(self, field):
        start = self.filled
        try:
            yield
        finally:
            self.write_counts[field] += self.filled - start

    def check_total(self, projected):
        if projected > self.total_limit:
            raise StagingWriteError("quota_exceeded", "staging byte limit exceeded")

    def write(self, file, data, position):
        if position + len(data) > self.file_limit:
            raise StagingWriteError("file_limit", "staged file byte limit exceeded")
        self.check_total(self.filled + len(data))
        count = file.write(data)
        if count != len(data):
            raise StagingWriteError("short_write", "short staged write", partial_bytes=count or 0)
        self.filled += len(data)


def new_target(path):
    parent = path.parent.resolve(strict=True)
    require(parent.is_dir(), f"output parent is not a directory: {parent}")
    target = parent / path.name
    try:
        target.lstat()
    except FileNotFoundError:
        return target
    raise OutputConflict(f"choose a new output path: {target}")


def unlink_if_ours(target, staged_stat):
    try:
        observed = target.lstat()
    except FileNotFoundError:
        return
    if os.path.samestat(observed, staged_stat):
        target.unlink(missing_ok=True)


@contextmanager
def stage_pair(first, last):
    first, last = new_target(first), new_target(last)
    if first == last:
        raise OutputConflict("output and completion record paths must be distinct")
    with ExitStack() as rollback:
        with ExitStack() as temps:
            stages = []
            for target in (first, last):
                root = temps.enter_context(
                    tempfile.TemporaryDirectory(dir=target.parent, prefix=".moonjls-exchange-"))
                stages.append(Path(root) / "output")
            yield stages
            for target, staged in zip((first, last), stages, strict=True):
                rollback.callback(unlink_if_ours, target, staged.stat())
                target.hardlink_to(staged)
        rollback.pop_all()


@contextmanager
def exchange_outputs(args, first, last):
    if getattr(args, "journal", None) is None:
        with stage_pair(first, last) as files:
            yield files, {}
    else:
        from crash_journal import stage
        with stage(args, first, last) as transaction:
            yield transaction


def write_json(path, value, disk):
    data = (json.dumps(value, indent=2) + "\n").encode()
    require(len(data) <= SIDECAR_LIMIT, "report or sidecar byte limit exceeded")
    with path.open("xb") as file:
        disk.write(file, data, 0)


def arrange(source, path, disk):
    with path.open("xb") as out:
        for y, row in enumerate(source.rows()):
            if sys.byteorder != "little":
                row.byteswap()
            disk.write(out, row.tobytes(), y * source.profile.row_bytes)
    return source.fingerprint()


def copy_stream(source, target, chunk_bytes, disk):
    size = 0
    digest = hashlib.sha256()
    with target.open("xb") as file:
        while block := source.read(chunk_bytes):
            disk.write(file, block, size)
            size += len(block)
            digest.update(block)
    require(size > 0, "empty JPEG-LS stream")
    return {"bytes": size, "sha256": digest.hexdigest()}


def compare_rows(output, profile, near, *, original=None, sink=None, disk=None):
    digest = hashlib.sha256()
    max_error = None if original is None else 0
    for y in range(profile.height):
        raw = output.read(profile.row_bytes)
        require(len(raw) == profile.row_bytes, "Native decoder did not deliver a complete row")
        if original is not None:
            expected = next(original, None)
            require(expected is not None and len(expected) == profile.width, "missing original row")
            reconstructed = values(raw, 2, "little")
            error = max_abs_error(expected, reconstructed)
            require(error <= near, f"compression error exceeds NEAR on row {y}")
            max_error = max(max_error, error)
        digest.update(raw)
        if sink is not None:
            disk.write(sink, raw, y * profile.row_bytes)
    require(not output.read(1), "unexpected extra Native reconstruction bytes")
    if original is not None:
        require(next(original, None) is None, "unexpected original raster rows")
    comparison = ({"status": "passed", "verifiedSamples": profile.samples, "maxSampleError": max_error}
                  if original is not None else
                  {"status": "not_run", "verifiedSamples": 0, "maxSampleError": None})
    return {"bytes": profile.samples * 2, "sha256": digest.hexdigest()}, comparison


def int_field(record, key, minimum, maximum):
    value = record[key]
    require(type(value) is int and minimum <= value <= maximum, f"invalid {key}")
    return value


def match_fingerprint(actual, expected, label):
    require(all(actual[key] == expected[key] for key in ("bytes", "sha256")),
            f"{label} fingerprint disagrees with sidecar")


def valid_fingerprint(record, maximum):
    int_field(record, "bytes", 1, maximum)
    value = record["sha256"]
    require(type(value) is str and len(value) == 64 and all(char in "0123456789abcdef" for char in value),
            "invalid SHA-256 declaration")


def unique_keys(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, f"duplicate sidecar key: {key}")
        result[key] = value
    return result


def read_sidecar(path, limits):
    with regular_reader(path, min(limits.max_file_bytes, SIDECAR_LIMIT)) as (file, size):
        data = file.read(size + 1)
        require(len(data) == size and not file.read(1), "sidecar size changed")
    contents = json.loads(data, object_pairs_hook=unique_keys)
    require(contents["schema"] == SCHEMA, "unknown sidecar schema")
    raster, codec = contents["raster"], contents["codec"]
    profile = Profile(int_field(raster, "width", 1, 65535),
                      int_field(raster, "height", 1, 65535),
                      int_field(codec, "bits", 2, 16),
                      int_field(codec, "maxval", 1, 65535))
    profile.check(limits)
    require(int_field(raster, "components", 1, 1) == 1 and
            all(raster[key] == value for key, value in profile.raster().items()),
            "unsupported reconstruction representation")
    int_field(codec, "pointTransform", 0, 0)
    int_field(codec, "mappingSelector", 0, 0)
    near = int_field(codec, "near", 0, min(255, profile.maxval // 2))
    physical = calibration(contents["calibration"])
    original = contents["original"]
    fmt = original["format"]
    stride, endian = layout(fmt, profile)
    require(int_field(original, "sampleBytes", 1, 2) == stride and original["byteOrder"] == endian,
            "invalid original byte order or sample size")
    for key in ("original", "codestream", "reconstruction"):
        valid_fingerprint(contents[key], limits.max_file_bytes)
    header_bytes = original["bytes"] - profile.samples * stride
    require(0 < header_bytes <= HEADER_LIMIT if fmt == "pgm" else header_bytes == 0,
            "original byte count disagrees with geometry")
    require(contents["reconstruction"]["bytes"] == profile.samples * 2,
            "reconstruction byte count disagrees with geometry")
    if physical["source"] == "nasa_fixture":
        require((profile.width, profile.height, profile.maxval, fmt, original["bytes"], original["sha256"])
                == (1440, 720, 65535, "pgm", 2073618,
                    "1adb4e047099b942c229a8d21d33b6227dd2b6af22984d8d9de6b128b0e858a6")
                and (physical["scale"], physical["offset"], physical["unit"]) == ("0.5", "-10000", "m"),
                "NASA calibration disagrees with the pinned fixture")
    return contents, hashlib.sha256(data).hexdigest(), profile, near, physical


def encode(args):
    disk = StageBudget(args)
    numeric = (args.width, args.height, args.maxval)
    require(all(value is None for value in numeric) if args.format == "pgm"
            else all(value is not None for value in numeric),
            "give width, height and MAXVAL for raw input only")
    requested = None if args.format == "pgm" else from_geometry(*numeric, args)
    physical = calibration({"scale": args.scale, "offset": args.offset, "epsilon": args.epsilon,
                            "unit": args.unit, "source": "user_declared"})
    with exchange_outputs(args, args.jls, args.sidecar) as ((staged_jls, staged_sidecar), inputs):
        canonical = staged_jls.parent / "original.u16le"
        with regular_reader(args.input, args.max_file_bytes) as (file, size):
            source = RasterReader(file, size, args.format, requested, args)
            profile = source.profile
            near, bound, _ = budget(args, profile, physical)
            original = arrange(source, canonical, disk)
            inputs["original"] = original
        with open_codec(args, "encode", canonical, profile, near) as output:
            stream = copy_stream(output, staged_jls, args.chunk_bytes, disk)
        with regular_reader(canonical, args.max_file_bytes) as (file, size):
            original_rows = RasterReader(file, size, "raw-u16le", profile, args).rows()
            with open_codec(args, "decode", staged_jls, profile, near) as output:
                reconstruction, comparison = compare_rows(output, profile, near, original=original_rows)
        _, _, observed = budget(args, profile, physical, comparison["maxSampleError"])
        write_json(staged_sidecar, {
            "schema": SCHEMA, "raster": profile.raster(),
            "codec": {"bits": profile.bits, "maxval": profile.maxval, "near": near,
                      "pointTransform": 0, "mappingSelector": 0},
            "calibration": physical, "original": original, "codestream": stream,
            "reconstruction": reconstruction,
        }, disk)
    return {"status": "passed", "near": near, "physicalErrorBound": bound,
            "maxPhysicalError": observed, "unit": physical["unit"], "originalComparison": comparison,
            "original": original, "codestream": stream, "reconstruction": reconstruction,
            "stagingBytes": disk.filled}


def restore(args):
    disk = StageBudget(args)
    sidecar, sidecar_sha, profile, near, physical = read_sidecar(args.sidecar, args)
    with exchange_outputs(args, args.out, args.report) as ((staged_raw, staged_report), inputs):
        checked_near, bound, _ = budget(args, profile, physical)
        require(near == checked_near, "sidecar NEAR disagrees with physical error budget")
        staged_jls = staged_raw.parent / "input.jls"
        with regular_reader(args.jls, args.max_file_bytes) as (source, size):
            require(size == sidecar["codestream"]["bytes"], "JPEG-LS size disagrees with sidecar")
            stream = copy_stream(source, staged_jls, args.chunk_bytes, disk)
        match_fingerprint(stream, sidecar["codestream"], "JPEG-LS")
        inputs.update(codestream=stream, sidecarSha256=sidecar_sha)
        with ExitStack() as opened:
            original = None
            if args.original:
                file, size = opened.enter_context(regular_reader(args.original, args.max_file_bytes))
                original = RasterReader(file, size, sidecar["original"]["format"], profile, args)
            sink = opened.enter_context(staged_raw.open("xb"))
            output = opened.enter_context(open_codec(args, "decode", staged_jls, profile, near))
            reconstruction, comparison = compare_rows(
                output, profile, near, original=None if original is None else original.rows(),
                sink=sink, disk=disk,
            )
        match_fingerprint(reconstruction, sidecar["reconstruction"], "reconstruction")
        if original is not None:
            match_fingerprint(original.fingerprint(), sidecar["original"], "original")
            inputs["original"] = original.fingerprint()
        report = {
            "schema": "moonjls.raster-restore/v1", "status": "passed",
            "sidecarSha256": sidecar_sha, "codestreamSha256": stream["sha256"],
            "reconstructionSha256": reconstruction["sha256"], "raster": profile.raster(),
            "samples": profile.samples, "physicalErrorBound": bound, "unit": physical["unit"],
            "originalComparison": comparison, "reference": {"status": "not_run"},
        }
        write_json(staged_report, report, disk)
    return {**report, "stagingBytes": disk.filled}


def bounded_int(minimum, maximum):
    def parse(value):
        integer = int(value)
        if not minimum <= integer <= maximum:
            raise argparse.ArgumentTypeError(f"choose an integer in {minimum}..{maximum}")
        return integer
    return parse


def add_exchange_limits(command):
    command.add_argument("--consumer", type=Path, required=True)
    command.add_argument("--jls", type=Path, required=True)
    command.add_argument("--sidecar", type=Path, required=True)
    command.add_argument("--max-file-bytes", type=bounded_int(1, 2**63 - 1), default=512 * MIB)
    command.add_argument("--max-staging-bytes", type=bounded_int(1, 2**63 - 1), default=1024 * MIB)
    command.add_argument("--max-pixels", type=bounded_int(1, 2**31 - 1), default=100_000_000)
    command.add_argument("--max-metadata-bytes", type=bounded_int(0, 2**31 - 1), default=MIB)
    command.add_argument("--chunk-bytes", type=bounded_int(1, MIB), default=65536)
    command.add_argument("--timeout-seconds", type=bounded_int(1, 3600), default=300)
    command.add_argument("--journal", type=Path, help="enable crash recovery in a private Linux/WSL task directory")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    operations = parser.add_subparsers(dest="operation", required=True)
    encoder = operations.add_parser("encode")
    recovery = operations.add_parser("restore")
    for command in (encoder, recovery):
        add_exchange_limits(command)
    encoder.add_argument("--input", type=Path, required=True)
    encoder.add_argument("--format", choices=FORMATS, default="pgm")
    for option in ("width", "height", "maxval"):
        encoder.add_argument(f"--{option}", type=bounded_int(1, 65535))
    for option in ("scale", "offset", "epsilon", "unit"):
        encoder.add_argument(f"--{option}", required=True)
    encoder.set_defaults(execute=encode)
    recovery.add_argument("--original", type=Path)
    recovery.add_argument("--out", type=Path, required=True)
    recovery.add_argument("--report", type=Path, required=True)
    recovery.set_defaults(execute=restore)
    args = parser.parse_args()
    print(json.dumps(args.execute(args), indent=2))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError) as failure:
        raise SystemExit(str(failure))
