#!/usr/bin/env python3
"""Inspect or recover an opted-in file-exchange task on Linux/WSL."""

import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import tempfile
from uuid import uuid4

SCHEMA = "moonjls.exchange-task/v1"
STATE = "journal.json"
MAX_JOURNAL = 32 * 1024
STAGED_FILE = "output"
PRIVATE_FILES = {STAGED_FILE, "input.jls", "original.u16le", "canonical.raw", "scans.json"}


class JournalConflict(ValueError):
    pass


def check(ok, message):
    if not ok:
        raise JournalConflict(message)


def identity(info):
    return [info.st_dev, info.st_ino]


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


@contextmanager
def locked(path, *, create=False):
    # Hold an OS lock across stage, validation and both publications. A killed process
    # releases it automatically. The lock inode itself is never replaced or removed.
    try:
        import fcntl
    except ImportError:
        raise JournalConflict("exchange journals require Linux or a compatible POSIX filesystem") from None
    path = path.parent.resolve(strict=True) / path.name
    if create:
        path.mkdir(mode=0o700, exist_ok=True)
        sync_dir(path.parent)
    root = path.lstat()
    check(stat.S_ISDIR(root.st_mode) and root.st_uid == os.getuid() and not root.st_mode & 0o077,
          "journal must be an owned private directory")
    flags = os.O_RDONLY | os.O_NOFOLLOW
    if create:
        flags = os.O_RDWR | os.O_NOFOLLOW | os.O_CREAT
    lock_file = os.open(path / "lock", flags, 0o600)
    try:
        lock = os.fstat(lock_file)
        check(stat.S_ISREG(lock.st_mode) and lock.st_uid == os.getuid(), "invalid journal lock file")
        try:
            fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise JournalConflict("another process owns this journal") from None
        yield path
    finally:
        os.close(lock_file)


def stage_name(id, index):
    return f".moonjls-recovery-{id}-{index}"


def stage_dir(entry, id, index):
    return Path(entry["path"]).parent / stage_name(id, index)


def save(job, record):
    contents = (json.dumps(record, indent=2) + "\n").encode()
    check(len(contents) <= MAX_JOURNAL, "journal length limit exceeded")
    fd, name = tempfile.mkstemp(dir=job, prefix=".record-")
    scratch = Path(name)
    try:
        with os.fdopen(fd, "wb") as output:
            output.write(contents)
            output.flush()
            os.fsync(output.fileno())
        scratch.replace(job / STATE)
        sync_dir(job)
    finally:
        scratch.unlink(missing_ok=True)


def load(job):
    fd = os.open(job / STATE, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as source:
        info = os.fstat(source.fileno())
        check(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid(), "invalid journal file")
        data = source.read(MAX_JOURNAL + 1)
    check(len(data) <= MAX_JOURNAL, "journal length limit exceeded")
    from exchange import unique_keys
    record = json.loads(data, object_pairs_hook=unique_keys)
    check(record["schema"] == SCHEMA and re.fullmatch(r"[0-9a-f]{32}", record["taskId"]), "invalid journal identity")
    check(record["phase"] in ("preparing", "staging", "verified", "first_published", "complete", "discarded"),
          "unknown journal phase")
    targets = record["targets"]
    check(len(targets) == 2 and targets[0]["path"] != targets[1]["path"], "invalid publication target count")
    for index, target in enumerate(targets):
        path = Path(target["path"])
        check(path.is_absolute() and path.parent.resolve(strict=True) == path.parent and path.name and
              target["stage"] == str(stage_dir(target, record["taskId"], index)), "journal stage path disagrees")
    return record


@contextmanager
def owned_stage(entry):
    path = Path(entry["stage"])
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        check(identity(info) == entry["directoryId"] and info.st_uid == os.getuid() and not info.st_mode & 0o077,
              f"unconfirmed stage ownership: {path.name}")
        yield fd
    finally:
        os.close(fd)


def file_fingerprint(path, maximum, *, dir_fd=None, sync=False):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=dir_fd)
    with os.fdopen(fd, "rb") as source:
        info = os.fstat(source.fileno())
        check(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= maximum, "invalid artifact file")
        digest = hashlib.sha256()
        remaining = info.st_size
        while remaining:
            chunk = source.read(min(65536, remaining))
            check(chunk, "artifact file was truncated")
            digest.update(chunk)
            remaining -= len(chunk)
        check(not source.read(1), "artifact file grew")
        if sync:
            os.fsync(source.fileno())
    return {"bytes": info.st_size, "sha256": digest.hexdigest(), "fileId": identity(info)}


def fingerprint(entry, maximum, *, sync=False):
    with owned_stage(entry) as owner:
        result = file_fingerprint(STAGED_FILE, maximum, dir_fd=owner, sync=sync)
        if sync:
            os.fsync(owner)
        return result


def target_state(entry, artifact):
    path = Path(entry["path"])
    try:
        current = path.lstat()
    except FileNotFoundError:
        return "missing"
    return "owned" if stat.S_ISREG(current.st_mode) and identity(current) == artifact["fileId"] else "conflict"


def publish_target(entry, artifact):
    path = Path(entry["path"])
    if target_state(entry, artifact) == "missing":
        with owned_stage(entry) as owner:
            check(identity(os.stat(STAGED_FILE, dir_fd=owner, follow_symlinks=False)) == artifact["fileId"],
                  "validated staged file was replaced")
            os.link(STAGED_FILE, path, src_dir_fd=owner, follow_symlinks=False)
    check(target_state(entry, artifact) == "owned", f"destination replaced; retained {path.name}")
    sync_dir(path.parent)


def cleanup(record):
    for entry in record["targets"]:
        path = Path(entry["stage"])
        try:
            with owned_stage(entry) as owner:
                names = os.listdir(owner)
                check(all(name in PRIVATE_FILES or re.fullmatch(r"c[0-9]{1,3}\.raw", name) for name in names),
                      f"unexpected private entry; retained {path.name}")
                for name in names:
                    check(stat.S_ISREG(os.stat(name, dir_fd=owner, follow_symlinks=False).st_mode),
                          f"unexpected file type; retained {path.name}")
                for name in names:
                    os.unlink(name, dir_fd=owner)
            check(identity(path.lstat()) == entry["directoryId"], f"stage moved; retained {path.name}")
            path.rmdir()
            sync_dir(path.parent)
        except FileNotFoundError:
            # If the whole stage is gone there is nothing to clean. An incomplete
            # ownership check on an existing stage must still be visible to recovery.
            check(not path.exists() and not path.is_symlink(), f"incomplete cleanup; retained {path.name}")


def publish(job, record, *, verify_staged=False):
    targets = record["targets"]
    for target in targets:
        artifact = target["artifact"]
        check(target_state(target, artifact) != "conflict", f"destination replaced; retained {Path(target['path']).name}")
        if verify_staged:
            check(fingerprint(target, record["maxArtifactBytes"]) == artifact, "validated artifact digest changed")
    publish_target(targets[0], targets[0]["artifact"])
    record["phase"] = "first_published"
    save(job, record)
    publish_target(targets[1], targets[1]["artifact"])
    check(all(target_state(target, target["artifact"]) == "owned" for target in targets), "publication ownership changed")
    record["phase"] = "complete"
    save(job, record)


@contextmanager
def stage(args, first, last):
    from exchange import new_target
    first, last = new_target(first), new_target(last)
    check(first != last, "output and completion record paths must be distinct")
    with locked(args.journal, create=True) as job:
        manifest = job / STATE
        if manifest.exists():
            previous = load(job)
            check(previous["phase"] == "discarded", "inspect or recover the existing journal first")
            history = job / f"previous-{previous['taskId']}.json"
            if not history.exists():
                history.hardlink_to(manifest)
            check(os.path.samestat(history.lstat(), manifest.lstat()), "journal history is already occupied")
        id = uuid4().hex
        targets = [{"path": str(path), "stage": str(path.parent / stage_name(id, index)), "directoryId": None}
                   for index, path in enumerate((first, last))]
        operation = getattr(args, "operation", None)
        source_fields = ("jls", "sidecar", "original") if operation == "restore" else ("input", "request")
        sources = {}
        for key in source_fields:
            if source := getattr(args, key, None):
                sources[key] = source if isinstance(source, list) else str(source)
        record = {"schema": SCHEMA, "taskId": id, "phase": "preparing", "targets": targets,
                  "maxArtifactBytes": args.max_file_bytes, "sources": sources, "inputs": {}}
        save(job, record)
        try:
            for target in targets:
                path = Path(target["stage"])
                path.mkdir(mode=0o700)
                target["directoryId"] = identity(path.lstat())
                sync_dir(path.parent)
                save(job, record)
            record["phase"] = "staging"
            save(job, record)
            yield [Path(entry["stage"]) / STAGED_FILE for entry in targets], record["inputs"]
            for entry in targets:
                entry["artifact"] = fingerprint(entry, args.max_file_bytes, sync=True)
        except BaseException:
            cleanup(record)
            record["phase"] = "discarded"
            save(job, record)
            raise
        record["phase"] = "verified"
        save(job, record)
        publish(job, record)
        cleanup(record)


def inspect(path):
    with locked(path) as job:
        return load(job)


def recover(path):
    with locked(path) as job:
        record = load(job)
        try:
            if record["phase"] in ("verified", "first_published"):
                publish(job, record, verify_staged=True)
            if record["phase"] == "complete":
                for target in record["targets"]:
                    check(target_state(target, target["artifact"]) == "owned" and
                          file_fingerprint(target["path"], record["maxArtifactBytes"]) == target["artifact"],
                          "a completed target is missing, replaced or modified")
                cleanup(record)
            elif record["phase"] != "discarded":
                cleanup(record)
                record["phase"] = "discarded"
                save(job, record)
        except (JournalConflict, OSError) as error:
            return {"status": "conflict", "taskId": record["taskId"], "reason": str(error)}
        return {"status": record["phase"], "taskId": record["taskId"], "inputs": record["inputs"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("inspect", "recover"))
    parser.add_argument("journal", type=Path)
    args = parser.parse_args()
    report = (inspect if args.operation == "inspect" else recover)(args.journal)
    print(json.dumps(report, indent=2))
    if report.get("status") == "conflict":
        raise SystemExit(1)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError) as error:
        raise SystemExit(str(error))
