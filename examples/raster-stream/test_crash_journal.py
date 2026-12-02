"""Kill a journaled exchange at precise boundaries and verify no-clobber recovery."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import sys

import crash_journal
import multiplane


def child(point, command):
    def kill():
        os.kill(os.getpid(), signal.SIGKILL)

    write = multiplane.StageBudget.write
    save = crash_journal.save
    publish_target = crash_journal.publish_target

    def crash_while_writing(disk, out, data, position):
        write(disk, out, data, position)
        if position > 0 and ((point == "staging" and Path(out.name).name == "input.jls") or
                             (point == "output" and Path(out.name).name == "output")):
            kill()

    def crash_after_save(job, record):
        save(job, record)
        if point == "after-first" and record["phase"] == "first_published":
            kill()

    def crash_before_second(entry, artifact):
        if point == "before-completion" and Path(entry["path"]).name == "complete.json":
            kill()
        publish_target(entry, artifact)

    multiplane.StageBudget.write = crash_while_writing
    crash_journal.save = crash_after_save
    crash_journal.publish_target = crash_before_second
    sys.argv = [str(Path(multiplane.__file__)), *command]
    multiplane.main()


def digest(path):
    checksum = hashlib.sha256()
    with path.open("rb") as stream:
        while data := stream.read(65536):
            checksum.update(data)
    return checksum.hexdigest()


def fixture(case, args, path):
    case.mkdir()
    raw, report, journal = (case / name for name in ("recovery.u16le", "complete.json", "task"))
    cmd = ["restore", "--consumer", str(args.consumer), "--jls", str(args.jls), "--sidecar", str(args.sidecar),
           "--out", str(raw), "--report", str(report), "--journal", str(journal)]
    broken = subprocess.run([sys.executable, __file__, "--child", path, *cmd], capture_output=True, timeout=120)
    assert broken.returncode == -signal.SIGKILL, broken.stderr.decode()
    state = crash_journal.inspect(journal)
    assert raw.exists() == (path in ("after-first", "before-completion")) and not report.exists()
    assert list(case.glob(".moonjls-recovery-*"))
    return raw, report, journal, cmd, state


def check(args):
    args.directory.mkdir()
    expected = json.loads(args.sidecar.read_text())["reconstruction"]["sha256"]
    results = []
    for point in ("staging", "output", "after-first", "before-completion"):
        case = args.directory / point
        raw, report, journal, command, prior = fixture(case, args, point)
        recovered = crash_journal.recover(journal)
        if point in ("staging", "output"):
            assert recovered["status"] == "discarded"
            assert not raw.exists() and not report.exists()
            completed = subprocess.run([sys.executable, multiplane.__file__, *command], capture_output=True, timeout=120)
            assert completed.returncode == 0, completed.stderr.decode()
        else:
            assert recovered["status"] == "complete"
        assert report.exists() and digest(raw) == expected and not list(case.glob(".moonjls-recovery-*"))
        assert crash_journal.recover(journal)["status"] == "complete"
        results.append({"point": point, "before": prior["phase"], "recovered": recovered["status"],
                        "sha256": digest(raw), "noPrivateStageRemains": True})

    raw, report, journal, _command, _prior = fixture(args.directory / "replacement", args, "after-first")
    replacement = b"contents from another program"
    other = raw.with_suffix(".replacement")
    other.write_bytes(replacement)
    other.replace(raw)
    outcome = crash_journal.recover(journal)
    assert outcome["status"] == "conflict" and raw.read_bytes() == replacement and not report.exists()
    results.append({"point": "replaced-target", "status": "conflict", "replacementPreserved": True})

    raw, report, journal, _command, prior = fixture(args.directory / "modified", args, "after-first")
    with raw.open("r+b") as output:
        first = output.read(1)
        output.seek(0)
        output.write(bytes((first[0] ^ 1,)))
    outcome = crash_journal.recover(journal)
    assert outcome["status"] == "conflict" and not report.exists()
    assert digest(raw) != expected and crash_journal.inspect(journal) == prior
    results.append({"point": "modified-owned-target", "status": "conflict", "modifiedFilePreserved": True})
    print(json.dumps({"status": "passed", "interruption": "SIGKILL", "powerLoss": "not_run",
                      "sourceJlsSha256": digest(args.jls), "sourceJlsBytes": args.jls.stat().st_size,
                      "expectedReconstructionBytes": raw.stat().st_size, "cases": results}, indent=2))


if __name__ == "__main__":
    if sys.argv[1:2] == ["--child"]:
        child(sys.argv[2], sys.argv[3:])
    else:
        parser = argparse.ArgumentParser(description=__doc__)
        for option in ("directory", "consumer", "jls", "sidecar"):
            parser.add_argument(f"--{option}", type=Path, required=True)
        check(parser.parse_args())
