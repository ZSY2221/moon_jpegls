#!/usr/bin/env python3
"""Package a measured MoonJLS stage and verify the ZIP outside the checkout."""

import argparse
from hashlib import sha256
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[1]
MAX_BYTES = 20 * 1024 * 1024


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def checkout_file(relative):
    file = (ROOT / relative).resolve(strict=True)
    if not file.is_relative_to(ROOT) or not file.is_file():
        raise ValueError(f"Expected a checkout file: {relative}")
    if file.stat().st_size > MAX_BYTES:
        raise ValueError(f"File exceeds the stage budget: {relative}")
    return {file.relative_to(ROOT).as_posix(): file.read_bytes()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage")
    parser.add_argument("--base", required=True)
    parser.add_argument("--summary", required=True)
    parser.add_argument("--include", action="append", default=[])
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", args.stage):
        parser.error("stage must contain only letters, numbers, hyphens and underscores")
    head = git("rev-parse", "HEAD").decode().strip()
    base = git("rev-parse", "--verify", args.base + "^{commit}").decode().strip()
    if subprocess.run(["git", "merge-base", "--is-ancestor", base, head], cwd=ROOT).returncode:
        parser.error("--base must be an ancestor of HEAD")
    tree = git("rev-parse", "HEAD^{tree}").decode().strip()
    out = ROOT / ".evidence" / "moon-jls-night-reviews"
    out.mkdir(parents=True, exist_ok=True)
    archive = out / f"MoonJLS_Night_{args.stage}_{head[:8]}_Review.zip"
    documents = {
        "00_READ_FIRST.md": (f"# MoonJLS {args.stage}\n\nRead ROUND_SUMMARY.md for the measured result and next command.\n"
                             f"\n- Base `{base}`\n- Source `{head}`\n- Git tree `{tree}`\n").encode(),
        "ROUND_SUMMARY.md": next(iter(checkout_file(args.summary).values())),
        "COMMITS.txt": git("log", "--format=%H %s", f"{base}..{head}"),
        "STAGE.patch": git("diff", "--binary", base, head, "--"),
    }
    for name in args.include:
        documents.update(checkout_file(name))
    if sum(map(len, documents.values())) > MAX_BYTES:
        raise ValueError("Stage contents exceed 20 MiB")
    manifest = {name: sha256(data).hexdigest() for name, data in documents.items()}
    checksum = "".join(f"{digest}  {name}\n" for name, digest in sorted(manifest.items())).encode()
    with TemporaryDirectory(dir=out, prefix="packing-") as scratch:
        temporary_zip = Path(scratch) / archive.name
        with ZipFile(temporary_zip, "w", ZIP_DEFLATED) as zipped:
            for name, data in documents.items():
                zipped.writestr(name, data)
            zipped.writestr("SHA256SUMS", checksum)
        with TemporaryDirectory(prefix="moonjls-review-recheck-") as independent:
            unpacked = Path(independent).resolve()
            if unpacked.is_relative_to(ROOT):
                raise ValueError("Independent extraction directory must be outside the repository")
            with ZipFile(temporary_zip) as zipped:
                if set(zipped.namelist()) != set(manifest) | {"SHA256SUMS"}:
                    raise ValueError("Bundle inventory differs")
                zipped.extractall(unpacked)
            if (unpacked / "SHA256SUMS").read_bytes() != checksum:
                raise ValueError("Bundle checksum list differs")
            for name, digest in manifest.items():
                if sha256((unpacked / name).read_bytes()).hexdigest() != digest:
                    raise ValueError(f"Bundle checksum mismatch: {name}")
        os.link(temporary_zip, archive)
    print(f"{archive} ({archive.stat().st_size} bytes, {len(manifest)} checked files)")


if __name__ == "__main__":
    main()
