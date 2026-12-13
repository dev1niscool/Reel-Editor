"""Exercise the same seekable H.264 fragments the desktop stock importer creates."""
import json
import subprocess
from pathlib import Path

import fixtures as fx
from reelengine import compose_util, render


def test_stock_video_seeks_from_library_and_renders_the_requested_section(tmp_path, monkeypatch):
    monkeypatch.delenv("REELENGINE_EXTRA_READ_DIRS", raising=False)
    asset = "Library/B-roll/Commons Rivière test.mp4"
    clip = tmp_path / asset
    clip.parent.mkdir(parents=True)
    # The clip starts red and turns blue at one second. Piping the MP4 models
    # the non-seekable encoder output, then the engine reads it as a local file.
    clip.write_bytes(subprocess.check_output([
        fx.FFMPEG, "-v", "error", "-nostdin", "-f", "lavfi", "-i", "color=red:s=320x180:r=30:d=3",
        "-vf", "drawbox=color=blue:t=fill:enable='gte(t,1)'", "-c:v", "libx264", "-g", "30",
        "-bf", "0", "-an", "-movflags", "+frag_custom+empty_moov+default_base_moof", "-f", "mp4", "pipe:1",
    ]))
    take = fx.synth_video(tmp_path / "speaker.mp4", dur=3.0, w=540, h=960)
    project = tmp_path / "Projects" / "stock"
    fx.make_project(project, take, keep=((0.05, 2.45),), extra={"broll": [{
        "id": "b1", "anchor": {"from": "w1", "to": "w3"}, "asset": asset,
        "treatment": "full-frame", "params": {"in": 1.2, "fit": "cover"},
    }]})
    result = render.run(project, draft=True, root=tmp_path, verify=False)
    assert result["layers"] == 1 and not result["broll"]
    # The default 3s cover request lands exactly at EOF on this short take.
    assert Path(result["cover"]).is_file()
    cover = json.loads((project / "work/cover.json").read_text(encoding="utf-8"))
    assert cover["requested"] == 3.0 and 2.9 < cover["chosen"] < 3.0
    # Without the in-point the frame would be red. A skipped layer would show the speaker.
    _, frame = next(compose_util.decode_frames(result["file"], 1, 128, times=[0.75]))
    blue, green, red = frame[10:40].mean(axis=(0, 1))
    assert blue > 210 and green < 45 and red < 45
