"""Install or check source-only dependencies inside engine/.venv. Called by setup.mjs."""
from __future__ import annotations

import argparse
import importlib.metadata as metadata
import importlib.util
import os
import re
import subprocess
import sys
import sysconfig
import tempfile
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
ENGINE = ROOT / "engine"
VENV = ENGINE / ".venv"
PACKAGING = ROOT / "packaging"
sys.path.insert(0, str(PACKAGING))
import fetch_runtime
import hash_requirements


def read_locks() -> tuple[list[str], list[str]]:
    # Reuse the installer pins, including pi-heif. Source development uses the
    # upstream faster-whisper package, so it also needs the matching PyAV wheel.
    if not hash_requirements.check():
        raise SystemExit("Stale installer lock. See docs/development.md.")
    optional = fetch_runtime.media_requirements().splitlines()
    lock = hash_requirements.OUT.read_text(encoding="utf-8").replace("\\\n", "")
    base = [line for line in lock.splitlines() if line and not line.startswith("#")
            and line.split("==")[0] not in fetch_runtime.MEDIA_WHEELS]
    dev = (TOOLS / "requirements-dev.hashed.txt").read_text(encoding="utf-8").replace("\\\n", "")
    names = set()
    for line in dev.splitlines():
        if not line or line.startswith("#"):
            continue
        match = re.fullmatch(r"([\w-]+)==([\d.]+)(?: +--hash=sha256:[0-9a-f]{64})+", line)
        if not match or match[1] in names:
            raise SystemExit("Unexpected entry in tools/requirements-dev.hashed.txt")
        names.add(match[1])
        if match[1] == "av" and ("av", match[2], "") not in hash_requirements.read_pins(ENGINE / "requirements.txt"):
            raise SystemExit("PyAV version must match engine/requirements.txt.")
        base.append(line)
    if names != {"av", "pytest", "iniconfig", "pluggy", "pygments"}:
        raise SystemExit("Unexpected source dependency list. See docs/development.md.")
    return base, optional


def python(*args: str) -> None:
    env = dict(os.environ, PIP_CONFIG_FILE=os.devnull, PIP_NO_INPUT="1", PIP_DISABLE_PIP_VERSION_CHECK="1")
    subprocess.run([sys.executable, "-B", "-s", "-E", "-X", "utf8", *args], cwd=ROOT, check=True, env=env)


def pip(*args: str) -> None:
    python("-I", "-m", "pip", "--isolated", "--require-virtualenv", "--disable-pip-version-check", *args)


def link_source() -> None:
    # A plain relative path makes python -m reelengine work from the repo root
    # and in subprocesses. No copied sources, executable .pth line or build backend.
    site = Path(sysconfig.get_path("purelib")).resolve()
    if not site.is_relative_to(VENV.resolve()):
        raise SystemExit("Refusing to write outside engine/.venv.")
    link = site / "reeleditor_source.pth"
    relative = os.path.relpath(ENGINE, site)
    if link.is_symlink() or (link.exists() and link.read_text(encoding="ascii").strip() != relative):
        raise SystemExit("Unexpected source link. Move engine/.venv aside and rerun setup.")
    if not link.exists():
        with link.open("x", encoding="ascii") as stream:
            print(relative, file=stream)
    sys.path.append(str(ENGINE))  # Subsequent processes read the path on startup.


def install(base: list[str], music: bool) -> None:
    # An existing uv environment may not have pip. Only bootstrap from the
    # interpreter's bundled wheels. Never download a pip bootstrap script.
    if importlib.util.find_spec("pip") is None:
        python("-I", "-m", "ensurepip")
    flags = ("install", "--no-input", "--no-deps", "--require-hashes", "--only-binary=:all:")
    with tempfile.TemporaryDirectory(prefix="reel-editor-") as temp:
        lock = Path(temp) / "source.hashed.txt"
        lock.write_text("\n".join(base) + "\n", encoding="utf-8")
        pip(*flags, "--index-url=https://pypi.org/simple", "-r", str(lock))
    if music:
        python("packaging/fetch_runtime.py", "--media-tools-only")
        pip(*flags, "--no-index", "--find-links=packaging/cache", "-r", "packaging/cache/media-tools.hashed.txt")
    link_source()


def verify(lines: list[str], music: bool) -> None:
    from packaging.requirements import Requirement

    for line in lines:
        req = Requirement(line.split("--hash", 1)[0].strip())
        if req.marker and not req.marker.evaluate():
            continue
        if metadata.version(req.name) not in req.specifier:
            raise SystemExit(f"Version mismatch for {req}. Rerun setup.")
    if music:
        entry = fetch_runtime.MEDIA_TOOLS["deno"]["platforms"][fetch_runtime.host_platform()]
        exe = fetch_runtime.CACHE / "deno" / entry["executable"]
        if not exe.is_file() or fetch_runtime.sha256_of(exe) != entry["executableSha256"] or not os.access(exe, os.X_OK):
            raise SystemExit("Missing or modified Deno. Rerun setup with --with-music.")
        import yt_dlp, yt_dlp_ejs

    import reelengine  # forces offline model and telemetry settings before library imports
    if Path(reelengine.__file__).resolve().parent != ENGINE / "reelengine":
        raise SystemExit("The interpreter loaded a different reelengine. Use this checkout's engine/.venv.")
    import av, ctranslate2, cv2, faster_whisper, jsonschema, numpy, pi_heif, PIL, pytest
    print(f"Checked CPython {sys.version.split()[0]}, Reel Editor engine {reelengine.__version__}"
          + (" and optional music tools." if music else "."), flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--with-music", action="store_true")
    args = parser.parse_args()
    if (sys.version_info[:2] != (3, 11) or sys.implementation.name != "cpython" or sys.maxsize < 2**32
            or sys.prefix == sys.base_prefix or Path(sys.prefix).resolve() != VENV.resolve()
            or VENV.is_symlink() or re.search(r"(?im)^include-system-site-packages\s*=\s*true",
                                               (VENV / "pyvenv.cfg").read_text(encoding="utf-8"))):
        raise SystemExit("Use a private 64-bit CPython 3.11 engine/.venv. Move an incompatible environment aside and rerun setup.")
    base, optional = read_locks()
    if not args.check:
        install(base, args.with_music)
        pip("check")
    verify(base + (optional if args.with_music else []), args.with_music)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ImportError, subprocess.CalledProcessError) as exc:
        raise SystemExit(f"Source environment check failed: {exc}. See docs/development.md.") from exc
