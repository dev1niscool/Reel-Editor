"""A short picture track must still yield a cover, even when a seek produces no file."""
import json
import subprocess

from PIL import Image

import fixtures as fx
from reelengine import cover, render


def test_cover_preserves_title_when_the_requested_time_is_in_an_audio_tail(tmp_path):
    take = tmp_path / "tail.mp4"
    subprocess.run([
        fx.FFMPEG, "-v", "error", "-nostdin", "-f", "lavfi", "-i", "color=gray:s=180x320:r=30:d=1",
        "-f", "lavfi", "-i", "sine=duration=4", "-c:v", "libx264", "-c:a", "aac", str(take),
    ], check=True)
    project = tmp_path / "Projects/tail"
    fx.make_project(project, take, keep=((0.05, 0.45),), extra={
        "cover": {"source": "s1", "atSourceTime": 3.0, "exact": True, "text": "My cover"}
    })
    out = cover.render(fx.make_ctx(project, tmp_path), tmp_path / "cover.png")
    meta = json.loads((project / "work/cover.json").read_text(encoding="utf-8"))
    assert meta["requested"] == 3.0 and 0 <= meta["chosen"] < 1.0
    with Image.open(out) as img:
        low, high = img.convert("L").getextrema()
        assert low < 32 and high > 220  # outlined white letters on an otherwise grey frame


def test_fallback_cover_retries_a_shorter_picture_track(tmp_path):
    take = fx.synth_video(tmp_path / "speaker.mp4", dur=1.0, w=180, h=320)
    project = tmp_path / "Projects/short"
    fx.make_project(project, take, keep=((0.05, 0.45),))
    ctx = fx.make_ctx(project, tmp_path)
    # A longer audio track or stale metadata can put even a clamped seek past the last frame.
    source = dict(ctx.project["sources"][0], duration=5.0)
    path = project / source["path"]
    out = tmp_path / "cover.png"
    out.with_suffix(".part.png").write_bytes(b"stale")
    result = render.fallback_cover(ctx, ctx.project, None, {"s1": source}, {"s1": path}, {}, out)
    with Image.open(result) as img:
        assert img.size == (ctx.fmt["width"], ctx.fmt["height"])
        img.verify()
