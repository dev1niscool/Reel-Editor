"""Executed with the installed Python and the packaged engine as cwd by smoke.cjs."""
import json
import os
import shutil
import subprocess
import sys
from importlib.metadata import version
from pathlib import Path

os.environ["ORT_DISABLE_TELEMETRY"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
os.environ["UCX_VFS_ENABLE"] = "n"

import cv2
import numpy as np
from faster_whisper import decode_audio
from faster_whisper.vad import get_speech_timestamps
from reelengine import tools

resources, work = map(Path, sys.argv[1:])
exe = ".exe" if os.name == "nt" else ""
media = json.loads((resources / "licenses/media-tools.json").read_text(encoding="utf-8"))
for package in ("yt-dlp", "yt-dlp-ejs"):
    if version(package) != media[package]["version"]:
        raise SystemExit(f"Incorrect packaged version for {package}")
for js in ("core.min.js", "lib.min.js"):
    if not (Path(sys.prefix) / ("Lib" if exe else "lib/python3.11") / "site-packages/yt_dlp_ejs/yt/solver" / js).is_file():
        raise SystemExit(f"Missing local yt-dlp-ejs component: {js}")
yt = subprocess.check_output([sys.executable, "-I", "-B", "-m", "yt_dlp", "--ignore-config",
                              "--no-plugin-dirs", "--no-update", "--version"], text=True, timeout=30)
deno = subprocess.check_output([resources / "deno" / ("deno" + exe), "--version"], text=True, timeout=30,
                               env=dict(os.environ, DENO_NO_UPDATE_CHECK="1", DENO_NO_PROMPT="1", NO_COLOR="1"))
if yt.strip() != media["yt-dlp"]["version"] or deno.split()[:2] != ["deno", media["deno"]["version"]]:
    raise SystemExit("Unexpected local media tool version")
print("Local media tool versions verified without downloading media.")
os.environ.update(REELENGINE_FFMPEG=str(resources / "ffmpeg" / ("ffmpeg" + exe)),
                  REELENGINE_FFPROBE=str(resources / "ffmpeg" / ("ffprobe" + exe)),
                  REELENGINE_FONTS=str(resources / "fonts"),
                  REELENGINE_CACHE=str(work / "cache"))
required = {"subtitles", "loudnorm", "ebur128", "blackdetect", "zscale", "overlay", "alimiter", "drawtext", "setparams"}
missing = required - set(tools.filters())
if missing:
    raise SystemExit(f"Missing FFmpeg filters: {sorted(missing)}")

model = resources / "engine/reelengine/models/face_detection_yunet_2023mar.onnx"
detector = cv2.FaceDetectorYN.create(str(model), "", (320, 240), 0.6, 0.3, 5000)
detector.detect(np.zeros((240, 320, 3), np.uint8))
(work / "fonts").mkdir()
shutil.copy(resources / "fonts/Inter-Regular.ttf", work / "fonts")
(work / "test.srt").write_text("1\n00:00:00,000 --> 00:00:00,950\nReel Editor\n", encoding="utf-8")
clip = work / "render test.mp4"
sub = "subtitles=test.srt:fontsdir=fonts:force_style='FontName=Inter,FontSize=22'"
subprocess.run([tools.ffmpeg(), "-nostdin", "-v", "error", "-f", "lavfi", "-i",
                "color=black:s=192x320:r=24:d=1", "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
                "-vf", sub, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(clip)],
               cwd=work, check=True, timeout=60)
probe = subprocess.check_output([tools.ffprobe(), "-v", "error", "-show_streams", "-of", "json", clip], timeout=30)
if {s["codec_name"] for s in json.loads(probe)["streams"]} != {"h264", "aac"}:
    raise SystemExit("Render did not produce H.264 and AAC")
frame = subprocess.check_output([tools.ffmpeg(), "-v", "error", "-i", clip, "-frames:v", "1",
                                 "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"], timeout=30)
if max(frame) < 100:
    raise SystemExit("Caption did not appear on the rendered frame")
audio = decode_audio(clip)
if len(audio) < 15900 or float(np.max(np.abs(audio))) < 0.01:
    raise SystemExit("The speech decoder did not recover the test tone")
get_speech_timestamps(audio)
print("Bundled runtime passed caption, H.264, AAC, speech decoder, VAD and face checks.")
