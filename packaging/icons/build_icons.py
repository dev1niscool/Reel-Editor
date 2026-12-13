#!/usr/bin/env python3
"""Build the desktop icon files from icon.svg using resvg-py and Pillow."""
import io
import struct
from pathlib import Path

import resvg_py
from PIL import Image

OUT = Path(__file__).resolve().parent


def render(svg, size):
    png = resvg_py.svg_to_bytes(svg_string=svg, width=size, height=size)
    return Image.open(io.BytesIO(bytes(png))).convert("RGBA")


def write_icns(path, svg):
    """Hand-built .icns from PNG chunks (Pillow's writer is lossy about @2x slots)."""
    slots = [  # (type, pixel size)
        (b"icp4", 16), (b"icp5", 32), (b"icp6", 64), (b"ic07", 128), (b"ic08", 256),
        (b"ic09", 512), (b"ic10", 1024), (b"ic11", 32), (b"ic12", 64),
        (b"ic13", 256), (b"ic14", 512),
    ]
    body = b""
    for tag, px in slots:
        buf = io.BytesIO()
        render(svg, px).save(buf, "PNG")
        data = buf.getvalue()
        body += tag + struct.pack(">I", len(data) + 8) + data
    path.write_bytes(b"icns" + struct.pack(">I", len(body) + 8) + body)


def main():
    svg = (OUT / "icon.svg").read_text(encoding="utf-8")
    render(svg, 1024).save(OUT / "icon.png")
    # Keep the plate inside Apple's 824 px safe area on a 1024 px canvas.
    mac = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">'
           '<g transform="translate(87 87) scale(1.66)">' + svg + '</g></svg>')
    write_icns(OUT / "icon.icns", mac)
    sizes = [16, 24, 32, 48, 64, 128, 256]
    frames = [render(svg, s) for s in sizes]
    frames[-1].save(OUT / "icon.ico", format="ICO", sizes=[(s, s) for s in sizes], append_images=frames[:-1])


if __name__ == "__main__":
    main()
