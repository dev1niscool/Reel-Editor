"""Reel Editor's file decoder for the bundled MIT Faster Whisper 1.2.1.

The engine passes NumPy arrays directly. If a caller supplies a local file,
use the same network-disabled FFmpeg executable as the rest of the engine.
The stock PyAV wheels include GPL codecs and are excluded from the installer.
"""
import os
import subprocess
from pathlib import Path

import numpy as np


def decode_audio(input_file, sampling_rate=16000, split_stereo=False):
    """Return float32 PCM, or a (left, right) pair, as in Faster Whisper."""
    from reelengine.tools import ffmpeg

    if isinstance(input_file, (str, os.PathLike)):
        path = Path(input_file).resolve(strict=True)
        if not path.is_file():
            raise ValueError("Audio input must be a local file")
        source, data = str(path), None
    else:
        source, data = "pipe:0", input_file.read()
    command = [ffmpeg(), "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe",
               "-i", source, "-map", "0:a:0", "-ac", "2" if split_stereo else "1",
               "-ar", str(int(sampling_rate)), "-f", "s16le", "pipe:1"]
    result = subprocess.run(command, input=data, capture_output=True, check=True, timeout=1800)
    audio = np.frombuffer(result.stdout, dtype="<i2").astype(np.float32) / 32768.0
    return (audio[::2], audio[1::2]) if split_stereo else audio
