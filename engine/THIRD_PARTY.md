# Third-party components shipped with the Reel Editor engine

The Reel Editor engine is available under the [MIT license](../LICENSE). Third-party
files retain their own licenses. The [desktop notices](../THIRD_PARTY.md) cover the
installed runtime, its source packages and the separately distributed executables.

## Bundled in the `reelengine` package

| Component | Files | License | Notes |
|---|---|---|---|
| YuNet face detector | `reelengine/models/face_detection_yunet_2023mar.onnx` | MIT, © 2020 Shiqi Yu | Unmodified [OpenCV Model Zoo](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) model. [License](reelengine/models/LICENSE-YuNet-MIT.txt) and [checksum](reelengine/models/README.md). |
| Montserrat (SemiBold, variable) | `reelengine/fonts/Montserrat-*.ttf` | SIL OFL 1.1 | `fonts/OFL-Montserrat.txt` |
| Inter (Regular, Medium, SemiBold, Bold) | `reelengine/fonts/Inter_*.ttf` | SIL OFL 1.1 | `fonts/OFL-Inter.txt` |
| Fraunces (SemiBold, Bold) | `reelengine/fonts/Fraunces_*.ttf` | SIL OFL 1.1 | `fonts/OFL-Fraunces.txt` |
| Roboto (Regular, Medium, Bold) v2.001047 | `reelengine/fonts/Roboto-*.ttf` | Apache 2.0 | `fonts/LICENSE-Roboto-Apache-2.0.txt` |

The bundled font license texts are in [reelengine/fonts](reelengine/fonts).

## Optional model download (only on request)

| Component | License | Notes |
|---|---|---|
| Whisper `small.en` (CTranslate2 conversion, `Systran/faster-whisper-small.en`) | MIT (OpenAI Whisper weights and Systran conversion) | `python -m reelengine download-model` installs the model in the app data folder. Additional supported repositories, revisions and checksums are listed in [speech-models.json](reelengine/models/speech-models.json). |

## Python packages (installed from `engine/requirements.txt`)

| Package | License |
|---|---|
| numpy | BSD-3-Clause |
| pillow | MIT-CMU (HPND) |
| opencv-python-headless | Apache 2.0. See the bundled wheel notices for FFmpeg libraries and build dependencies. |
| faster-whisper | MIT |
| ctranslate2 | MIT |
| onnxruntime | MIT |
| av (PyAV), source development only | BSD-3-Clause. Binary wheels can include GPL codecs such as x264 and x265. |
| tokenizers, huggingface-hub, hf-xet | Apache 2.0 |
| jsonschema, jsonschema-specifications, referencing, attrs, rpds-py | MIT |
| tqdm | MPL 2.0 + MIT |
| numpy deps, click, colorama, filelock, fsspec, idna, packaging, pyyaml, protobuf, flatbuffers, anyio, h11, httpx2, httpcore2, truststore, typing-extensions | BSD / MIT / Apache 2.0 / PSF |

The [desktop build](../packaging/fetch_runtime.py) uses pinned, hashed wheels and replaces
Faster Whisper's PyAV decoder with an adapter for the bundled FFmpeg subprocess. PyAV remains a
dependency of the upstream Faster Whisper wheel for development installations.

The desktop's separate online song helper uses the downloader packages in
[packaging/requirements-extra.txt](../packaging/requirements-extra.txt). See the
[desktop notices](../THIRD_PARTY.md) for their licenses. They are optional for
the local editing CLI.

The desktop includes `pi-heif` for HEIC/HEIF photos. This decode-only build includes
libheif and libde265 under LGPL 3.0. The extra decoder is optional in source installations.

## FFmpeg and FFprobe

The desktop runs these as separate programs. The [build recipe](../packaging/ffmpeg/build.sh)
uses [pinned source releases](../packaging/ffmpeg/sources.txt), including FFmpeg 7.1.6,
libass, zimg and x264. See the [desktop notices](../THIRD_PARTY.md) for the corresponding
licenses and source distribution details.

Source installations need FFmpeg 6.1 or newer for phone rotation handling. Required components
include H.264 encoding via libx264, AAC, the `subtitles` and `setparams` filters, loudness
measurement and limiting. The `zscale` filter enables HDR tone mapping.
