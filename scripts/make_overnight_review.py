#!/usr/bin/env python3
"""Package a measured MoonJLS stage and verify the ZIP outside the checkout."""

import argparse
from hashlib import sha256
import os
from pathlib import Path
import posixpath
import re
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import quote, unquote, urlsplit, urlunsplit
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[1]
MAX_BYTES = 20 * 1024 * 1024
PUBLIC_REPO = "https://github.com/ZSY2221/moon_jpegls"
LINK = re.compile(r"(?<=\]\()[ \t]*(?P<inline><[^>]+>|[^)\s]+)|^ {0,3}\[[^\]]+\]:[ \t]*(?P<label><[^>]+>|[^)\s]+)")
FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)")


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def tree_entries(revision):
    entries = {}
    for row in git("ls-tree", "-r", "-t", "-z", revision).split(b"\0"):
        if row:
            info, name = row.split(b"\t", 1)
            _, kind, oid = info.decode("ascii").split()
            entries[name.decode("utf-8")] = (kind, oid)
    return entries


def checkout_file(relative, source_entries):
    file = (ROOT / relative).resolve()
    if not file.is_relative_to(ROOT):
        raise ValueError(f"Expected a checkout file: {relative}")
    name = file.relative_to(ROOT).as_posix()
    if "\\" in name or "\n" in name or "\r" in name:
        raise ValueError(f"Unsupported archive filename: {relative}")
    item = source_entries.get(name)
    if item:
        kind, oid = item
        if kind != "blob" or int(git("cat-file", "-s", oid)) > MAX_BYTES:
            raise ValueError(f"Expected a frozen file within the stage budget: {relative}")
        return name, git("cat-file", "blob", oid)
    if not file.is_file() or file.stat().st_size > MAX_BYTES:
        raise ValueError(f"File exceeds the stage budget: {relative}")
    return name, file.read_bytes()


def map_links(content, substitute):
    """Visit local Markdown links and definitions outside fenced example code."""
    fence = None
    lines = []
    for line in content.decode("utf-8").splitlines(keepends=True):
        marker = FENCE.match(line)
        if fence:
            if marker and marker[1].startswith(fence) and not marker[2].strip():
                fence = None
        elif marker:
            fence = marker[1]
        else:
            def replace(match):
                value = match["inline"] or match["label"]
                replacement = substitute(value)
                if value.startswith("<") and not replacement.startswith("<"):
                    replacement = f"<{replacement}>"
                return match[0][:-len(value)] + replacement

            line = LINK.sub(replace, line)
        lines.append(line)
    return "".join(lines).encode("utf-8")


def local_link(value):
    url = urlsplit(value.removeprefix("<").removesuffix(">"))
    if url.scheme or url.netloc or not url.path:
        return None
    return url


def member_target(document, path):
    path = unquote(path)
    if path.startswith("/"):
        raise ValueError(f"Absolute Markdown link in {document}: {path}")
    target = posixpath.normpath(posixpath.join(posixpath.dirname(document), path))
    if target == ".." or target.startswith("../") or "\\" in target:
        raise ValueError(f"Markdown link leaves the repository: {document} -> {path}")
    return target


def contains_path(members, path):
    return path == "." or path in members or any(name.startswith(path + "/") for name in members)


def root_summary(content, summary, members, source_entries, base_entries, public_versions):
    def rebase(value):
        url = local_link(value)
        if url is None:
            return value
        target = member_target(summary, url.path)
        if contains_path(members, target):
            return urlunsplit(("", "", quote(target, safe="/"), url.query, url.fragment))
        if target == summary:
            return urlunsplit(("", "", "ROUND_SUMMARY.md", url.query, url.fragment))
        item = source_entries.get(target) or base_entries.get(target)
        if item:
            kind, _ = item
            for revision, entries in public_versions:
                if entries.get(target) == item and kind in ("blob", "tree"):
                    route = urlsplit(f"{PUBLIC_REPO}/{kind}/{revision}/{quote(target, safe='/')}")
                    return urlunsplit((route.scheme, route.netloc, route.path, url.query, url.fragment))
        raise ValueError(f"Unresolved summary link: {summary} -> {value}; pass --include {target}")

    return map_links(content, rebase)


def check_local_links(folder, document):
    def check(value):
        url = local_link(value)
        if url is not None and not (folder / member_target(document, url.path)).exists():
            raise ValueError(f"Unresolved link after extraction: {document} -> {value}")
        return value

    map_links((folder / document).read_bytes(), check)


def verify_patch(folder, base, expected_tree):
    # Use the existing Git objects and an independent index. No worktree or ref is moved.
    env = {**os.environ, "GIT_INDEX_FILE": str(folder / "review-index")}
    subprocess.run(["git", "read-tree", base], env=env, cwd=ROOT, check=True)
    patch = folder / "STAGE.patch"
    if patch.stat().st_size:
        subprocess.run(["git", "apply", "--cached", "--whitespace=nowarn", str(patch)],
                       env=env, cwd=ROOT, check=True)
    actual_tree = subprocess.check_output(["git", "write-tree"], env=env, cwd=ROOT).decode().strip()
    if actual_tree != expected_tree:
        raise ValueError(f"Patch reproduced Git tree {actual_tree}, expected {expected_tree}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage")
    parser.add_argument("--base", required=True)
    parser.add_argument("--source", default="HEAD", help="frozen source commit (defaults to HEAD)")
    parser.add_argument("--summary", required=True)
    parser.add_argument("--include", action="append", default=[])
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", args.stage):
        parser.error("stage must contain only letters, numbers, hyphens and underscores")
    head = git("rev-parse", "--verify", args.source + "^{commit}").decode().strip()
    base = git("rev-parse", "--verify", args.base + "^{commit}").decode().strip()
    if subprocess.run(["git", "merge-base", "--is-ancestor", base, head], cwd=ROOT).returncode:
        parser.error("--base must be an ancestor of --source")
    tree = git("rev-parse", head + "^{tree}").decode().strip()
    source_entries, base_entries = tree_entries(head), tree_entries(base)
    public_versions = []
    public = subprocess.run(["git", "rev-parse", "--verify", "refs/remotes/origin/main^{commit}"],
                            cwd=ROOT, capture_output=True)
    if public.returncode == 0:
        public_head = public.stdout.decode().strip()
        for revision, entries in ((head, source_entries), (base, base_entries)):
            if subprocess.run(["git", "merge-base", "--is-ancestor", revision, public_head], cwd=ROOT).returncode == 0:
                public_versions.append((revision, entries))
        if public_head not in {revision for revision, _ in public_versions}:
            public_versions.append((public_head, tree_entries(public_head)))
    out = ROOT / ".evidence" / "moon-jls-night-reviews"
    out.mkdir(parents=True, exist_ok=True)
    archive = out / f"MoonJLS_Night_{args.stage}_{head[:8]}_Review.zip"
    summary_name, summary = checkout_file(args.summary, source_entries)
    documents = {
        "00_READ_FIRST.md": (f"# MoonJLS {args.stage}\n\nThis incremental review ZIP contains a patch and selected evidence. "
                             "Use the MoonJLS checkout at the exact base commit to reproduce the source tree.\n\n"
                             "Read [ROUND_SUMMARY.md](ROUND_SUMMARY.md) for results, boundaries and commands. "
                             "[STAGE.patch](STAGE.patch) applies to the base below. "
                             "[SHA256SUMS](SHA256SUMS) covers every other member. "
                             "Links to omitted source files use fixed published revisions.\n"
                             f"\n- Base `{base}`\n- Source `{head}`\n- Git tree `{tree}`\n").encode(),
        "ROUND_SUMMARY.md": b"",
        "COMMITS.txt": git("log", "--format=%H %s", f"{base}..{head}"),
        "STAGE.patch": git("diff", "--binary", "--full-index", "--no-ext-diff", "--no-textconv", base, head, "--"),
    }
    for name in args.include:
        name, data = checkout_file(name, source_entries)
        if name in documents or name == "SHA256SUMS":
            raise ValueError(f"Duplicate archive member: {name}")
        documents[name] = data
    documents["ROUND_SUMMARY.md"] = root_summary(summary, summary_name, documents, source_entries,
                                                 base_entries, public_versions)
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
                names = zipped.namelist()
                if len(names) != len(set(names)) or set(names) != set(manifest) | {"SHA256SUMS"}:
                    raise ValueError("Bundle inventory differs")
                zipped.extractall(unpacked)
            if (unpacked / "SHA256SUMS").read_bytes() != checksum:
                raise ValueError("Bundle checksum list differs")
            for name, digest in manifest.items():
                if sha256((unpacked / name).read_bytes()).hexdigest() != digest:
                    raise ValueError(f"Bundle checksum mismatch: {name}")
            check_local_links(unpacked, "00_READ_FIRST.md")
            check_local_links(unpacked, "ROUND_SUMMARY.md")
            verify_patch(unpacked, base, tree)
        os.link(temporary_zip, archive)
    print(f"{archive} ({archive.stat().st_size} bytes, {len(manifest)} checked files)")


if __name__ == "__main__":
    main()
