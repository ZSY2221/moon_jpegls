"""Consume the frozen MoonJLS planner ZIP in a fresh project outside the checkout."""

import argparse
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
from tempfile import mkdtemp
from threading import Thread
from urllib.parse import unquote
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
MODULE = "ZSY2221/moon_jpegls"
METADATA = f"/api/v0/registry/modules/{MODULE}"
MAX_ARCHIVE_BYTES = 16 * 1024 * 1024
PROBE = r"""///|
fn main {
  let budgets : Array[@raster.RasterScanBudget] = [
    { id: 11, scale: "-0.25", offset: "0", epsilon: "0.74999999999999" },
    { id: 4, scale: "0.5", offset: "0", epsilon: "1.50" },
    { id: 19, scale: "1.5", offset: "0", epsilon: "0" },
  ]
  let groups : Array[@raster.RasterScanGroup] = [
    { component_ids: [11, 4], interleave: 2 },
    { component_ids: [19], interleave: 0 },
  ]
  let plans = @raster.plan_raster_scans(144, 111, 16, 65535, budgets, manual=Some(groups)) catch {
    error => abort("public planner rejected the exact-budget probe: \{error}")
  }
  guard plans.map(plan => plan.id) == [
    "p-0-2-11_0-3-4_0-0-19", "p-1-0-11-4-19", "p-2-0-11-4-19", "p-2-2-11-4_0-0-19",
  ] else { abort("unexpected public planner candidates") }
  guard plans[0].scans.map(scan => scan.near) == [2, 3, 0] else {
    abort("independent scans did not preserve each exact budget")
  }
  guard plans[1].scans[0].near == 0 && plans[1].scans[0].limiting_component_ids == [19] else {
    abort("shared scan did not honor the strictest budget")
  }
  guard plans[3].scans.map(scan => scan.near) == [2, 0] &&
    plans[3].scans.map(scan => scan.limiting_component_ids) == [[11], [19]] &&
    plans[3].components.map(component => component.physical_error_bound) == ["0.5", "1", "0"] else {
    abort("manual scans did not honor the v2 contract")
  }
  let tied = @raster.plan_raster_scans(144, 111, 16, 65535, [
    budgets[0],
    { id: 4, scale: "0.5", offset: "0", epsilon: "1.00" },
    budgets[2],
  ]) catch { error => abort("public planner rejected tied limits: \{error}") }
  guard tied.any(plan => plan.strategy == "equal-sample" && plan.scans[0].limiting_component_ids == [11, 4]) else {
    abort("both members with the same limit must be credited")
  }
  println("independent=2,3,0 shared=0 manual=2,0 tied=11,4")
}
"""
EXPECTED = "independent=2,3,0 shared=0 manual=2,0 tied=11,4"


def check(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return sha256(data).hexdigest()


def read_bounded(path, cap):
    with path.open("rb") as file:
        data = file.read(cap + 1)
    check(0 < len(data) <= cap, f"{path.name} has invalid size")
    return data


def loopback(archive, version, requests):
    metadata = json.dumps({"module": MODULE, "version": version, "visibility": "PUBLIC",
                           "deps": {}, "checksum": digest(archive)}).encode()
    package = f"/user/{MODULE}/{version}.zip"

    class Registry(BaseHTTPRequestHandler):
        def do_GET(self):
            path = unquote(self.path)
            if path in (METADATA, f"{METADATA}?version={version}"):
                status, content_type, data = 200, "application/json", metadata
            elif path == package:
                status, content_type, data = 200, "application/zip", archive
            else:
                status, content_type, data = 404, "text/plain", b"not found"
            requests.append({"path": path, "httpStatus": status, "sha256": digest(data)})
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *_):
            pass

    return ThreadingHTTPServer(("127.0.0.1", 0), Registry)


def verify(args, receipt):
    version = args.version
    source = args.package_source
    archive = read_bounded(args.archive, MAX_ARCHIVE_BYTES)
    receipt["archive"] = {"bytes": len(archive), "sha256": digest(archive)}
    receipt["packageSource"] = source
    git = ["git", "-C", str(ROOT)] if args.git_dir is None else ["git", "--git-dir", str(args.git_dir.resolve())]
    receipt["gitTree"] = subprocess.check_output([*git, "show", "-s", "--format=%T", source], text=True).strip()
    required = {"moon.mod", "raster/moon.pkg", "raster/plan.mbt", "raster/budget.mbt", "core/moon.pkg"}
    with ZipFile(args.archive) as zip_file:
        files = [info.filename for info in zip_file.infolist() if not info.is_dir()]
        check(len(files) == len(set(files)) and required.issubset(files), "planner ZIP inventory is incomplete")
        check(all(not PurePosixPath(name).is_absolute() and ".." not in PurePosixPath(name).parts and "\\" not in name
                  for name in files), "invalid ZIP member path")
        manifest = zip_file.read("moon.mod").decode()
        check(f'name = "{MODULE}"' in manifest and f'version = "{version}"' in manifest, "incorrect package manifest")
        source_files = {
            name: digest(zip_file.read(name)) for name in sorted(required | {
                name for name in files if name.startswith(("core/", "raster/"))})
        }
    for name, sha in source_files.items():
        blob = subprocess.check_output([*git, "show", f"{source}:{name}"])
        check(digest(blob) == sha, f"archive {name} differs from frozen Git source")
    receipt["archive"]["checkedSourceFiles"] = source_files

    root = Path(mkdtemp(prefix=f"moonjls-planner-{args.mode}-")).resolve()
    check(not root.is_relative_to(ROOT), "independent project must be outside the repository")
    project, moon_home = root / "consumer", root / "moon-home"
    project.mkdir()
    moon_home.mkdir()
    check(not any((folder / "moon.work").exists() for folder in [project, *project.parents]), "unexpected workspace")
    receipt["isolation"] = {"workspace": "external", "freshMoonHome": True, "dependencyCache": "off"}
    (project / "main.mbt").write_text(PROBE, encoding="utf-8", newline="\n")
    (project / "moon.mod").write_text('name = "independent/moonjls_planner_consumer"\nversion = "0.1.0"\n')
    (project / "moon.pkg").write_text(f'import {{\n  "{MODULE}/raster" @raster,\n}}\npkgtype(kind: "executable")\n')
    receipt["consumerSourceSha256"] = digest((project / "main.mbt").read_bytes())
    moon = Path(shutil.which(args.moon) or args.moon).resolve(strict=True)
    env = {key: value for key, value in os.environ.items() if not key.startswith(("MOON_", "MOONCAKES"))}
    env.update(MOON_HOME=str(moon_home), MOON_TOOLCHAIN_ROOT=str(moon.parent.parent),
               MOON_REGISTRY_API="1", MOON_DEP_CACHE="off")

    def command(label, argv):
        process = subprocess.run([str(x) for x in argv], cwd=project, env=env, capture_output=True,
                                 text=True, encoding="utf-8", errors="replace", timeout=180)
        receipt["commands"].append({"step": label, "exitCode": process.returncode,
                                    "stdout": process.stdout.replace(str(root), "<external>"),
                                    "stderr": process.stderr.replace(str(root), "<external>")})
        if process.returncode:
            raise RuntimeError(f"{label} failed with exit code {process.returncode}")
        return process.stdout

    coordinate = f"{MODULE}@{version}"
    command("toolchain", [moon, "version", "--all"])
    if args.mode == "offline":
        requests = receipt["loopbackRequests"] = []
        with loopback(archive, version, requests) as registry:
            origin = f"http://127.0.0.1:{registry.server_port}"
            (moon_home / "config.json").write_text(json.dumps(
                {"api": origin, "download": origin, "index": str(moon_home / "unused")}))
            server = Thread(target=registry.serve_forever, daemon=True)
            server.start()
            try:
                command("offline-loopback-install", [moon, "add", coordinate])
            finally:
                registry.shutdown()
                server.join()
        check(any(request["path"] == f"/user/{MODULE}/{version}.zip" and request["httpStatus"] == 200
                  for request in requests), "fresh consumer did not download the local frozen archive")
    else:
        curl = shutil.which("curl.exe") or shutil.which("curl")
        check(curl is not None, "curl is required for anonymous registry verification")

        def download(label, url, filename, cap):
            target = root / filename
            command(label, [curl, "--silent", "--show-error", "--location", "--fail", "--retry", "2",
                            "--max-time", "25", "--max-filesize", str(cap), "--output", target, url])
            return read_bounded(target, cap)

        meta_url = f"https://mooncakes.io{METADATA}?version={version}"
        archive_url = f"https://download.mooncakes.io/user/{MODULE}/{version}.zip"
        registry = json.loads(download("anonymous-metadata", meta_url, "registry.json", 65536))
        check(registry["module"] == MODULE and registry["version"] == version and registry["visibility"] == "PUBLIC"
              and registry["yanked"] is False, "public registry metadata does not identify the expected module")
        downloaded = download("anonymous-archive", archive_url, "public.zip", MAX_ARCHIVE_BYTES)
        check(downloaded == archive and registry["checksum"] == digest(archive), "public ZIP differs from frozen ZIP")
        receipt["registry"] = {"metadataUrl": meta_url, "archiveUrl": archive_url, "checksum": registry["checksum"]}
        command("fresh-online-install", [moon, "add", coordinate])

    graph = json.loads(command("dependency-graph", [moon, "tree", "--json"]))
    package = next((item for item in graph["modules"] if item["name"] == MODULE), None)
    check(package == {"name": MODULE, "version": version, "source": {"kind": "registry"}, "workspace_member": False},
          "dependency did not resolve through the isolated registry install")
    installed = project / ".mooncakes" / MODULE
    for name, sha in source_files.items():
        check(digest((installed / name).read_bytes()) == sha, f"installed {name} differs from frozen ZIP")
    receipt["dependency"] = package
    receipt["targets"] = {}
    for target in ("native", "js", "wasm-gc"):
        output = command(target, [moon, "run", "--release", "--frozen", "--deny-warn", "-j", "1", "--target", target, "."])
        check(output.strip() == EXPECTED, f"unexpected planner result from {target}")
        receipt["targets"][target] = {"status": "passed", "result": output.strip()}


def main():
    parser = argparse.ArgumentParser(description=__doc__, epilog=
        "For offline verification, create the ZIP with moon package --frozen from a frozen git archive. "
        "After publication, pass the same ZIP to --mode public; the verifier downloads and independently installs it. "
        "Run with MoonBit, Node.js, and a Native C compiler available (for example CC=gcc in WSL).")
    parser.add_argument("--mode", choices=("offline", "public"), required=True)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--package-source", required=True, help="frozen Git commit identity")
    parser.add_argument("--git-dir", type=Path, help="common Git directory for a Windows-linked WSL worktree")
    parser.add_argument("--moon", default="moon")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", args.version):
        parser.error("--version must be a numeric release version")
    if not re.fullmatch(r"[a-f0-9]{40}", args.package_source):
        parser.error("--package-source must be a full lowercase Git commit ID")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    if args.out.exists():
        parser.error("choose a new receipt file")
    receipt = {"status": "running", "mode": args.mode, "module": MODULE, "version": args.version, "commands": []}
    try:
        verify(args, receipt)
        receipt["status"] = "passed"
    except Exception as error:
        receipt.update(status="failed", error=f"{type(error).__name__}: {error}")
        raise
    finally:
        with args.out.open("x", encoding="utf-8") as file:
            json.dump(receipt, file, indent=2)
            file.write("\n")
    print("Independent planner verification passed for Native, JS and Wasm GC")


if __name__ == "__main__":
    main()
