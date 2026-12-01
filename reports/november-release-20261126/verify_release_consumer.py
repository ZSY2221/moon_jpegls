"""Consume a MoonJLS archive outside the repository through loopback or public Mooncakes."""
import argparse
from contextlib import contextmanager
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import quote, unquote
from zipfile import ZipFile


MODULE = "ZSY2221/moon_jpegls"
REGISTRY = "https://mooncakes.io"
DOWNLOAD = "https://download.mooncakes.io"
API_PATH = f"/api/v0/registry/modules/{MODULE}"
UNSHIPPED = (".evidence/", ".tools/", "reports/", "submission/", "REVIEW_EVIDENCE/",
             "sdk/generated/", "web/dist/", "_build/", ".mooncakes/")


def digest(data):
    return sha256(data).hexdigest()


def request(url):
    curl = shutil.which("curl.exe") or shutil.which("curl")
    if curl is None:
        raise RuntimeError("curl is required for the anonymous registry and archive check")
    with TemporaryDirectory(prefix="moonjls-registry-http-") as directory:
        body = Path(directory) / "response"
        result = subprocess.run(
            [curl, "--location", "--silent", "--show-error", "--fail", "--retry", "2",
             "--retry-all-errors", "--max-time", "30", "--output", str(body),
             "--write-out", "%{http_code}", url],
            capture_output=True, timeout=100,
        )
        if result.returncode:
            raise RuntimeError(f"Anonymous HTTPS request failed: {result.stderr.decode(errors='replace')}")
        return int(result.stdout), body.read_bytes()


@contextmanager
def candidate_registry(archive, version, paths):
    metadata = json.dumps({"module": MODULE, "version": version, "visibility": "PUBLIC",
                           "deps": {}, "checksum": digest(archive)}).encode()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            path = unquote(self.path)
            if path in {API_PATH, f"{API_PATH}?version={version}"}:
                code, media, data = 200, "application/json", metadata
            elif path == f"/user/{MODULE}/{version}.zip":
                code, media, data = 200, "application/zip", archive
            else:
                code, media, data = 404, "text/plain", b"not present"
            paths.append({"path": path, "httpStatus": code, "sha256": digest(data)})
            self.send_response(code)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Content-Type", media)
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


def archive_contents(data, version):
    with ZipFile(BytesIO(data)) as archive:
        names = [name.replace("\\", "/") for name in archive.namelist() if not name.endswith("/")]
        assert len(names) == len(set(names))
        assert all(not name.startswith(UNSHIPPED) for name in names)
        required = {"moon.mod", "LICENSE", "THIRD_PARTY_NOTICES", "core/moon.pkg", "core/image.mbt",
                    "core/decoder.mbt", "core/encoder.mbt"}
        assert required.issubset(names)
        manifest = archive.read("moon.mod").decode()
        assert f'name = "{MODULE}"' in manifest
        assert f'version = "{version}"' in manifest
        assert 'license = "BSD-3-Clause"' in manifest
        assert 'import' not in manifest
        signed_paths = required | {name for name in names if name.startswith(("core/", "raster/"))}
        return {"bytes": len(data), "sha256": digest(data), "entries": len(names), "manifest": manifest,
                "fileSha256": {name: digest(archive.read(name)) for name in sorted(signed_paths)}}


def run(args, temporary, report):
    win_moon = Path(shutil.which(args.moon) or args.moon).resolve(strict=True)
    app = temporary / "app"
    win_home = temporary / "windows-moon-home"
    for folder in (app, win_home):
        folder.mkdir()
    assert all(not (directory / "moon.work").exists() for directory in [app, *app.parents])
    app_manifest = app / "moon.mod"
    app_manifest.write_text('name = "independent/moonjls_release_probe"\nversion = "0.1.0"\n',
                            newline="\n", encoding="utf-8")
    imports = [f'"{MODULE}/core" @jls']
    if args.raster:
        imports.append(f'"{MODULE}/raster" @raster')
    (app / "moon.pkg").write_text(
        "import {\n  " + ",\n  ".join(imports) + '\n}\npkgtype(kind: "executable")\n',
        encoding="utf-8")
    shutil.copyfile(args.consumer, app / "main.mbt")
    assert not (app / ".mooncakes").exists()
    report["consumerSourceSha256"] = digest((app / "main.mbt").read_bytes())
    env = {key: value for key, value in os.environ.items() if not key.startswith(("MOON_", "MOONCAKES"))}
    env.update(MOON_HOME=str(win_home), MOON_TOOLCHAIN_ROOT=str(win_moon.parent.parent),
               MOON_REGISTRY_API="1", MOON_DEP_CACHE="off")
    report["isolation"] = {"freshDirectory": True, "cacheDisabled": True, "onlyPublishedCoordinate": True,
                           "sameFreshInstallForAllThreeTargets": True, "workspaceOverrides": False}
    wsl = ["wsl.exe", "--distribution", args.wsl_distro, "--exec"]

    def redact(value):
        slashed = str(temporary).replace("\\", "/")
        wsl_temp = f"/mnt/{slashed[0].lower()}{slashed[2:]}"
        for path in (str(temporary), slashed, wsl_temp):
            value = value.replace(path, "<isolated>")
        return value

    def command(label, argv, cwd=app, expected_error=None):
        completed = subprocess.run([str(item) for item in argv], cwd=cwd, env=env, capture_output=True,
                                   text=True, encoding="utf-8", errors="replace", timeout=150)
        report["commands"].append({"step": label, "command": [redact(str(item)) for item in argv],
                                   "exitCode": completed.returncode, "stdout": redact(completed.stdout),
                                   "stderr": redact(completed.stderr)})
        if expected_error:
            assert completed.returncode != 0 and expected_error in completed.stderr, (
                f"{label} did not reject as expected: {redact(completed.stderr)}")
            return completed.stderr
        if completed.returncode != 0:
            raise RuntimeError(f"{label} exited {completed.returncode}: {redact(completed.stderr)}")
        return completed.stdout

    archive = args.archive.read_bytes()
    validated = archive_contents(archive, args.version)
    if args.raster:
        assert "raster/moon.pkg" in validated["fileSha256"]
    report["candidateArchive"] = validated
    coordinate = f"{MODULE}@{args.version}"
    if args.mode == "public":
        report["registryMode"] = "public"
        metadata_url = f"{REGISTRY}{API_PATH}?version={quote(args.version)}"
        status, raw = request(metadata_url)
        info = json.loads(raw)
        assert info["module"] == MODULE and info["version"] == args.version and info["visibility"] == "PUBLIC"
        download_url = f"{DOWNLOAD}/user/{MODULE}/{quote(args.version)}.zip"
        download_status, downloaded = request(download_url)
        official = archive_contents(downloaded, args.version)
        assert info["checksum"] == official["sha256"] == validated["sha256"]
        report["registry"] = {"metadataUrl": metadata_url, "metadataStatus": status, "metadata": info,
                              "downloadUrl": download_url, "downloadStatus": download_status,
                              "archiveSha256": official["sha256"]}
        command("public-moon-add", [win_moon, "add", coordinate])
    else:
        report["registryMode"] = "offline-candidate-loopback"
        paths = report["loopbackRequests"] = []
        with candidate_registry(archive, args.version, paths) as address:
            (win_home / "config.json").write_text(json.dumps({
                "api": address, "download": address, "index": str(win_home / "unused-index"),
            }), encoding="utf-8")
            command("loopback-moon-add", [win_moon, "add", coordinate])
        assert any(p["path"] == f"/user/{MODULE}/{args.version}.zip" and p["sha256"] == validated["sha256"]
                   for p in paths)

    installed = app / ".mooncakes" / MODULE
    assert installed.is_dir() and not installed.is_symlink()
    actual = {name: digest((installed / name).read_bytes()) for name in validated["fileSha256"]}
    assert actual == validated["fileSha256"]
    report["installedSourceMatchesPackage"] = True
    report["consumerManifest"] = app_manifest.read_text(encoding="utf-8")
    assert f'"{coordinate}"' in report["consumerManifest"]
    report["consumerDependencyGraph"] = json.loads(command("graph", [win_moon, "tree", "--json"]))

    results = report["backends"] = {}
    for target in ("js", "wasm-gc"):
        results[target] = command(target, [win_moon, "run", "--release", "--frozen", "--target", target, "."])
    posix_app = command("wsl-path-app", [*wsl, "wslpath", "-a", str(app)]).strip()
    # Native uses the same installed archive and the corresponding freshly populated
    # resolver metadata. A separate empty WSL metadata cache fails --frozen.
    posix_home = command("wsl-path-home", [*wsl, "wslpath", "-a", str(win_home)]).strip()
    assert posix_app.startswith("/mnt/") and posix_home.startswith("/mnt/")
    results["native"] = command(
        "native", ["wsl.exe", "--distribution", args.wsl_distro, "--cd", posix_app, "--exec",
                   "env", "-u", "MOON_WORK", "-u", "MOONCAKES_REGISTRY", "-u", "MOON_REGISTRY_CACHE",
                   f"MOON_HOME={posix_home}", f"MOON_TOOLCHAIN_ROOT={args.wsl_moon.rsplit('/bin/', 1)[0]}",
                   "MOON_REGISTRY_API=1", "MOON_DEP_CACHE=off", args.wsl_moon, "run", "--release",
                   "--frozen", "--target", "native", "."],
    )
    assert results["native"] == results["js"] == results["wasm-gc"]
    assert len(results["native"].splitlines()) == args.expect_lines

    if args.restore_artifacts:
        restore_suite(args, app, report, command, wsl, posix_app, posix_home)

def restore_suite(args, app, report, command, wsl, posix_app, posix_home):
    example = Path(__file__).resolve().parents[2] / "examples" / "raster-restore"
    host = app / "restore_cli"
    host.mkdir()
    for name in ("main.mbt", "moon.pkg", "restore.py"):
        shutil.copyfile(example / name, host / name)
    core_env = ["env", "-u", "MOON_WORK", "-u", "MOONCAKES_REGISTRY", "-u", "MOON_REGISTRY_CACHE",
                f"MOON_HOME={posix_home}", f"MOON_TOOLCHAIN_ROOT={args.wsl_moon.rsplit('/bin/', 1)[0]}",
                "MOON_REGISTRY_API=1", "MOON_DEP_CACHE=off"]
    linux = [wsl[0], *wsl[1:3], "--cd", posix_app, "--exec"]
    command("build-external-restore", [*linux, *core_env, args.wsl_moon, "build", "restore_cli",
                                       "--target", "native", "--release", "--frozen", "--deny-warn", "-j", "2"])
    native = "_build/native/release/build/restore_cli/restore_cli.exe"
    assert (app / native).is_file()
    inputs = app / "rasters"
    inputs.mkdir()
    outcomes = report["realFileRestore"] = {}

    def restore(label, wire, sidecar, original=None, expected_error=None, raw_sidecar=None):
        target = inputs / label
        target.mkdir()
        (target / "input.jls").write_bytes(wire)
        sidecar_bytes = raw_sidecar if raw_sidecar is not None else json.dumps(sidecar).encode("utf-8")
        (target / "input.raster.json").write_bytes(sidecar_bytes)
        relative = f"rasters/{label}"
        argv = [*linux, "/usr/bin/python3", "restore_cli/restore.py", "--consumer", native,
                "--jls", f"{relative}/input.jls", "--sidecar", f"{relative}/input.raster.json",
                "--out", f"{relative}/restored.raw", "--report", f"{relative}/verification.json"]
        if original:
            shutil.copyfile(original, target / "original.pgm")
            argv += ["--original", f"{relative}/original.pgm"]
        command(f"restore-{label}", argv, expected_error=expected_error)
        if expected_error:
            assert not (target / "restored.raw").exists() and not (target / "verification.json").exists()
            outcomes[label] = {"status": "rejected_as_expected", "message": expected_error}
        else:
            result = json.loads((target / "verification.json").read_bytes())
            assert digest((target / "restored.raw").read_bytes()) == sidecar["reconstruction"]["sha256"]
            assert result["originalComparison"]["status"] == ("passed" if original else "not_run")
            outcomes[label] = result

    for name in ("nasa-lossless", "nasa-near", "custom-lossless", "custom-near"):
        source = args.nasa_pgm if name.startswith("nasa") else args.custom_pgm
        wire = (args.restore_artifacts / f"{name}.jls").read_bytes()
        raw_sidecar = (args.restore_artifacts / f"{name}.raster.json").read_bytes()
        sidecar = json.loads(raw_sidecar)
        restore(name, wire, sidecar, source, raw_sidecar=raw_sidecar)

    restore("without-original", wire, sidecar)
    altered = json.loads(json.dumps(sidecar))
    altered["original"]["bytes"] = 1
    restore("impossible-original-size", wire, altered, expected_error="original size disagrees")
    altered = json.loads(json.dumps(sidecar))
    altered["calibration"]["unit"] = "unknown"
    restore("unknown-unit", wire, altered, expected_error="missing or invalid unit")
    altered = json.loads(json.dumps(sidecar))
    altered["codestream"]["sha256"] = "0" * 64
    restore("wrong-hash", wire, altered, expected_error="JPEG-LS SHA-256 disagrees")
    altered = json.loads(json.dumps(sidecar))
    raster = altered["raster"]
    raster["width"], raster["height"] = raster["height"], raster["width"]
    restore("wrong-shape", wire, altered, expected_error="frame disagrees")
    altered = json.loads(json.dumps(sidecar))
    altered["raster"]["byteOrder"] = "big"
    restore("wrong-representation", wire, altered, expected_error="unsupported output representation")
    for name, malformed, expected_error in (
        ("truncated", wire[:-1], "Truncated"), ("trailing", wire + b"\x00", "trailing bytes")
    ):
        altered = json.loads(json.dumps(sidecar))
        altered["codestream"] = {"bytes": len(malformed), "sha256": digest(malformed)}
        restore(name, malformed, altered, expected_error=expected_error)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", required=True, choices=("offline", "public"))
    parser.add_argument("--version", default="0.1.0")
    parser.add_argument("--raster", action="store_true", help="Import and verify the public raster package")
    parser.add_argument("--restore-artifacts", type=Path, help="Directory with four workbench-download sets")
    parser.add_argument("--nasa-pgm", type=Path)
    parser.add_argument("--custom-pgm", type=Path)
    parser.add_argument("--moon", default="moon")
    parser.add_argument("--wsl-distro", default="OpenAtom-Validation-2204-20261120")
    parser.add_argument("--wsl-moon", default="/root/.moon/bin/moon")
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--consumer", default=Path(__file__).with_name("release_consumer.mbt"), type=Path)
    parser.add_argument("--expect-lines", default=7, type=int)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    if args.restore_artifacts and not (args.raster and args.nasa_pgm and args.custom_pgm):
        parser.error("--restore-artifacts requires --raster, --nasa-pgm and --custom-pgm")
    report = {"module": MODULE, "version": args.version, "mode": args.mode, "commands": []}
    try:
        with TemporaryDirectory(prefix="clean-moonjls-external-", ignore_cleanup_errors=True) as path:
            run(args, Path(path).resolve(), report)
        report["verdict"] = "passed"
    except Exception as error:
        report["verdict"] = "failed"
        report["error"] = str(error)
        raise
    finally:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    for target, stdout in report["backends"].items():
        print(f"{target} passed")
        print(stdout, end="")


if __name__ == "__main__":
    main()
