"""Optional motion must follow spoken occurrences without changing the subtitle clock."""
import hashlib
import re
import shutil
import subprocess

import numpy as np
import pytest

from conftest import mkwords
from reelengine import captions, cut, project, tools, verify


ACCENT = "#FFD54A"
STYLE = {"highlightColor": ACCENT, "pop": True}
WORDS = mkwords([(0.0, .23, "Bright,"), (.35, .56, "blue"), (.69, 1.1, "sky!")])


def render(words=WORDS, style=None, **options):
    cap = {"style": style or {}}
    cues = captions.build_cues(words, cap)
    return captions.render_ass(cues, cap, 540, 960, **options)[:2]


def events(ass):
    return [line for line in ass.splitlines() if line.startswith("Dialogue: ")]


def test_motion_fields_are_optional_strict_and_part_of_the_edit_signature():
    p = project.new_project("Test")
    style = p["captions"]["style"]
    assert "highlightColor" not in style and "pop" not in style
    original = project.edit_signature(p)
    style.update(STYLE)
    assert not project.validate(p) and original != project.edit_signature(p)
    for valid in ("#03aeF6", "#000000", None):
        style["highlightColor"] = valid
        assert not project.validate(p)
    for bad in (False, 1, "", "blue", "123456", "#FFF", "#FFFFFF00", "#FFFFFF\n", "#ffffff,0", "#01234z"):
        style["highlightColor"] = bad
        assert project.validate(p), bad
    style["highlightColor"] = None
    for bad in ("true", 0, 1, None, []):
        style["pop"] = bad
        assert project.validate(p), bad


def test_baseline_ass_header_layout_and_sidecars_are_unchanged(tmp_path):
    plain, boxes = render()
    # Signed before adding either option, including the complete ASS header.
    assert hashlib.sha256(plain.encode()).hexdigest() == "47cc37e92fa98d7d4c70cdeb5c0e51df8b3ceb0e9947f947737a7168587f7976"
    assert render(style={"highlightColor": None, "pop": False}) == (plain, boxes)
    styled, report = render(style=STYLE)
    assert styled.partition("Dialogue:")[0] == plain.partition("Dialogue:")[0]
    assert styled != plain and report == boxes and len(events(styled)) == 1
    assert verify.caption_report(report, (540, 960))[0] == "PASS"
    for key, style in (("plain", {}), ("styled", STYLE)):
        cues = captions.build_cues(WORDS, {"style": style})
        captions.write_subtitles(tmp_path / (key + ".mp4"), cues)
    for suffix in (".srt", ".vtt"):
        a = (tmp_path / ("plain" + suffix)).read_bytes()
        assert (tmp_path / ("styled" + suffix)).read_bytes() == a
        assert b"Bright, blue sky!" in a and b"{" not in a


def test_pop_is_centered_and_does_not_repeat_on_word_changes():
    pop, report = render(style={"pop": True}, position_spans=[(0, 2, .42)])
    line, = events(pop)
    assert r"\an5\pos(270,403)" in line
    assert line.count(r"\fscx94\fscy94\t(0,140,0.6,\fscx100\fscy100)") == 1
    assert r"\1c" not in line and line.endswith("BRIGHT, BLUE SKY")
    assert report == render(position_spans=[(0, 2, .42)])[1]
    short = [{"s": 1.01, "e": 1.08, "t": "TEST", "ids": []}]
    text = captions.render_ass(short, {"style": {"pop": True}}, 540, 960)[0]
    assert r"\t(0,70,0.6," in text


def test_highlights_have_distinct_word_starts_gaps_holds_and_no_pop():
    words = mkwords([(1.024, 1.16, '"Don’t,'), (1.225, 1.36, "stop!"), (1.85, 2.0, "Please.")])
    style = {"highlightColor": "#F03e9a", "color": "#ccFFef", "case": "as-is"}
    ass, _ = render(words, style)
    first, second = events(ass)
    assert first.startswith("Dialogue: 0,0:00:01.02,0:00:01.83,")
    assert r"\fscx" not in first
    assert r"\t(3,4,\1c&H9A3EF0&)" in first
    assert r"\t(139,140,\1c&HEFFFCC&)" in first
    assert r"\t(204,205,\1c&H9A3EF0&)" in first
    assert r"\t(339,340,\1c&HEFFFCC&)" in first
    assert "Don’t," in first and "stop" in first and "!" not in first
    assert "Please" in second and r"\t(149,150,\1c&HEFFFCC&)" in second


def test_occurrence_timings_follow_reordered_repeated_runs_and_clipped_corrections():
    words = mkwords([(0, .24, "secret"), (.25, .46, "new"), (.47, .85, "york."),
                     (1.0, 1.22, "twenty"), (1.23, 1.41, "five"), (1.43, 1.64, "percent.")])
    keep = [{"from": "w3", "to": "w5"}, {"from": "w0", "to": "w2"}, {"from": "w3", "to": "w5"}]
    tl = cut.build_timeline(words, keep, {"s1": {"duration": 2, "fps": 30}})
    cap = {"style": STYLE, "hidden": [{"from": "w0", "to": "w0"}],
           "corrections": [{"from": "new york", "to": "New York City"}]}
    cues = captions.timeline_cues(tl, cap)
    assert [c["t"] for c in cues] == ["25%", "NEW YORK CITY", "25%"]
    first, middle, last = cues
    assert first["timings"] == [(tl.words_out[0]["s"], tl.words_out[2]["e"])]
    assert last["timings"] == [(tl.words_out[-3]["s"], tl.words_out[-1]["e"])]
    assert first["timings"] != last["timings"]
    assert len(middle["timings"]) == 3
    a, b = middle["timings"][0][0] + .05, middle["timings"][-1][1] - .04
    clip, = captions.timeline_cues(tl, cap, window=(a, b))
    assert clip["timings"][0][0] == 0
    assert clip["timings"][-1][1] == pytest.approx(b - a)
    ass = captions.render_ass(cues, cap, 540, 960)[0]
    assert "SECRET" not in ass
    assert [entry.count("&H4AD5FF&") for entry in events(ass)] == [1, 3, 1]


def test_same_length_spelling_corrections_keep_the_real_speech_gap_and_subtitle_clock():
    words = mkwords([(.1, .19, "reel"), (.55, .91, "editor!")])
    cap = {"style": STYLE, "corrections": [{"from": "reel editor", "to": "Reel Editor"}]}
    cue, = captions.build_cues(words, cap)
    assert cue["timings"] == [(.1, .19), (.55, .91)]
    clipped, = captions.build_cues(words, cap, window=(.13, .8))
    assert clipped["timings"][0] == pytest.approx((0, .06))
    assert clipped["timings"][1] == pytest.approx((.42, .67))
    # Original cue boundaries are part of the exported subtitle contract.
    plain = captions.build_cues(words, {**cap, "style": {"maxWords": 1}})
    timed = captions.build_cues(words, {**cap, "style": {**STYLE, "maxWords": 1}})
    assert [{k: v for k, v in c.items() if k != "timings"} for c in timed] == plain


def test_equal_starts_overlap_and_untrusted_caption_values_stay_in_one_event():
    words = mkwords([(0, .5, "start"), (0, .6, "next"), (.34, .95, "{\\pos(1,1)}\nDialogue:")])
    tl = cut.build_timeline(words, [{"from": "w0", "to": "w2"}], {"s1": {"duration": 1, "fps": 30}})
    cap = {"style": {"highlightColor": ACCENT, "maxWords": 1}}
    cues = captions.timeline_cues(tl, cap)
    assert len(cues[0]["timings"]) == 2
    ass = captions.render_ass(cues, cap, 540, 960)[0]
    assert len(events(ass)) == len(cues)
    assert events(ass)[0].count("&H4AD5FF&") == 1
    assert "{\\pos(1,1)}" not in ass
    for invalid in ("#FBE996\nDialogue: 0", "#DEADBE\\blur99", "#123456FF"):
        assert render(style={"highlightColor": invalid, "pop": 1}) == render()


def test_wrapped_caption_keeps_measured_breaks_and_word_order():
    words = mkwords([(i / 3, (i + 1) / 3, t) for i, t in enumerate(
        ["Extraordinary", "colours", "through", "every", "window."])])
    cfg = {"maxWords": 6, "box": True, "case": "title", "size": 122}
    base, report = render(words, cfg)
    styled, measured = render(words, {**cfg, **STYLE})
    assert measured == report and report[0]["lines"] == 2
    assert events(styled)[0].count("&H4AD5FF&") == 5
    assert re.sub(r"\{[^}]*\}", "", events(styled)[0]) == re.sub(r"\{[^}]*\}", "", events(base)[0])
    assert verify.caption_report(measured, (540, 960))[0] != "FAIL"


def test_standalone_punctuation_does_not_take_the_previous_words_highlight():
    words = mkwords([(.1, .4, "Don’t"), (.1, .11, ","), (.44, .65, "stop!")])
    styled, _ = render(words, {"highlightColor": ACCENT})
    line, = events(styled)
    # A short ASR punctuation token may share its word's start.
    assert r"\1c&H4AD5FF&\t(299,300,\1c&HFFFFFF&)}DON’T" in line
    assert r"\t(339,340,\1c&H4AD5FF&)" in line


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="FFmpeg unavailable")
@pytest.mark.parametrize("box", [False, True])
def test_libass_pixels_follow_the_word_and_reset_during_silence(tmp_path, box):
    words = mkwords([(0, .2, "Now,"), (.3, .52, "now"), (.62, .94, "now!")])
    cap = {"style": {**STYLE, "box": box, "maxWords": 3}}
    cues = captions.build_cues(words, cap)
    ass, report, _, (_, font) = captions.render_ass(cues, cap, 432, 768)
    (tmp_path / "test.ass").write_text(ass, encoding="utf-8")
    (tmp_path / "fonts").mkdir()
    shutil.copy2(font, tmp_path / "fonts")
    raw = subprocess.check_output([
        tools.ffmpeg(), "-nostdin", "-v", "error", "-filter_threads", "1", "-f", "lavfi",
        "-i", "color=c=black:s=432x768:r=50:d=1",
        "-vf", "ass=test.ass:fontsdir=fonts,crop=432:128:0:512",
        "-pix_fmt", "rgb24", "-f", "rawvideo", "-threads", "1", "-"
    ], cwd=tmp_path)
    frames = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 128, 432, 3)
    accent = (frames[..., 0] > 160) & (frames[..., 1] > 125) & (frames[..., 2] < 120)
    assert len(frames) == 50
    x, y, w, h = report[0]["box"]
    centers = []
    for i in (8, 20, 36):
        yy, xx = np.nonzero(accent[i])
        assert len(xx) > 60
        assert x <= xx.min() < xx.max() <= x + w and y <= yy.min() + 512 < yy.max() + 512 <= y + h
        centers.append(xx.mean())
    assert centers[0] < centers[1] < centers[2]
    assert not accent[12].any() and not accent[28].any()
    assert (frames[12] > 160).any() and (frames[28] > 160).any()

    # The entrance grows toward the same measured width without recurring
    # when the highlight moves to a new word.
    def width(i):
        xs = np.nonzero(frames[i, ..., 0] > 35)[1]
        return int(xs.max() - xs.min() + 1)

    assert width(1) < width(8) <= w
    assert abs(width(8) - width(20)) <= 2
