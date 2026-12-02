"""Build or cold-test a small Linux x86-64 MoonJLS recovery distribution."""

import argparse
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import platform
import re
import shutil
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile, ZipInfo


MODULE = "ZSY2221/moon_jpegls"
MAX_BYTES = 16 * 1024 * 1024
PYTHON_MIN = (3, 10)
BINARIES = ("bin/moonjls", "bin/moonjls-raster-stream")
HOST_SCRIPTS = ("multiplane.py", "exchange.py", "crash_journal.py")
LILY_PPM_SHA = "364565515c9623b242a02f92ce3dd6057fff898309c00acf6b9334cbca088239"
LILY_PLANES = (
    "a6d7fb560215723d4338f1c359648f952fbdf02ec06f87e8fc1e56f9cfa0fe02",
    "73330db8a5f164c17df814ad5b212b4603492f04e71df586557915e56dbb7c3e",
    "20de9adfab84e6d82c5c18329becf376b80602900d8be063714962f44ecb0390",
)
SIMDUTF_LICENSE_SHA = "fc8dbc04e03ad4efc08a647ffe7f995b811a95bc04c0e85a56d5277c6593fa5f"
LICENSES = ("LICENSE", "THIRD_PARTY_NOTICES", "licenses/MoonBit-Apache-2.0.txt",
            "licenses/MoonBit-NOTICE.txt", "licenses/libbacktrace.txt", "licenses/simdutf-MIT.txt")
STREAM = "fixtures/lily.jls"
SIDECAR = "fixtures/lily.raster.json"
SOURCES = "fixtures/SOURCES.json"
IDENTITY = "IDENTITY.json"
INVENTORY = "SHA256SUMS"
PLANES = tuple(f"fixtures/lily-page-{page}.pgm" for page in range(3))
MEMBERS = {"00_READ_FIRST.md", IDENTITY, STREAM, SIDECAR, SOURCES, *PLANES, *BINARIES, *LICENSES,
           *(f"recovery/{name}" for name in HOST_SCRIPTS)}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def bounded(path, cap=MAX_BYTES):
    with path.open("rb") as source:
        data = source.read(cap + 1)
    require(0 < len(data) <= cap, f"{path.name} exceeds the demo's file size limit or is empty")
    return data


def checksum(data):
    return sha256(data).hexdigest()


def fingerprint(data):
    return {"bytes": len(data), "sha256": checksum(data)}


def json_data(value):
    return (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def executable_audit(path, data):
    # Fixed ELF64 little-endian x86-64 header. readelf inspects metadata without executing the input.
    require(len(data) >= 64 and data.startswith(b"\x7fELF\x02\x01") and data[18:20] == b"\x3e\0",
            f"{path.name} is not ELF64 x86-64")
    readelf = shutil.which("readelf")
    require(readelf, "building the demo needs GNU readelf from binutils")
    info = subprocess.run([readelf, "-lW", "-dW", "-VW", str(path.resolve())], check=True, text=True,
                          capture_output=True, env={**os.environ, "LC_ALL": "C"}, timeout=20).stdout
    require(not re.search(r"\((?:RPATH|RUNPATH)\)", info), f"{path.name} embeds a dynamic library search path")
    interpreter = re.search(r"Requesting program interpreter: ([^\]]+)\]", info)
    needed = sorted(set(re.findall(r"\(NEEDED\).*?Shared library: \[([^\]]+)\]", info)))
    versions = sorted(set(re.findall(r"Name: (GLIBC_[0-9.]+)\s", info)),
                      key=lambda name: tuple(map(int, name.removeprefix("GLIBC_").split("."))))
    loader = interpreter.group(1) if interpreter else None
    allowed = {"libc.so.6", "libm.so.6", "libpthread.so.0", "librt.so.1", "libdl.so.2",
               "libgcc_s.so.1", "libstdc++.so.6"}
    require(set(needed) <= allowed, f"{path.name} depends on an undeclared runtime: {needed}")
    require(loader == "/lib64/ld-linux-x86-64.so.2" and "libc.so.6" in needed,
            f"{path.name} does not use the supported Linux/glibc dynamic loader")
    require("GLIBC_PRIVATE" not in info and versions, f"{path.name} has an unsupported glibc version contract")
    requirements = {}
    library = None
    for line in info.splitlines():
        if match := re.search(r"\bFile: (\S+)\s+Cnt:", line):
            library = match[1]
            requirements[library] = []
        elif library and (match := re.search(r"\bName: (\S+)\s+Flags:", line)):
            requirements[library].append(match[1])
    return {**fingerprint(data), "format": "ELF64 x86-64 little-endian", "interpreter": loader,
            "needed": needed, "dynamicSymbolRequirements": requirements,
            "minimumObservedGlibc": versions[-1].removeprefix("GLIBC_")}


def release_identity(value):
    version = value["version"]
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version), "expected a numeric package release")
    result = {"version": version}
    for key in ("tested_source_sha", "package_source_sha", "gitTree", "cliBuildSource"):
        field = value[key]
        require(re.fullmatch(r"[a-f0-9]{40}", field), f"invalid {key}")
        result[key] = field
    delivery = value.get("delivery_sha")
    require(delivery is None or re.fullmatch(r"[a-f0-9]{40}", delivery), "invalid delivery_sha")
    require(result["cliBuildSource"] in (result["tested_source_sha"], result["package_source_sha"]),
            "CLI build is not bound to the tested or packaged source")
    result["delivery_sha"] = delivery
    for key in ("packageSha256", "cliSha256", "consumerSha256"):
        field = value[key]
        require(re.fullmatch(r"[a-f0-9]{64}", field), f"invalid {key}")
        result[key] = field
    consumer_version = value["consumerDependencyVersion"]
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", consumer_version), "invalid consumer dependency version")
    same_package = consumer_version == version
    consumer_sha = value.get("consumerDependencyPackageSha256", result["packageSha256"] if same_package else "")
    consumer_source = value.get("consumerDependencySource", result["package_source_sha"] if same_package else "")
    require(re.fullmatch(r"[a-f0-9]{64}", consumer_sha) and re.fullmatch(r"[a-f0-9]{40}", consumer_source),
            "the outside consumer requires its public archive SHA-256 and package source")
    if same_package:
        require(consumer_sha == result["packageSha256"] and consumer_source == result["package_source_sha"],
                "consumer dependency does not match this version's package")
    result.update(consumerDependencyVersion=consumer_version, consumerDependencySource=consumer_source,
                  consumerDependencyPackageSha256=consumer_sha)
    return result


def fixture_receipt(read):
    source = json.loads(read(SOURCES))
    require(source["pinnedPpm"]["sha256"] == LILY_PPM_SHA and source["license"] == "CC0",
            "fixture source does not identify the pinned Lily crop")
    require((source["width"], source["height"], source["bits"], source["maxval"]) == (144, 111, 16, 65535),
            "expected the pinned Lily geometry and precision")
    sidecar = json.loads(read(SIDECAR))
    raster = sidecar["raster"]
    codec = sidecar["codec"]
    require(sidecar["schema"] == "moonjls.raster-exchange/v2" and
            (raster["width"], raster["height"], raster["components"], codec["bits"], codec["maxval"]) ==
            (144, 111, 3, 16, 65535), "expected a Lily three-plane v2 sidecar")
    ids = codec["sofOrder"]
    require(ids == [11, 4, 19], "the Lily demo uses component IDs 11, 4, 19 in SOF order")
    require(len(source["planes"]) == len(ids), "unexpected plane receipt count")
    for page, (id, member, sha) in enumerate(zip(ids, PLANES, LILY_PLANES, strict=True)):
        info = fingerprint(read(member))
        origin = source["planes"][page]
        require(origin["page"] == page and info == {"bytes": 31985, "sha256": sha}
                and all(origin[key] == value for key, value in info.items()), f"pinned Lily plane {page} differs")
        original = sidecar["components"][str(id)]["original"]
        require(original == {"format": "pgm", "sampleBytes": 2, "byteOrder": "big", **info},
                f"sidecar original fingerprint differs for component {id}")
    require(fingerprint(read(STREAM)) == sidecar["codestream"], "Lily JLS fingerprint differs from its sidecar")
    return sidecar


def license_members(args):
    def toolchain_file(relative):
        return bounded(args.moon_toolchain_root / relative, 65536)

    backtrace = toolchain_file("include/backtrace.h").split(b"*/", 1)[0] + b"*/\n"
    require(backtrace.startswith(b"/* backtrace.h") and b"Redistribution and use in source" in backtrace,
            "installed libbacktrace notice could not be identified")
    simdutf = bounded(args.simdutf_license, 8192)
    require(checksum(simdutf) == SIMDUTF_LICENSE_SHA, "expected the pinned upstream simdutf LICENSE-MIT")
    return {
        "licenses/MoonBit-Apache-2.0.txt": toolchain_file("lib/core/LICENSE"),
        "licenses/MoonBit-NOTICE.txt": toolchain_file("lib/core/NOTICE"),
        "licenses/libbacktrace.txt": backtrace,
        "licenses/simdutf-MIT.txt": simdutf,
    }


def shell_restore(with_originals=True, stream=STREAM, stem="restored", root=Path(".")):
    command = [
        sys.executable, "-S", str(root / "recovery/multiplane.py"), "restore", "--consumer", str(root / BINARIES[1]),
        "--jls", str(root / stream), "--sidecar", str(root / SIDECAR),
        "--out", str(root / f"{stem}.u16le"), "--report", str(root / f"{stem}.json"),
        "--max-file-bytes", "4194304", "--max-staging-bytes", "4194304", "--timeout-seconds", "20",
    ]
    if with_originals:
        for id, member in zip((11, 4, 19), PLANES, strict=True):
            command += ["--original", f"{id}={root / member}"]
    return command


def read_first(metadata):
    needed = "\n".join(f"- `{name}` uses `{entry['interpreter']}`, "
                       f"{', '.join(entry['needed'])}, glibc symbols through {entry['minimumObservedGlibc']}."
                       for name, entry in metadata["binaries"].items())
    def example(command):
        return "python3 " + " ".join(command[1:])

    return f"""# MoonJLS {metadata['release']['version']} recovery demo

Run in a newly extracted Linux or WSL x86-64 directory. Use the system Python 3.10 or newer and the
listed glibc runtime. System `sha256sum` is used below to check the archive's members.
The Python host uses the standard library. The two prebuilt executables and this host run from the
extracted bundle. See `IDENTITY.json` for frozen source, archive and executable identities.

{needed}

Extract into an empty directory. These Bash commands use a path containing spaces and Chinese.

```sh
mkdir -- 'MoonJLS 冷启动 检查'
python3 -S -m zipfile -e '/path/to/downloaded-demo.zip' 'MoonJLS 冷启动 检查'
cd -- 'MoonJLS 冷启动 检查'
sha256sum -c SHA256SUMS
chmod +x {' '.join(BINARIES)}
./bin/moonjls verify {STREAM} --json
{example(shell_restore())}
```

The recovered pixels are planar unsigned 16-bit little-endian in SOF order. Compare
`restored.json` with the sidecar. An additional verification produces the same reconstruction
without checking source pixels.

```sh
{example(shell_restore(False, stem='without-originals'))}
```

Each component then reports `originalComparison.status = not_run`.
The example uses three original Lily microscopy count planes distributed under CC0. See
`{SOURCES}` for the unchanged sample identity and crop provenance. The sidecar calibration is
user-declared for the demonstration. MoonBit and redistribution notices are in `licenses/`.
This build targets Linux/WSL x86-64 with glibc. Its cold verification uses a new directory on the
recorded host.
""".encode("utf-8")


def prepare_members(args):
    release = release_identity(json.loads(bounded(args.identity, 65536)))
    package = bounded(args.source_zip)
    require(checksum(package) == release["packageSha256"], "source ZIP differs from declared archive")
    with ZipFile(BytesIO(package)) as source:
        def project_file(name):
            size = source.getinfo(name).file_size
            require(0 < size <= 1024 * 1024, f"unexpected packaged host file size for {name}")
            return source.read(name)

        manifest = project_file("moon.mod").decode("utf-8")
        require(f'name = "{MODULE}"' in manifest and f'version = "{release["version"]}"' in manifest,
                "source package manifest differs from declared release")
        members = {name: project_file(name) for name in LICENSES[:2]}
        members.update({f"recovery/{name}": project_file(f"examples/raster-stream/{name}")
                        for name in HOST_SCRIPTS})
    members.update(license_members(args))
    binaries = {}
    for member, path, key in zip(BINARIES, (args.cli, args.consumer), ("cliSha256", "consumerSha256"), strict=True):
        data = bounded(path)
        require(checksum(data) == release[key], f"{member} hash differs from its declared build")
        binaries[member] = executable_audit(path, data)
        members[member] = data
    for member in PLANES:
        members[member] = bounded(args.fixture_dir / Path(member).name, 65536)
    members[SOURCES] = bounded(args.fixture_dir / "sources.json", 65536)
    members[STREAM] = bounded(args.jls, 2**20)
    members[SIDECAR] = bounded(args.sidecar, 65536)
    sidecar = fixture_receipt(members.__getitem__)
    metadata = {"schema": "moonjls.recovery-demo/1", "module": MODULE, "release": release,
                "sourceArchive": fingerprint(package), "binaries": binaries,
                "runtime": {"os": "Linux or WSL with glibc", "architecture": "x86_64", "minimumPython": "3.10"},
                "licenseSource": {
                    "simdutfMit": "https://github.com/simdutf/simdutf/blob/v9.2.1/LICENSE-MIT",
                    "moonbitCoreAndRuntime": "Apache-2.0 from the supplied compiler installation",
                    "libbacktrace": "Redistribution notice from the supplied compiler installation",
                },
                "fixture": {"codestream": sidecar["codestream"], "sidecar": fingerprint(members[SIDECAR]),
                            "reconstruction": sidecar["reconstruction"]}}
    members[IDENTITY] = json_data(metadata)
    members["00_READ_FIRST.md"] = read_first(metadata)
    require(set(members) == MEMBERS and sum(map(len, members.values())) <= MAX_BYTES, "invalid demo inventory or total size")
    members[INVENTORY] = "".join(f"{checksum(data)}  {name}\n" for name, data in sorted(members.items())).encode("ascii")
    return members


def write_archive(path, members):
    with ZipFile(path, "x", ZIP_DEFLATED, compresslevel=9) as archive:
        for name, data in sorted(members.items()):
            info = ZipInfo(name)
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | (0o755 if name in BINARIES else 0o644)) << 16
            archive.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)


def cold_verify(archive_path):
    require(platform.system() == "Linux" and platform.machine() == "x86_64",
            "cold verification requires Linux/WSL x86-64")
    require(sys.version_info >= PYTHON_MIN, "cold verification requires Python 3.10 or newer")
    archived = bounded(archive_path)
    result = {"schema": "moonjls.recovery-demo-verification/1", "archive": fingerprint(archived),
              "verificationEnvironment": {"system": platform.system(), "kernel": platform.release(),
                                          "machine": platform.machine(), "python": platform.python_version(),
                                          "libc": list(platform.libc_ver()), "checkoutUsedByRecovery": False,
                                          "moonUsed": False, "newOperatingSystem": False}, "checks": {}}
    with TemporaryDirectory(prefix="moonjls-demo-cold-", dir="/tmp") as folder:
        work = Path(folder)
        outside = work / "MoonJLS 冷启动 检查"
        outside.mkdir()
        empty = work / "empty-home-and-path"
        empty.mkdir()
        check_env = {"PATH": str(empty), "HOME": str(empty), "LC_ALL": "C.UTF-8", "PYTHONUTF8": "1"}
        with ZipFile(BytesIO(archived)) as archive:
            info = archive.infolist()
            names = [entry.filename for entry in info]
            require(len(names) == len(set(names)) and set(names) == MEMBERS | {INVENTORY}, "demo archive inventory differs")
            require(sum(entry.file_size for entry in info) <= MAX_BYTES and
                    all(stat.S_ISREG(entry.external_attr >> 16) for entry in info), "demo ZIP has unsafe or excessive members")
            lines = archive.read(INVENTORY).decode("ascii").splitlines()
            manifest = {name: digest for digest, name in (line.split("  ", 1) for line in lines)}
            require(len(lines) == len(manifest) and set(manifest) == MEMBERS and
                    all(checksum(archive.read(name)) == digest for name, digest in manifest.items()),
                    "demo SHA256SUMS differs from ZIP contents")
            archive.extractall(outside)
        read = lambda member: bounded(outside / member)
        require(all(checksum(read(name)) == sha for name, sha in manifest.items()), "extracted file differs from inventory")
        for member in BINARIES:
            (outside / member).chmod(0o755)
        metadata = json.loads(read(IDENTITY))
        require(metadata["schema"] == "moonjls.recovery-demo/1" and metadata["module"] == MODULE,
                "demo ZIP release identity is missing")
        release = release_identity(metadata["release"])
        for name, key in zip(BINARIES, ("cliSha256", "consumerSha256"), strict=True):
            fp = fingerprint(read(name))
            require(fp["sha256"] == release[key] and
                    all(metadata["binaries"][name][field] == value for field, value in fp.items()),
                    "extracted executable disagrees with declared identity")
        result["release"] = release
        result["binaries"] = metadata["binaries"]
        sidecar = fixture_receipt(read)
        require(metadata["fixture"] == {"codestream": sidecar["codestream"], "sidecar": fingerprint(read(SIDECAR)),
                                        "reconstruction": sidecar["reconstruction"]},
                "extracted fixture differs from declared identity")

        def run(label, args):
            completed = subprocess.run(args, cwd=outside, env=check_env, capture_output=True,
                                       text=True, encoding="utf-8", timeout=35)
            result["checks"][label] = {"exitCode": completed.returncode,
                                       "stdout": completed.stdout.replace(str(outside), "<extracted>"),
                                       "stderr": completed.stderr.replace(str(outside), "<extracted>")}
            return completed

        structure = run("cliVerify", [str(outside / BINARIES[0]), "verify", str(outside / STREAM), "--json"])
        require(structure.returncode == 0, "bundled CLI could not verify the Lily stream")
        details = json.loads(structure.stdout)
        scans = [{key: item[key] for key in ("componentIds", "interleave", "near", "pointTransform", "preset")}
                 for item in details["scans"]]
        require(scans == sidecar["codec"]["scans"] and details["samples"] == 47952 and
                details["eoiOffset"] + 2 == sidecar["codestream"]["bytes"], "bundled CLI reported a different stream")
        for with_originals, stem in ((True, "restored"), (False, "without-originals")):
            restored = run(stem, shell_restore(with_originals, stem=stem, root=outside))
            require(restored.returncode == 0, f"{stem} failed with the bundled consumer")
            report = json.loads(read(f"{stem}.json"))
            require(report["status"] == "passed" and report["sidecarSha256"] == checksum(read(SIDECAR)) and
                    fingerprint(read(f"{stem}.u16le")) == report["reconstruction"] == sidecar["reconstruction"],
                    f"{stem} reconstruction fingerprint differs")
            require(set(report["components"]) == set(sidecar["components"]), f"{stem} component set differs")
            for id, component in report["components"].items():
                comparison = component["originalComparison"]
                claimed = sidecar["components"][id]["originalComparison"]
                require((comparison == claimed and comparison["status"] == "passed" and comparison["verifiedSamples"] == 15984)
                        if with_originals else comparison["status"] == "not_run", f"unexpected original comparison for {id}")
        damaged = outside / "篡改 副本.jls"
        wire = read(STREAM)
        damaged.write_bytes(wire[:-1] + bytes([wire[-1] ^ 1]))
        declined = run("tamper", shell_restore(stream=damaged.name, stem="tamper", root=outside))
        require(declined.returncode != 0 and "fingerprint disagrees" in declined.stderr and
                not (outside / "tamper.u16le").exists() and not (outside / "tamper.json").exists(),
                "damaged JLS was not rejected with a clean final-output state")
    result.update(status="passed", inputPath="MoonJLS 冷启动 检查", absoluteArgumentsContainUnicodeAndSpaces=True,
                  expectedReconstruction=sidecar["reconstruction"],
                  memberCount=len(MEMBERS) + 1)
    return result


def run_build(args):
    require(not args.output.is_file(), "choose a new demo ZIP name")
    members = prepare_members(args)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="moonjls-demo-stage-", dir=args.output.parent) as folder:
        staged = Path(folder) / "candidate.zip"
        write_archive(staged, members)
        tested = cold_verify(staged)
        os.link(staged, args.output)
    return tested


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    release = modes.add_parser("build", help="assemble a new bundle and run the extracted candidate before publishing")
    for field in ("source-zip", "identity", "cli", "consumer", "fixture-dir", "jls", "sidecar",
                  "moon-toolchain-root", "simdutf-license", "output"):
        release.add_argument(f"--{field}", type=Path, required=True)
    verify = modes.add_parser("verify", help="cold-test a downloaded, independently extracted ZIP")
    verify.add_argument("--archive", type=Path, required=True)
    for mode in (release, verify):
        mode.add_argument("--receipt", type=Path, required=True)
    args = parser.parse_args()
    args.receipt.parent.mkdir(parents=True, exist_ok=True)
    # Reserve a new receipt before starting any verification or archive publication.
    with args.receipt.open("xb") as result_file:
        try:
            record = run_build(args) if args.mode == "build" else cold_verify(args.archive)
        except (BadZipFile, ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as error:
            result_file.write(json_data({"status": "failed", "reason": str(error), "mode": args.mode}))
            raise SystemExit(str(error)) from error
        result_file.write(json_data({**record, "mode": args.mode}))
    print(json.dumps({"status": record["status"], "archive": record["archive"], "members": record["memberCount"]}))


if __name__ == "__main__":
    main()
