#!/usr/bin/env python3
"""Native desktop build steps. Run after npm ci --ignore-scripts. Never publishes."""
from __future__ import annotations

import argparse
import gzip
import json
import os
import shutil
import subprocess
import sys
import tarfile
from pathlib import Path

import fetch_runtime
import mirror_gpl_sources

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
APP = REPO / "app"
MODULES = REPO / "node_modules"
RELEASE = APP / "release"
VERSION = mirror_gpl_sources.VERSION
PLATFORM = fetch_runtime.host_platform()
TARGETS = {
    "win-x64": (["--win", "nsis", "--x64"], RELEASE / f"Reel-Editor-Setup-{VERSION}-x64.exe"),
    "mac-arm64": (["--mac", "--arm64", "--dir"], RELEASE / "signed" / f"Reel-Editor-{VERSION}-arm64.dmg"),
    "linux-x64": (["--linux", "--x64", "--dir"], RELEASE / f"Reel-Editor-{VERSION}-linux-x64.tar.gz"),
}
FLAGS, INSTALLER = TARGETS[PLATFORM]
BUNDLE = REPO / "release" / "artifacts" / PLATFORM


def run(*args: str | Path, capture=False) -> str:
    result = subprocess.run([str(a) for a in args], check=True, cwd=REPO, encoding="utf-8",
                            stdout=subprocess.PIPE if capture else None)
    return result.stdout.strip() if capture else ""


def prepare() -> None:
    """Fail fast on a broken lock, tag, app or notice file before compiling FFmpeg."""
    for directory in (REPO, APP, REPO / "ai"):
        package = json.loads((directory / "package.json").read_text(encoding="utf-8"))
        if package["version"] != VERSION:
            raise SystemExit(f"Version mismatch in {directory}/package.json")
    if os.environ.get("GITHUB_REF_TYPE") == "tag" and os.environ.get("GITHUB_REF_NAME") != f"v{VERSION}":
        raise SystemExit(f"Expected the tag v{VERSION} for this version of Reel Editor")
    fetch_runtime.check_requirements()
    fetch_runtime.check_licenses()
    run(sys.executable, HERE / "gen_npm_notices.py", "--check")
    run("node", MODULES / "electron" / "install.js")
    run(shutil.which("npm.cmd" if os.name == "nt" else "npm") or "npm", "run", "build")


def archive_linux(source: Path, out: Path) -> None:
    # Normalize the builder's umask and avoid leaking its UID, user and paths.
    def attributes(entry: tarfile.TarInfo) -> tarfile.TarInfo:
        entry.uid = entry.gid = entry.mtime = 0
        entry.uname = entry.gname = ""
        if entry.issym():
            entry.mode = 0o777
        else:
            entry.mode = 0o755 if entry.isdir() or entry.mode & 0o111 else 0o644
        return entry

    for executable in ("reel-editor", "resources/deno/deno", "resources/ffmpeg/ffmpeg", "resources/ffmpeg/ffprobe",
                       "resources/python/bin/python3"):
        if not os.access(source / executable, os.X_OK):
            raise SystemExit(f"Missing executable in Linux package: {executable}")
    with out.open("wb") as raw, gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0, compresslevel=6) as gz:
        with tarfile.open(fileobj=gz, mode="w") as archive:
            archive.add(source, arcname="reel-editor", filter=attributes)


def package() -> None:
    """Assemble the runtime from local FFmpeg output and verified upstream inputs."""
    env = os.environ
    runtime = HERE / "runtime" / PLATFORM
    env.update(RS_REPO_ROOT=str(REPO), RS_RUNTIME_DIR=str(runtime), RS_APP_DIR=str(APP),
               RS_ENGINE_DIR=str(REPO / "engine"), RS_TEMPLATES_DIR=str(REPO / "templates"))
    mirror_gpl_sources.build()
    run(sys.executable, HERE / "fetch_runtime.py")
    config = run("node", HERE / "make-config.js", capture=True)
    dist = MODULES / "electron" / "dist"
    electron = json.loads((MODULES / "electron/package.json").read_text(encoding="utf-8"))["version"]
    if (dist / "version").read_text().strip().removeprefix("v") != electron:
        raise SystemExit("Electron version does not match node_modules. Run the prepare step.")
    run("node", MODULES / "electron-builder" / "cli.js", "--projectDir", APP, "--config", config,
        "--publish", "never", f"-c.electronVersion={electron}", f"-c.electronDist={dist.as_posix()}", *FLAGS)
    if PLATFORM == "mac-arm64":
        run("bash", HERE / "sign-mac.sh", "--adhoc")
    elif PLATFORM == "linux-x64":
        archive_linux(RELEASE / "linux-unpacked", INSTALLER)
    else:
        args = ("powershell.exe", "-NoProfile", "-NonInteractive", "-File")
        unpacked = RELEASE / "win-unpacked"
        run(*args, HERE / "check-win-unpacked.ps1", "-Unpacked", unpacked)
        if env.get("RS_WIN_SIGN") == "1":
            run(*args, HERE / "check-win-signatures.ps1", "-Unpacked", unpacked,
                "-Installer", INSTALLER, "-Publisher", env["RS_AZURE_PUBLISHER"])
    collect()


def collect() -> None:
    """Stage exactly the named native installer and source ZIP with their hashes."""
    mirror_gpl_sources.verify()
    BUNDLE.mkdir(parents=True, exist_ok=True)
    manifest = BUNDLE / "SHA256SUMS.txt"
    assets = [INSTALLER, mirror_gpl_sources.OUT]
    allowed = {p.name for p in [*assets, manifest]}
    if any(p.name not in allowed for p in BUNDLE.iterdir()):
        raise SystemExit(f"Unexpected files in {BUNDLE}. Choose a clean output folder.")
    lines = []
    for asset in assets:
        dest = BUNDLE / asset.name
        shutil.copyfile(asset, dest)
        lines.append(f"{fetch_runtime.sha256_of(dest)}  {dest.name}\n")
    manifest.write_text("".join(lines), encoding="utf-8", newline="\n")
    print(f"Ready in {BUNDLE}\n" + "".join(lines))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("step", choices=("prepare", "package", "collect"))
    args = parser.parse_args()
    os.environ.pop("ELECTRON_RUN_AS_NODE", None)
    os.environ["CSC_IDENTITY_AUTO_DISCOVERY"] = "false"
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    os.environ["ORT_DISABLE_TELEMETRY"] = "1"
    {"prepare": prepare, "package": package, "collect": collect}[args.step]()


if __name__ == "__main__":
    main()
