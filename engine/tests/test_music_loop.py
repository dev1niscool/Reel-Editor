"""Short songs and long edits should mix predictably, at bounded working memory."""
from pathlib import Path
import shutil
from types import SimpleNamespace

import numpy as np
import pytest

from reelengine import music, project


def test_loop_flag_is_optional_and_checked():
    p = project.new_project("Music")
    assert project.validate(p) == [] and not p["music"].get("loop")
    p["music"]["loop"] = True
    assert project.validate(p) == []
    p["music"]["loop"] = "yes"
    assert project.validate(p)


def test_loop_has_no_abrupt_jumps_and_preserves_channels():
    source = np.linspace(-1, 1, music.SR, dtype=np.float32)
    source = np.column_stack([source, source * -0.5])
    n = music.SR * 4 + 731
    result, repeats = music.loop_track(source, n)
    assert result.shape == (n, 2) and repeats >= 4
    assert np.max(np.abs(np.diff(result[:, 0]))) < 0.001
    assert np.allclose(result[:, 1], result[:, 0] * -0.5)
    assert np.array_equal(result[:music.SR // 2], source[:music.SR // 2])
    assert result.dtype == np.float32 and np.abs(result[-800:]).max() > 0.01


def test_loop_never_amplifies_a_coherent_signal_or_repeats_a_decoding_glitch():
    source = np.full((music.SR, 2), 0.25, dtype=np.float32)
    result, repeats = music.loop_track(source, music.SR * 2 - 61)
    assert repeats and np.allclose(result, 0.25, atol=1e-5)
    for size in [0, 2, 50]:
        result, repeats = music.loop_track(source[:size], 48000)
        assert result.shape == (48000, 2) and repeats == 0 and not np.any(result[size:])


def test_loudness_of_long_stereo_track_uses_bounded_ffts(monkeypatch):
    # A block window can cross a processing boundary. Compare against a single
    # transform as a reference before checking the size of every production FFT.
    sr = 48000
    x = np.random.default_rng(14).standard_normal((sr * 12, 2), dtype=np.float32) * 0.04
    ref = music._k_weight(x, sr)
    fft = np.fft.rfft
    sizes = []

    def record(a, n=None, **opts):
        sizes.append(n or len(a))
        return fft(a, n=n, **opts)

    monkeypatch.setattr(np.fft, "rfft", record)
    for window in [0.4, 3.0]:
        expected = music.block_power(ref, sr, win=window, weighted=False)
        result = music.block_power(x, sr, win=window)
        assert np.max(np.abs(music.lufs(expected) - music.lufs(result))) < 0.01
    assert sizes and max(sizes) <= 262144


def _tone(freq, seconds):
    time = np.arange(round(seconds * music.SR), dtype=np.float64) / music.SR
    wave = np.sin(freq * 2 * np.pi * time).astype(np.float32) * 0.2
    return np.column_stack([wave, wave])


def _tone_level(samples, freq):
    t = np.arange(len(samples)) / music.SR
    return abs(np.mean(samples[:, 0] * np.exp(-2j * np.pi * freq * t)))


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="FFmpeg not installed")
@pytest.mark.parametrize("loop,start", [(True, 0.5), (False, 0.5), (True, 1.35)])
def test_real_mix_respects_start_and_option_through_end(tmp_path, loop, start):
    voice = music.write_wav(tmp_path / "voice.wav", _tone(1500, 4.4))
    music.write_wav(tmp_path / "media/song.wav",
                    np.concatenate([_tone(880, start), _tone(300, 2.0 - start)]))
    cfg = {"track": "media/song.wav", "enabled": True, "startAt": start, "fadeOut": 0.15}
    if loop:
        cfg["loop"] = True
    ctx = SimpleNamespace(work=tmp_path / "work", project_dir=tmp_path, project={"music": cfg})
    out = music.build_audio(ctx, voice)
    mixed = music.decode(out)
    assert len(mixed) == int(4.4 * music.SR)
    report = project.read_json(Path(ctx.work) / "audio/mix.json")
    assert report["music"]["songShorterThanVideo"] is True
    assert report["music"]["startAt"] == start
    assert report["music"]["looped"] == loop and (report["music"]["repeats"] > 0) == loop
    assert report["finalLUFS"] == pytest.approx(music.TARGET_LUFS, abs=0.3)
    later = mixed[int(music.SR * 3.1):int(music.SR * 3.5)]
    assert _tone_level(later, 880) < 0.0001  # skipped intro never returns
    if loop:
        assert _tone_level(later, 300) > 0.001
    else:
        assert _tone_level(later, 300) < 0.0001


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="FFmpeg not installed")
def test_music_fade_in_fits_a_very_short_edit(tmp_path):
    voice = music.write_wav(tmp_path / "voice.wav", _tone(1200, 0.4))
    music.write_wav(tmp_path / "media/song.wav", _tone(440, 3))
    cfg = {"track": "media/song.wav", "enabled": True, "level": "quiet"}
    ctx = SimpleNamespace(work=tmp_path / "work", project_dir=tmp_path, project={"music": cfg})
    assert len(music.decode(music.build_audio(ctx, voice))) == int(0.4 * music.SR)
