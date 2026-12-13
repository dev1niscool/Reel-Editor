"""Smart starts must use only the selected local track, never network or ASR weights."""
from pathlib import Path
import shutil
import wave

import numpy as np
import pytest

from reelengine import cli, song_info
from reelengine.proto import EngineError

SR = 16000


@pytest.fixture
def library(tmp_path, monkeypatch):
    root = tmp_path / "Reel Editor"
    folder = root / "Library" / "Music"
    folder.mkdir(parents=True)
    monkeypatch.setenv("REELENGINE_ROOT", str(root))
    monkeypatch.setenv("REELENGINE_MODELS", str(tmp_path / "empty"))
    return folder


def write_song(path: Path, audio):
    with wave.open(str(path), "wb") as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(SR)
        writer.writeframes((np.clip(audio, -1, 1) * 30000).astype("<i2").tobytes())
    return path


def music(seconds, tempo=None):
    t = np.arange(int(SR * seconds)) / SR
    pad = 0.12 * np.sin(2 * np.pi * 220 * t) + 0.09 * np.sin(2 * np.pi * 330 * t)
    if not tempo:
        return pad
    phase = t % (60 / tempo)
    kick = 0.65 * np.sin(2 * np.pi * 58 * phase) * np.exp(-phase * 22)
    attack = np.random.default_rng(24).normal(0, 0.09, len(t)) * np.exp(-phase * 90)
    return pad + kick + attack


def dialogue():
    # Synthetic syllables, irregular rhythm, short pauses, no regular bass drum.
    chunks = []
    for i, length in enumerate((0.26, 0.18, 0.35, 0.12, 0.28, 0.14, 0.34, 0.19, 0.17, 0.32, 0.35, 0.14)):
        t = np.arange(round(length * SR)) / SR
        phase = 2 * np.pi * ((173 + i % 4 * 23) * t + 55 * t * t)
        tone = np.sin(phase) + 0.4 * np.sin(phase * 3) + 0.22 * np.sin(phase * 9)
        chunks += [0.18 * tone * np.hanning(len(t)), np.zeros(round((0.06 + i % 3 * 0.035) * SR))]
    return np.concatenate(chunks)


def read_song(path):
    args = cli.build_parser().parse_args(["song-info", "--file", str(path)])
    result = args.fn(args)
    assert set(result) == {"duration", "waveform", "reason", "bpm", "startAt"}
    assert len(result["waveform"]) == 160
    assert all(0 <= n <= 1 for n in result["waveform"])
    assert 0 <= result["startAt"] <= result["duration"]
    return result


@pytest.mark.parametrize("tempo", [96, 120, 150])
def test_dialogue_before_rhythmic_music_skips_to_first_beat(library, tempo):
    intro = dialogue()
    take = np.concatenate([intro, music(12, tempo)])
    r = read_song(write_song(library / "café au lait.wav", take))
    assert r["duration"] == pytest.approx(len(take) / SR, abs=0.03)
    assert r["reason"] == "beat"
    assert r["startAt"] == pytest.approx(len(intro) / SR, abs=0.22)
    assert r["bpm"] == pytest.approx(tempo, abs=2)


def test_dialogue_to_sustained_music(library):
    intro = dialogue()
    r = read_song(write_song(library / "music.wav", np.r_[intro, music(10)]))
    assert r["reason"] == "music"
    assert r["startAt"] == pytest.approx(len(intro) / SR, abs=0.3)
    assert r["bpm"] is None


def test_leading_silence_and_waveform_include_the_whole_song(library):
    r = read_song(write_song(library / "silent-intro.wav", np.r_[np.zeros(SR * 3), music(9)]))
    assert r["duration"] == 12 and r["reason"] == "silence"
    assert r["startAt"] == pytest.approx(3.0, abs=0.12)
    assert max(r["waveform"][:39]) == 0 and max(r["waveform"][-30:]) == 1
    assert r["bpm"] is None


@pytest.mark.parametrize("audio", [np.zeros(SR * 9), music(14), dialogue(), music(0.22)])
def test_flat_or_inconclusive_audio_keeps_the_start(library, audio):
    r = read_song(write_song(library / "plain.wav", audio))
    assert r["reason"] == "beginning" and r["startAt"] == 0 and r["bpm"] is None


def test_beat_from_start_keeps_first_bar(library):
    r = read_song(write_song(library / "pulse.wav", music(16, 120)))
    assert r["startAt"] == 0 and r["reason"] == "beginning"
    assert r["bpm"] == pytest.approx(120, abs=2)


@pytest.mark.parametrize("name,tempo", [("afterglow", 100), ("night-drive", 125), ("paper-planes", 80)])
def test_bundled_tracks_keep_music_and_skip_only_a_spoken_prefix(library, name, tempo):
    from reelengine.music import decode
    original = Path(__file__).resolve().parents[2] / f"site/assets/music/{name}.mp3"
    if not original.is_file():
        pytest.skip("bundled tracks not available in this source checkout")
    track = library / original.name
    shutil.copyfile(original, track)
    direct = read_song(track)
    assert direct["startAt"] == 0 and direct["reason"] == "beginning"
    intro = dialogue()
    audio = np.r_[intro, decode(track, sr=SR, ch=1)]
    after = read_song(write_song(library / "prefixed.wav", audio))
    assert after["startAt"] == pytest.approx(len(intro) / SR, abs=0.2)
    assert after["reason"] in {"music", "beat"}
    for result in [direct, after]:
        assert result["bpm"] == pytest.approx(tempo, abs=1.0)


def test_instrumental_intro_does_not_get_skipped_just_because_drums_arrive(library):
    r = read_song(write_song(library / "pad.wav", np.r_[music(5), music(12, 120)]))
    assert r["startAt"] == 0 and r["reason"] == "beginning"


def test_strict_local_music_boundary(library, tmp_path):
    outside = write_song(tmp_path / "private.wav", music(1))
    for path in [outside, "Library/Music/private.wav", "https://invalid.example/take.wav", library / "../song.wav"]:
        with pytest.raises(EngineError) as error:
            song_info.run(path)
        assert error.value.code == "UNSAFE_PATH"
    try:
        (library / "link.wav").symlink_to(outside)
        (library / "folder").symlink_to(tmp_path, target_is_directory=True)
    except OSError:
        pytest.skip("symlinks unavailable")
    for p in [library / "link.wav", library / "folder/private.wav"]:
        with pytest.raises(EngineError) as error:
            song_info.run(p)
        assert error.value.code == "UNSAFE_PATH"


def test_manifest_instead_of_audio_cannot_read_other_songs(library):
    other = write_song(library / "song.wav", music(3))
    manifest = library / "playlist.wav"
    manifest.write_text(f"ffconcat version 1.0\nfile '{other.name}'\n")
    with pytest.raises(EngineError):
        song_info.run(manifest)


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="FFmpeg unavailable")
def test_fifteen_minutes_and_a_bounded_number_of_features(library):
    path = library / "long.wav"
    with wave.open(str(path), "wb") as writer:
        writer.setparams((1, 2, SR, 0, "NONE", "not compressed"))
        silence = np.zeros(SR, dtype="<i2").tobytes()
        for _ in range(899):
            writer.writeframesraw(silence)
        writer.writeframesraw((music(1) * 30000).astype("<i2").tobytes())
    r = read_song(path)
    assert r["duration"] == 900 and max(r["waveform"][:-1]) == 0 and r["waveform"][-1] == 1
