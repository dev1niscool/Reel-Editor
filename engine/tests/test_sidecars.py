"""Subtitles and editing positions always refer to the video a viewer actually sees."""
from __future__ import annotations

import json
from pathlib import Path
import shutil
import subprocess

import pytest

from conftest import mkwords
from reelengine import captions, cut, init, probe, project, render, tools


def _words():
    return mkwords([(0.1, 0.4, "We"), (0.4, 0.75, "say"), (0.8, 1.0, "new"), (1.0, 1.3, "york."),
                    (1.5, 1.7, "Omit"), (1.72, 2.0, "this."), (2.8, 3.2, "Café!")])


CAP = {"style": {"case": "upper", "maxWords": 3}, "enabled": False,
       "corrections": [{"from": "new york", "to": "New York City"}]}
KEEP = [{"from": "w6", "to": "w6"}, {"from": "w0", "to": "w3"}, {"from": "w6", "to": "w6"}]


def test_output_order_corrections_and_repeat_kept_in_srt_and_vtt(tmp_path):
    tl = cut.build_timeline(_words(), KEEP, {"s1": {"duration": 4, "fps": 30}})
    cues = captions.timeline_cues(tl, CAP)
    paths = captions.write_subtitles(tmp_path / "first.mp4", cues)
    assert paths == {"srt": str(tmp_path / "first.srt"), "vtt": str(tmp_path / "first.vtt")}
    for fmt, path in paths.items():
        text = Path(path).read_text(encoding="utf-8")
        assert text.startswith("1\n00:00:00,100 --> " if fmt == "srt" else "WEBVTT\n\n00:00:00.100 --> ")
        assert text.count("Café!") == 2 and "Omit" not in text and "City." in text
        assert text.index("Café!") < text.index("We say") < text.rindex("Café!")
        assert text.count("-->") == len(cues)
    assert all(a["e"] <= b["s"] for a, b in zip(cues, cues[1:]))
    assert cues[-1]["e"] <= tl.duration


def test_repeated_deletions_and_hidden_words_cannot_leak_into_adjacent_cues(tmp_path):
    words = mkwords([(0.1, 0.2, "Secret"), (0.2, 0.3, "uh"), (0.3, 0.39, "uh"), (0.4, 0.6, "Hi!")])
    tl = cut.build_timeline(words, [{"from": "w0", "to": "w3"}], {"s1": {"duration": 1, "fps": 25}})
    cap = {"hidden": [{"from": "w0", "to": "w0"}], "corrections": [{"from": "uh", "to": ""}]}
    cues = captions.timeline_cues(tl, cap)
    assert len(cues) == 1 and cues[0]["words"] == ["Hi!"]
    paths = captions.write_subtitles(tmp_path / "draft.mp4", cues)
    for path in paths.values():
        assert "Hi!" in Path(path).read_text(encoding="utf-8")
    assert captions.write_subtitles(tmp_path / "draft.mp4", []) == {}
    assert not any(Path(p).exists() for p in paths.values())


def test_window_clips_both_ends_after_phrase_correction():
    tl = cut.build_timeline(_words(), [KEEP[1]], {"s1": {"duration": 4, "fps": 30}})
    cues = captions.timeline_cues(tl, CAP, window=(0.93, 1.26))
    assert cues[0]["s"] == 0 and cues[-1]["e"] == pytest.approx(0.33)
    assert "City." in cues[-1]["words"]
    assert all(0 <= c["s"] < c["e"] <= 0.33 for c in cues)


def test_subtitle_text_cannot_create_markup_new_cues_or_position_overrides(tmp_path):
    cues = [{"s": 3599.9996, "e": 3601.123, "words": ["Café", "<b>R&D</b>\n\n-->\x00{\\an3}"]}]
    paths = captions.write_subtitles(tmp_path / "draft.mp4", cues)
    for fmt, path in paths.items():
        text = Path(path).read_text(encoding="utf-8")
        assert "Café &lt;b&gt;R&amp;D&lt;/b&gt;" in text
        assert text.count("-->") == 1 and "\0" not in text and "{" not in text
        assert ("01:00:00,000" if fmt == "srt" else "01:00:00.000") in text


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")
def test_real_render_without_model_includes_subtitles_and_timeline_but_no_private_tags(tmp_path, monkeypatch):
    monkeypatch.setenv("REELENGINE_MODELS", str(tmp_path / "empty"))
    monkeypatch.setenv("REELENGINE_DRAFT_ENCODER", "libx264")
    monkeypatch.setenv("REELENGINE_HWACCEL", "0")
    pdir = tmp_path / "demo"
    take = tmp_path / "take.mp4"
    subprocess.run([tools.ffmpeg(), "-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=360x640:r=30:d=4",
                    "-f", "lavfi", "-i", "sine=f=300:d=4", "-metadata", "title=private-id",
                    "-metadata", "comment=private-id", "-c:v", "libx264", "-preset", "ultrafast",
                    "-c:a", "aac", str(take)], check=True)
    init.run(pdir, "Demo", [take])
    p = project.load(pdir)
    p["cut"]["keep"] = KEEP
    p["format"] = {"width": 360, "height": 640, "fps": 30}
    p["captions"] = CAP
    words = _words()
    project.write_json(project.transcript_path(pdir), {"words": words})
    project.save(pdir, p)
    final = render.run(pdir, draft=False, root=tmp_path, verify=True)
    version = Path(final["versionDir"])
    assert final["captions"] == 0 and final["verify"]["ok"]
    info = probe.ffprobe_json(Path(final["file"]))
    assert "private-id" not in json.dumps(info)
    video = next(s for s in info["streams"] if s["codec_type"] == "video")
    assert video["color_space"] == video["color_transfer"] == video["color_primaries"] == "bt709"
    for key in ("srt", "vtt"):
        assert Path(final[key]) == version / f"export.{key}"
        text = Path(final[key]).read_text(encoding="utf-8")
        assert "City." in text and "Omit" not in text
    manifest = project.read_json(version / "render.json")
    assert manifest["vtt"] == final["vtt"] and manifest["srt"] == final["srt"]
    timeline = project.read_json(version / "timeline.json")
    assert timeline["duration"] == final["duration"]
    assert timeline["words"] == project.timeline(pdir, p, words).words_out
    p = project.load(pdir)
    assert render.pick_version(pdir, p, tmp_path) == 1
    words[0]["w"] = "You"
    project.write_json(project.transcript_path(pdir), {"words": words})
    assert render.pick_version(pdir, p, tmp_path) == 2
    p["captions"] = dict(CAP, enabled=True)
    project.save(pdir, p)
    draft = render.run(pdir, draft=True, root=tmp_path, verify=False, cover=False)
    assert draft["captions"] and Path(draft["vtt"]).name == "draft.vtt"
    preview = Path(draft["versionDir"])
    timeline_bytes = (preview / "timeline.json").read_bytes()
    window = render.run(pdir, window="0.1:0.35", root=tmp_path, verify=False)
    assert (preview / "timeline.json").read_bytes() == timeline_bytes
    assert "00:00:00.000 --> 00:00:00.250" in Path(window["vtt"]).read_text(encoding="utf-8")
