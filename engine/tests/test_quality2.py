"""Music analysis cache, mood and cover frame selection."""
from types import SimpleNamespace

import pytest

from reelengine import cli, cover, music


@pytest.mark.parametrize("energy,bright,dyn,bpm,mood", [
    ("energetic", "bright", False, 100, "hype"), ("energetic", "dark", True, 90, "driving"),
    ("energetic", "warm", True, 130, "hype"), ("medium", "bright", False, 95, "upbeat"),
    ("medium", "dark", True, 92, "dramatic"), ("medium", "warm", False, 86, "steady groove"),
    ("calm", "dark", False, 70, "melancholic"), ("calm", "warm", False, 70, "gentle"),
    ("calm", "bright", True, 70, "dreamy"), ("calm", "bright", False, 70, "light"),
])
def test_mood_words(energy, bright, dyn, bpm, mood):
    assert music.mood_of(energy, bright, dyn, bpm) == mood


def test_music_analysis_is_cached_per_file(tmp_path, monkeypatch):
    monkeypatch.setenv("REELENGINE_CACHE_DIR", str(tmp_path / "cache"))
    song = tmp_path / "a.wav"
    song.write_bytes(b"x")
    calls = []
    monkeypatch.setattr(music, "analyze_track", lambda p, ctx=None: calls.append(p) or {"energy": "calm", "mood": "gentle", "beats": [1, 2]})
    a = cli._music_features(song)
    b = cli._music_features(song)
    assert a == b and len(calls) == 1
    song.write_bytes(b"xy")              # a changed file is listened to again
    cli._music_features(song)
    assert len(calls) == 2


def test_analyze_music_library_lists_every_song(tmp_path, monkeypatch):
    monkeypatch.setenv("REELENGINE_CACHE_DIR", str(tmp_path / "cache"))
    lib = tmp_path / "Library" / "Music"
    lib.mkdir(parents=True)
    for n in ("b.mp3", "a.wav", "notes.txt"):
        (lib / n).write_bytes(b"x")
    monkeypatch.setattr(music, "analyze_track", lambda p, ctx=None: {"energy": "medium", "mood": "upbeat", "bpm": 101.4, "curve": [[0, -20]], "duration": 60})
    r = cli.cmd_analyze_music(SimpleNamespace(library=True, root=str(tmp_path), file=None, track=None, project=None, no_beats=True, curve=False))
    assert [s["track"] for s in r["songs"]] == ["Library/Music/a.wav", "Library/Music/b.mp3"]
    assert r["songs"][0]["mood"] == "upbeat" and "curve" not in r["songs"][0]


def test_exact_cover_stays_on_the_frame_the_ai_saw(monkeypatch):
    monkeypatch.setattr(cover, "probe", lambda p, ctx=None: {"duration": 60.0})
    monkeypatch.setattr(cover, "source_path", lambda ctx, sid: "x.mp4")
    ctx = SimpleNamespace(draft=False)
    wide = cover.candidate_times(ctx, "s1", 20.0)
    exact = cover.candidate_times(ctx, "s1", 20.0, cover.EXACT_HALF)
    assert min(wide) == pytest.approx(18.5) and max(wide) == pytest.approx(21.5)
    assert min(exact) >= 19.8 - 1e-6 and max(exact) <= 20.2 + 1e-6 and len(exact) >= 5


def test_cover_scores_reordered_repeated_edits_in_dense_source_windows(monkeypatch):
    from reelengine import placement
    import numpy as np

    calls = []

    def frames(path, fps, width, *, ctx, times):
        calls.append(times)
        for t in times:
            yield t, np.zeros((50, 50, 3), np.uint8)

    monkeypatch.setattr(cover, "source_path", lambda ctx, sid: "source.mp4")
    monkeypatch.setattr(cover, "decode_frames", frames)
    monkeypatch.setattr(placement, "_Detector", lambda *args: lambda frame: None)
    times = [8.0, 8.1, 8.2, 8.3, 0.1, 0.2, 0.3, 0.4, 8.0]
    rows = cover.score_frames(SimpleNamespace(), "s1", times)
    assert [r["t"] for r in rows] == times
    assert calls == [[0.1, 0.2, 0.3, 0.4], [8.0, 8.1, 8.2, 8.3]]
