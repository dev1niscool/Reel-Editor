#!/usr/bin/env python3
"""Build or verify the corresponding-source ZIP distributed alongside every installer."""
from __future__ import annotations

import argparse
import hashlib
import json
import zipfile
from pathlib import Path

from fetch_runtime import CACHE, HERE, REPO, download, sha256_of

VERSION = json.loads((REPO / "app/package.json").read_text(encoding="utf-8"))["version"]
OUT = REPO / "release" / "sources" / f"Reel-Editor-{VERSION}-sources.zip"
RECIPE = HERE / "ffmpeg"
# Additional source for replaceable shared libraries in the OpenCV and pi-heif wheels.
EXTRA = {
    "ffmpeg-7.1.6.tar.xz.asc": (
        "https://ffmpeg.org/releases/ffmpeg-7.1.6.tar.xz.asc",
        "70059e1c3c48ccc11ab245c8d57c3d76b2ceb714ab797b0d4037346a1f15c1cd"),
    "ffmpeg-9.0.2.tar.xz": (
        "https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz",
        "8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e"),
    "ffmpeg-9.0.2.tar.xz.asc": (
        "https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz.asc",
        "d617fd94ea354dadd2a8bb16243d37c44e1e9729b06b6ad58fe30bfb0fa943f2"),
    "opencv-python-5.1.0.95.tar.gz": (
        "https://github.com/opencv/opencv-python/archive/refs/tags/95.tar.gz",
        "46ea292eca19af3a89cfe5874fe47ff239be1a6c3bdcbd76ce0895f87f779d90"),
    "pillow_heif-1.4.0.tar.gz": (
        "https://github.com/bigcat88/pillow_heif/archive/refs/tags/v1.4.0.tar.gz",
        "0fe5b31902295029579e7e178fd64bef906dcb3a7c47519714638c2ff50ea4e4"),
    "libheif-1.23.0.tar.gz": (
        "https://github.com/strukturag/libheif/releases/download/v1.23.0/libheif-1.23.0.tar.gz",
        "4c9182b18897617182eed12ab5eb9f9d855b3aa3a736d6bdb31abc034ec7d393"),
    "libde265-1.1.0.tar.gz": (
        "https://github.com/strukturag/libde265/releases/download/v1.1.0/libde265-1.1.0.tar.gz",
        "afc19dd28e2fc523de5952bba5224ee1d28e286c72436d2843df126cca1181fd"),
}


def inputs() -> tuple[dict[str, bytes], dict[str, tuple[str, str]]]:
    files = [RECIPE / name for name in ("README.md", "sources.txt", "build.sh", "pack.py", "__init__.py", "build-tools-requirements.txt")]
    files += [REPO / "THIRD_PARTY.md", REPO / "LICENSE", HERE / "whisper_audio.py", HERE / "fetch_runtime.py",
              HERE / "mirror_gpl_sources.py", HERE / "requirements-runtime.hashed.txt", HERE / "media-tools.json",
              HERE / "licenses" / "media-tools.txt"]
    recipe = {p.relative_to(REPO).as_posix(): p.read_bytes().replace(b"\r\n", b"\n") for p in files}
    sources = {}
    for line in (RECIPE / "sources.txt").read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#"):
            continue
        _, name, digest, url, _, _ = line.split("\t")
        sources[f"packaging/ffmpeg/src/{name}"] = (url, digest)
    sources.update({f"sources/{name}": item for name, item in EXTRA.items()})
    sums = {name: hashlib.sha256(data).hexdigest() for name, data in recipe.items()}
    sums.update({name: digest for name, (_, digest) in sources.items()})
    recipe["SHA256SUMS.txt"] = "".join(f"{sums[name]}  {name}\n" for name in sorted(sums)).encode()
    return recipe, sources


def write_entry(z: zipfile.ZipFile, name: str, data: bytes) -> None:
    # Archives are already compressed. Fixed attributes produce identical ZIPs
    # on Windows, macOS and Linux, so releases need just one source companion.
    entry = zipfile.ZipInfo(name)
    entry.create_system = 3
    entry.external_attr = (0o100755 if name.endswith(".sh") else 0o100644) << 16
    z.writestr(entry, data)


def build() -> None:
    recipe, sources = inputs()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    tmp = OUT.with_suffix(".part")
    with zipfile.ZipFile(tmp, "w") as z:
        for name, data in sorted(recipe.items()):
            write_entry(z, name, data)
        for name, (url, digest) in sorted(sources.items()):
            base = Path(name).name
            # Reuse only verified files from the native FFmpeg build.
            local = CACHE / "ffmpeg" / "src" / base
            if not local.is_file() or sha256_of(local) != digest:
                local = download({"file": base, "url": url, "sha256": digest})
            write_entry(z, name, local.read_bytes())
    verify(tmp)
    tmp.replace(OUT)


def verify(path: Path = OUT) -> None:
    recipe, sources = inputs()
    with zipfile.ZipFile(path) as z:
        if sorted(z.namelist()) != sorted([*recipe, *sources]):
            raise SystemExit(f"Missing or extra source entries in {path}")
        for name, data in recipe.items():
            if z.read(name) != data:
                raise SystemExit(f"Stale recipe in {path}: {name}")
        for name, (_, digest) in sources.items():
            if hashlib.sha256(z.read(name)).hexdigest() != digest:
                raise SystemExit(f"Source checksum mismatch in {path}: {name}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify the existing source archive offline")
    if parser.parse_args().check:
        verify()
    else:
        build()
    print(f"{sha256_of(OUT)}  {OUT}")
