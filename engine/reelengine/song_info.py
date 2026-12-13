"""Fast waveform, tempo and intro estimates for an existing library song.

Keep only two 50 Hz feature curves. Decode in five-second chunks so a long
track costs the same working memory as a loop. No speech weights are needed.
"""
from __future__ import annotations

import subprocess
import threading
from pathlib import Path

import numpy as np

from . import probe, safepath, tools
from .proto import EngineError

SR, FPS, BINS = 16000, 50, 160
HOP = SR // FPS
MAX_SECONDS = 15 * 60
MAX_INTRO = 60


def _song_path(file) -> Path:
    path = safepath.local_path(file)
    root = safepath.check_directory(tools.root_dir(), "Library/Music").absolute()
    if not path.is_absolute() or ".." in path.parts or path == root or not path.is_relative_to(root):
        raise EngineError("UNSAFE_PATH", "Song is outside Library/Music",
                          "Choose a song from your local music library.")
    safepath.check_directory(root, str(path.parent.relative_to(root)))
    if path.is_symlink() or path.suffix.lower() not in probe.AUDIO_EXT:
        raise EngineError("UNSAFE_PATH", "Refusing a link or unsupported song",
                          "Choose an audio file in your music library.")
    if not path.is_file():
        raise EngineError("MUSIC_MISSING", "Missing library song", "Choose a song in your music library.")
    return path


def _too_long():
    return EngineError("MUSIC_TOO_LONG", "Song is longer than 15 minutes",
                       "Choose a song up to 15 minutes long.")


def _features(path: Path) -> tuple[float, np.ndarray, np.ndarray]:
    """Compute 20 ms RMS levels and spectral attacks with a small bass emphasis."""
    cmd = [tools.ffmpeg(), "-v", "error", "-nostdin", "-xerror", *tools.local_input(path),
           "-map", "0:a:0", "-ac", "1", "-ar", str(SR), "-t", str(MAX_SECONDS + 1),
           "-f", "s16le", "pipe:1"]
    proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    timed_out = threading.Event()

    def abort():
        if proc.poll() is None:
            timed_out.set()
            proc.kill()

    timer = threading.Timer(180, abort)
    timer.daemon = True
    timer.start()
    levels, attacks = [], []
    previous = np.zeros(HOP, dtype=np.float32)
    spectrum = np.zeros(HOP + 1, dtype=np.float32)
    window = np.hanning(2 * HOP).astype(np.float32)
    count = 0
    try:
        with proc.stdout as pipe:
            while data := pipe.read(SR * 2 * 5):
                x = np.frombuffer(data, dtype="<i2").astype(np.float32) / 32768
                count += len(x)
                if count > (MAX_SECONDS + 0.15) * SR:
                    raise _too_long()
                if len(x) % HOP:
                    x = np.pad(x, (0, HOP - len(x) % HOP))
                levels.append(np.sqrt(np.mean(x.reshape(-1, HOP) ** 2, axis=1)))
                samples = np.concatenate([previous, x])
                previous = x[-HOP:].copy()
                frames = np.lib.stride_tricks.sliding_window_view(samples, 2 * HOP)[::HOP]
                mag = np.abs(np.fft.rfft(frames * window, axis=1)) / HOP
                rise = np.maximum(0, np.diff(mag, axis=0, prepend=spectrum[None, :]))
                spectrum = mag[-1].copy()
                rise[:, 2:6] *= 1.75  # 50–125 Hz, the fundamental of many kicks
                attacks.append(np.sqrt(np.sum(rise ** 2, axis=1)))
        code = proc.wait()
    finally:
        timer.cancel()
        if proc.poll() is None:
            proc.kill()
            proc.wait()
    if timed_out.is_set():
        raise EngineError("TIMEOUT", "Song decode timed out", "This song took too long to read.")
    if code or not count:
        raise EngineError("UNREADABLE", "No decodable audio", "I couldn't read this song.")
    return min(MAX_SECONDS, count / SR), np.concatenate(levels), np.concatenate(attacks)


def _waveform(level: np.ndarray) -> list[float]:
    edges = np.linspace(0, len(level), BINS + 1, dtype=int)
    # Preserve short transients as well as sustained energy.
    values = np.empty(BINS)
    for i, (a, b) in enumerate(zip(edges, edges[1:])):
        chunk = level[a:max(a + 1, b)]
        values[i] = 0.65 * np.sqrt(np.mean(chunk ** 2)) + 0.35 * chunk.max()
    peak = values.max()
    return np.round(values / peak, 4).tolist() if peak > 0 else [0.0] * BINS


def _rhythm(level: np.ndarray, attack: np.ndarray) -> tuple[float | None, int | None]:
    """Look for sustained periodic attacks, not an isolated peak or a spoken syllable."""
    if len(attack) < FPS * 4:
        return None, None
    baseline = np.convolve(attack, np.ones(15) / 15, mode="same")
    pulse = np.maximum(0, attack - baseline - np.quantile(level, 0.95) * 0.025)
    # Test a beat together with two-, four- and eight-beat patterns. A swung
    # groove may have much stronger repetition from bar to bar than kick to kick.
    # Keep analysis bounded and independent of a distant breakdown or outro.
    pulse = pulse[:(MAX_INTRO + 12) * FPS]
    centered = pulse - pulse.mean()
    corr = np.correlate(centered, centered, mode="full")[len(centered) - 1:]
    if corr[0] < 1e-8:
        return None, None
    corr /= corr[0]
    tempos = np.arange(65, 180.25, 0.25)
    offsets = 60 * FPS / tempos
    scores = sum(weight * np.interp(offsets * beats, np.arange(len(corr)), corr, right=0)
                 for beats, weight in [(1, 0.6), (2, 0.4), (4, 0.6), (8, 0.35)])
    best = int(scores.argmax())
    bpm = float(tempos[best])
    runner_up = scores[np.abs(tempos - bpm) > 4].max()
    if scores[best] < 0.55 or (scores[best] < 0.9 and scores[best] < runner_up * 1.15):
        return None, None
    period = 60 * FPS / bpm
    threshold = max(1e-5, np.quantile(pulse, 0.985) * 0.24)
    peaks = np.flatnonzero((pulse > threshold) & (pulse >= np.r_[0, pulse[:-1]])
                           & (pulse > np.r_[pulse[1:], 0]))
    radius = max(2, round(period * 0.1))
    for p in peaks:
        if p > MAX_INTRO * FPS:
            break
        expected = np.rint(p + np.arange(7) * period).astype(int)
        if expected[-1] >= len(pulse):
            break
        hits = np.array([pulse[max(0, k - radius):k + radius + 1].max() for k in expected])
        if (np.count_nonzero(hits > threshold) >= 6 and np.all(hits[:3] > threshold)
                and pulse[p] >= np.median(hits) * 0.45):
            return bpm, int(p)
    return bpm, None


def _speech_like(level: np.ndarray, first: int, end: int) -> bool:
    """Require multiple short breaks and clear syllable dynamics before skipping audio."""
    before = level[max(first, end - 10 * FPS):end]
    if len(before) < 1.3 * FPS:
        return False
    quiet = before < np.quantile(before, 0.9) * 0.19
    breaks = np.count_nonzero(quiet[1:] & ~quiet[:-1])
    return 0.07 < quiet.mean() < 0.84 and breaks >= 3


def _suggest(level: np.ndarray, attack: np.ndarray) -> tuple[float, str, float | None]:
    peak = float(np.quantile(level, 0.95))
    active = level > max(0.0008, peak * 0.06)
    if len(level) < FPS or not active.any():
        return 0.0, "beginning", None
    firsts = np.flatnonzero(np.convolve(active, np.ones(5), mode="valid") >= 3)
    first = int(firsts[0]) if firsts.size else 0
    # Find the transition before estimating tempo. Otherwise a syllable can
    # line up with a later drum hit and make a suggestion one full beat early.
    # Require three seconds of continuous energy and multiple earlier breaks.
    edges = np.diff(np.r_[0, active.astype(int), 0])
    for a, b in zip(np.flatnonzero(edges == 1), np.flatnonzero(edges == -1)):
        if a > MAX_INTRO * FPS:
            break
        if b - a < 3 * FPS or not _speech_like(level, first, a):
            continue
        low, high = np.quantile(level[a:a + 3 * FPS], [0.1, 0.9])
        if low > high * 0.2:
            bpm, beat = _rhythm(level[a:], attack[a:])
            reason = "beat" if beat is not None and beat <= FPS * 0.2 else "music"
            return round(float(a) / FPS, 3), reason, bpm
    bpm, beat = _rhythm(level, attack)
    if beat is not None and _speech_like(level, first, beat):
        return round(max(0, beat / FPS - 0.04), 3), "beat", bpm
    if 0.4 * FPS <= first <= min(MAX_INTRO * FPS, len(level) - 2 * FPS):
        return round(first / FPS, 3), "silence", bpm
    return 0.0, "beginning", bpm


def run(file) -> dict:
    path = _song_path(file)
    meta = probe.probe(path, quick=True)
    if not meta["hasAudio"]:
        raise EngineError("UNREADABLE", "No audio track", "Choose a file with sound.")
    if meta["duration"] > MAX_SECONDS + 0.15:
        raise _too_long()
    duration, level, attack = _features(path)
    start, reason, bpm = _suggest(level, attack)
    return {"duration": round(duration, 3), "startAt": start, "bpm": bpm,
            "waveform": _waveform(level), "reason": reason}
