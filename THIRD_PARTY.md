# Third-party software and media in Reel Editor

Reel Editor is an MIT-licensed derivative of Reel Studio. The original copyright and permission notice are in [LICENSE](LICENSE). The programs, fonts, models and media listed here keep their own licenses. In an installed copy, this file and the software license are in `resources/licenses/`, or `Contents/Resources/licenses/` on macOS. Supplemental license texts are in its `texts/` folder.

## FFmpeg and FFprobe

Reel Editor launches these programs as separate processes. The tools communicate through files and pipes. Each executable is licensed under GNU GPL version 3 and carries the license at `resources/ffmpeg/LICENSE.txt`. The source of Reel Editor itself remains available under MIT.

**Corresponding source is included with each release as `Reel-Editor-<version>-sources.zip`.** The release's SHA-256 manifest covers both the installers and the source archive. The same ZIP accompanies each GitHub Actions build artifact. Anyone redistributing these downloads should keep the matching source archive available alongside them for as long as the corresponding binaries are available.

The archive contains the original tarballs, [the build script](packaging/ffmpeg/build.sh), [the pinned versions, URLs and SHA-256 values](packaging/ffmpeg/sources.txt), packaging helpers and [rebuild instructions](packaging/ffmpeg/README.md). Each installed copy has `resources/ffmpeg/BUILDINFO.txt` with the compiler version and full FFmpeg configuration and `BUILD.json` with pre-signing checksums. The binaries are built from the following components.

| Component | Version | License and purpose |
|---|---|---|
| FFmpeg | 7.1.6 | GPL-3.0 as configured with `--enable-gpl --enable-version3` |
| x264 | 373697b4 | GPL-2.0-or-later, H.264 encoding |
| libass | 0.17.3 | ISC, subtitles |
| FreeType | 2.13.3 | FreeType License, glyph rendering |
| HarfBuzz | 10.4.0 | MIT, text shaping |
| FriBidi | 1.0.16 | LGPL-2.1-or-later, bidirectional text |
| zimg | 3.0.5 | WTFPL-2.0, color conversion |
| zlib | 1.3.1 | Zlib, compression |
| nv-codec-headers, AMF headers | 12.2.72.0, 1.4.36 | MIT, Windows GPU interfaces |
| Intel oneVPL | 2.15.0 | MIT, Windows GPU dispatcher with a MinGW compatibility edit in the recipe |

Apple builds use operating-system frameworks for video and audio acceleration. Windows builds use MSYS2's UCRT64 toolchain and GPU interfaces that load the user's drivers at runtime. GCC compiler runtime libraries are covered by the GCC Runtime Library Exception where applicable. No proprietary GPU driver is distributed. The FFmpeg command-line programs are built with networking disabled. To supply your own compatible programs, set `REELENGINE_FFMPEG` and `REELENGINE_FFPROBE` to absolute paths.

The installer includes `texts/ffmpeg-libraries.txt`, `texts/gpl-3.0.txt`, `texts/lgpl-2.1.txt` and `texts/lgpl-3.0.txt`. Codec patent licensing can vary by use and jurisdiction.

## Python and native libraries

The installer uses CPython 3.11.18 from [python-build-standalone 20261211](https://github.com/astral-sh/python-build-standalone/releases/tag/20261211). The Python Software Foundation license is in the bundled Python tree. Additional notices from that release, including OpenSSL, libffi, SQLite and zlib, are in `texts/python-runtime.txt`. Platform archive names and SHA-256 pins are in [fetch_runtime.py](packaging/fetch_runtime.py).

See [requirements-runtime.hashed.txt](packaging/requirements-runtime.hashed.txt) for exact PyPI versions and accepted wheel hashes. The installed `licenses/runtime-manifest.json` records the selected versions and the digests for the interpreter archive, wheel lock and FFmpeg build. Wheel notices live under `python/Lib/site-packages` on Windows and `python/lib/python3.11/site-packages` on other platforms. Supplemental notices are in `texts/python-libraries.txt`.

| Component | License and use |
|---|---|
| Faster Whisper 1.2.1, CTranslate2, ONNX Runtime and Silero VAD | MIT, speech recognition and voice activity detection |
| OpenCV headless 5.1.0.95 | Apache-2.0, face detection and frame analysis |
| NumPy and OpenBLAS | BSD-3-Clause and additional notices in the wheel |
| Pillow | MIT-CMU, image processing |
| pi-heif 1.4.0 | BSD-3-Clause wrapper for the LGPL-3.0 libraries libheif 1.23.0 and libde265 1.1.0 |
| yt-dlp 2026.12.12 and yt-dlp-ejs 0.9.0 | Unlicense, with MIT and ISC notices for the bundled JavaScript libraries |
| tokenizers, huggingface-hub and hf-xet | Apache-2.0, tokenizer and model interfaces |
| jsonschema, jsonschema-specifications, referencing, rpds-py and attrs | MIT, project validation |
| protobuf, flatbuffers | BSD-3-Clause and Apache-2.0 |
| anyio, click, colorama, filelock, fsspec, h11, httpcore2, httpx2, idna, packaging, PyYAML, tqdm, truststore and typing-extensions | Supporting libraries. See the package notices for MIT, BSD, Apache, MPL and PSF terms. |

The stock Faster Whisper wheel imports PyAV for file decoding. The desktop build adapts its MIT-licensed `audio.py` with [whisper_audio.py](packaging/whisper_audio.py) to use the standalone FFmpeg executable and retains the upstream `pad_or_trim` implementation. This avoids distributing PyAV wheels containing x264 and x265. Speech recognition normally receives decoded NumPy samples directly. The project’s development environment uses upstream PyAV separately.

OpenCV wheels on Linux and macOS include replaceable LGPL FFmpeg 9.0.2 shared libraries. The unused OpenCV Windows FFmpeg plugin is excluded. The `pi-heif` wheels include replaceable shared libraries for HEIC decoding. The corresponding-source ZIP includes FFmpeg 9.0.2, the OpenCV wheel recipe, the pi-heif recipe and both HEIC library sources. Users may modify and replace LGPL libraries and debug their modifications. Changes to signed application files may require re-signing a local copy.

## Music import

The installer includes the [yt-dlp 2026.12.12](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.12) and [yt-dlp-ejs 0.9.0](https://github.com/yt-dlp/ejs/releases/tag/0.9.0) universal PyPI wheels, with no optional dependencies. Their source is released under the Unlicense. The EJS wheel includes Astring 1.9.0 under MIT and Meriyah 7.4.2 under ISC.

The [Deno 2.9.9](https://github.com/denoland/deno/releases/tag/v2.9.9) CLI is distributed under MIT and includes V8 and TypeScript. Only the CLI executable is copied from the official platform ZIP. Its source, dependency versions and licenses are available from the linked release and [upstream lockfile](https://github.com/denoland/deno/blob/v2.9.9/Cargo.lock). Supplemental notices are in `texts/media-tools.txt`. The [media tool manifest](packaging/media-tools.json) records the archive and executable hashes before application signing.

Media obtained with these tools keeps its own copyright and license. Import only music you have permission to download and use, and follow the source service's terms.

## JavaScript and desktop shell

[Electron](https://www.electronjs.org/) is distributed under MIT. See `LICENSE.electron.txt` and `LICENSES.chromium.html` beside the application executable or in the Mac application's Resources directory for the Electron, Chromium and bundled component licenses.

The renderer includes React, React DOM and Scheduler under MIT. [gen_npm_notices.py](packaging/gen_npm_notices.py) collects their full notices and checks the production npm tree. The generated file is `texts/npm-licenses.txt`. The `@reeleditor/ai` workspace is part of this repository and uses the project MIT license.

Inline interface icons use [Lucide](https://lucide.dev/) under ISC, including designs derived from [Feather](https://feathericons.com/) under MIT. Both notices are in `texts/lucide-feather.txt`.

The offline QR generator comes from [Project Nayuki](https://github.com/nayuki/QR-Code-generator/blob/master/typescript-javascript/qrcodegen.ts). The vendored TypeScript file adds a provenance header and module export. Its full notice follows.

> QR Code generator library (TypeScript)
>
> Copyright (c) Project Nayuki. (MIT License)
> https://www.nayuki.io/page/qr-code-generator-library
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
> documentation files (the "Software"), to deal in the Software without restriction, including without limitation
> the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and
> to permit persons to whom the Software is furnished to do so, subject to the following conditions:
> - The above copyright notice and this permission notice shall be included in all copies or substantial portions
>   of the Software.
> - The Software is provided "as is", without warranty of any kind, express or implied, including but not limited
>   to the warranties of merchantability, fitness for a particular purpose and noninfringement. In no event shall
>   the authors or copyright holders be liable for any claim, damages or other liability, whether in an action of
>   contract, tort or otherwise, arising from, out of or in connection with the Software or the use or other
>   dealings in the Software.

## Models and optional downloads

On Windows, ONNX Runtime and CTranslate2 rely on Microsoft Visual C++ v14 runtime libraries. The Reel Editor installer contains no Microsoft redistributable installer. If this dependency is missing or incompatible, Reel Editor offers to download [Microsoft Visual C++ v14 x64 Redistributable 14.52.37029.0](https://github.com/microsoft/winget-pkgs/blob/master/manifests/m/Microsoft/VCRedist/2015%2B/x64/14.52.37029.0/Microsoft.VCRedist.2015%2B.x64.installer.yaml) directly from Microsoft with your permission. Microsoft Setup displays its license terms. If you accept, it installs the shared libraries in the Windows system directory. See [Microsoft's distribution and installation guidance](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist).

The bundled face model is [YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet), copyright 2020 Shiqi Yu, under MIT. Its unmodified `face_detection_yunet_2023mar.onnx` has SHA-256 `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4`. The license is in `texts/yunet-MIT.txt` and beside the model.

Speech model weights are optional downloads. The default English model is [Systran's CTranslate2 conversion of Whisper small.en](https://huggingface.co/Systran/faster-whisper-small.en), based on OpenAI Whisper weights under MIT. The engine's [speech model manifest](engine/reelengine/models/speech-models.json) lists the repositories, revisions, filenames and expected hashes. Check the selected model's own license before redistributing its weights.

OpenAI Codex CLI 0.177.4 is an optional user-initiated download from [OpenAI's GitHub release](https://github.com/openai/codex/releases/tag/rust-v0.177.4) under [Apache-2.0](https://github.com/openai/codex/blob/rust-v0.177.4/LICENSE). The desktop installer contains no Codex executable. The app checks the downloaded archive and executable against [pinned sizes and SHA-256 values](app/src/main/codex-release.json) and stores the verified program under its separate user data directory. Any account access or service usage is governed by the provider's terms.

## Sample video, music and fonts

The “Chasing daylight” sample contains edited Pexels footage under the [Pexels License](https://www.pexels.com/license/). The footage and stills made from it are excluded from the MIT software license. See [the sample credits](site/assets/CREDITS.md), also installed as `resources/sample/CREDITS.md`, for creator links, the generated promotional portrait, synthesized narration and font provenance. The voice model and synthesis tools are not distributed with Reel Editor.

Afterglow, Paper Planes and Night Drive are original instrumentals. They may be used, trimmed and repeated in personal or commercial edits without royalties or credit. The [music directory](tools/music/README.md) contains the score and synthesis details.

| Location | Families and license |
|---|---|
| `resources/fonts/` | Montserrat, Inter, Fraunces, Roboto 3.016 and the DM Sans notice for the embedded interface font. SIL OFL 1.1. See [font sources](packaging/fonts/SOURCES.md). |
| `resources/engine/reelengine/fonts/` | Montserrat, Inter and Fraunces under SIL OFL 1.1. Roboto 2.001047 under Apache-2.0. |
| `resources/templates/fonts/` | Inter, Fraunces, Montserrat and JetBrains Mono under SIL OFL 1.1. |

The full font license texts accompany the installed fonts.
