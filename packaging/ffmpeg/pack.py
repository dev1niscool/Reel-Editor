#!/usr/bin/env python3
"""Archive a native FFmpeg build with fixed ZIP metadata and a local input manifest."""
import hashlib
import json
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent


def recipe():
    return {name: hashlib.sha256((HERE / name).read_bytes().replace(b"\r\n", b"\n")).hexdigest()
            for name in ("build.sh", "sources.txt", "pack.py", "build-tools-requirements.txt")}


def write(z, name, data, executable=False):
    entry = zipfile.ZipInfo(name)
    entry.create_system = 3
    entry.compress_type = zipfile.ZIP_DEFLATED
    entry.external_attr = (0o100755 if executable else 0o100644) << 16
    z.writestr(entry, data)


def main():
    out = Path(sys.argv[1])
    manifest = {"recipe": recipe(), "files": {}}
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for name in sys.argv[2:]:
            p = Path(name)
            data = p.read_bytes()
            manifest["files"][p.name] = hashlib.sha256(data).hexdigest()
            write(z, p.name, data, p.suffix in ("", ".exe"))
        write(z, "BUILD.json", (json.dumps(manifest, indent=2) + "\n").encode())
    print(f"{hashlib.sha256(out.read_bytes()).hexdigest()}  {out.name}")


if __name__ == "__main__":
    main()
