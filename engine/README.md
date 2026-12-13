# Reel Editor media engine

The desktop app runs this local Python CLI for transcript timing, cuts, captions, graphics,
music and video export. The engine accepts local files. Speech recognition runs on the
machine using a verified set of Whisper weights. A project with a transcript can render
without a speech model.

## Run from source

For desktop development, follow the [source setup guide](../docs/development.md).
It installs the engine, HEIC decoder and test tools into `engine/.venv`.
For the engine alone, install CPython 3.11 with venv support and FFmpeg 6.1+
with ffprobe, libx264, AAC and libass. Include zscale for HDR phone footage.
From `engine` on Linux or macOS, run the following commands.

```sh
python3.11 -m venv .venv
.venv/bin/python -I -B ../tools/setup_python.py
source .venv/bin/activate
python -m reelengine doctor
```

On Windows, create the environment with `py -3.11 -m venv .venv`, run
`.venv\Scripts\python.exe -I -B ..\tools\setup_python.py`, then activate it
with `.venv\Scripts\Activate.ps1`. Skip creation and setup if the desktop
setup already prepared this environment.

`doctor` checks local dependencies and verifies the selected model's files. It reports
a missing model on a fresh install. Only the explicit `download-model` command requests
weights. For English, `small.en` is the default at about 486 MB. `tiny.en` uses 78 MB.
Use `small` for multilingual audio. Choose the same model when transcribing.

```sh
python -m reelengine download-model --name small.en
python -m reelengine init --project ./Demo --title "First edit" ./take.mp4
python -m reelengine transcribe --project ./Demo --model small.en
python -m reelengine autocut --project ./Demo --gap-cap 0.25
python -m reelengine render --project ./Demo --draft
python -m reelengine render --project ./Demo
```

Commands emit line-delimited JSON events on stdout and diagnostics on stderr.
`progress` reports a stage and percentage. The last event is `done` with a result
or `error` with a stable code and a user message. `python -m reelengine --help`
lists the available commands.

## Local files and editing

* [project.json](reelengine/schema/project.schema.json) describes the edit. The `cut.keep`
  ranges refer to inclusive word IDs in `work/transcript.json`. Reordered and repeated
  ranges are supported. A graphic or zoom with a fully removed anchor is skipped.
* `captions` writes `work/captions.ass`, `.srt` and `.vtt`. A final render puts
  `export.mp4`, `export.srt`, `export.vtt` and the cover under `versions/vN/`.
  Drafts and `--window 1.2:4.5` previews use `versions/preview/`. Subtitle cues
  follow the exported timeline, apply corrections and omit hidden words. Turning
  off burn-in still allows subtitle export. No visible cues means no sidecar files.
* `timeline.json` records each kept word's edited `s` and `e` seconds, including
  repeated occurrences. Windows leave the full timeline intact. Project files,
  caches, transcripts and internal reports may include uncorrected words, hidden
  text and local paths. Share only the finished media and desired subtitles.
* `music.loop` is optional and off by default. Enable it to repeat a short song
  from `music.startAt` with crossfades. Ducking, word-based volume changes and
  `music.fadeOut` still apply. `work/audio/mix.json` reports the resulting loudness,
  peak level, measured speech gap and repeat count.

## Find a starting point for a song

Point `REELENGINE_ROOT` at the folder containing `Library`. The `song-info` command
accepts an absolute path to a regular audio file under `Library/Music`. It supports
tracks up to 15 minutes long and requires no listening model.

```sh
python -m reelengine song-info --file "$REELENGINE_ROOT/Library/Music/Example.mp3"
```

The result contains `duration` and `startAt` in seconds, a 160-point `waveform`
normalized to 0–1 and an estimated `bpm`, which is `null` when uncertain.
The `reason` field explains the suggested start.

| Value | Interpretation |
|---|---|
| `beat` | A regular beat begins after an irregular, speech-like passage. |
| `music` | Sustained music follows a speech-like passage. |
| `silence` | The track begins with quiet audio. |
| `beginning` | Keep the original opening. |

This is a timing estimate based on changes in energy and rhythm. It can miss speech
over a continuous backing track or mistake a sparse instrumental intro for speech.
The result never changes the file or edits a project.

## Network and storage

The media CLI processes local files. The desktop's optional online song search and
import run [a separate helper](reelengine/youtube_music.py) in an isolated process
on request. That helper contacts YouTube and, for imports, its audio delivery hosts.
The media CLI does not load that helper or require its online dependencies.

The explicit model installer uses fixed HTTPS endpoints on Hugging Face and its
download hosts. Requests identify the selected public repository, revision and file.
The host can see the usual network metadata, including the IP address. No project
data or Hugging Face credentials are sent. Missing models never trigger an automatic
download. Each file must match the size and SHA-256 in the bundled
[manifest](reelengine/models/speech-models.json) before loading. Interrupted setup
resumes from `.part` files. Re-running setup checks an existing installation locally.

For offline transfer, copy the verified model folder with its exact name and all its
files into the destination models directory. `REELENGINE_MODELS` points to the parent
of the model folders. The standalone CLI defaults to `~/.local/share/reel-editor/models`
on Linux, `~/Library/Application Support/Reel Editor/models` on macOS and
`%APPDATA%\Reel Editor\models` on Windows. The desktop app supplies its own paths.
`REELENGINE_MODEL` selects the default model. `REELENGINE_ROOT` selects the project
and media library root. `REELENGINE_FFMPEG` and `REELENGINE_FFPROBE` select local binaries.

The engine sets offline and telemetry opt-outs before importing speech libraries.
Library-wide correction hints are off by default. `REELENGINE_HINT_LIBRARY=1` permits
reading corrections from other local projects. `REELENGINE_VOCAB=0` disables automatic
respelling after transcription. Raw footage and local edits stay on this machine during
engine processing. Optional AI integrations run separately in the desktop app.

## Tests

```sh
python -m pytest -q tests
```

The suite creates synthetic media, performs real FFmpeg renders and exercises model
resume behavior against a loopback server. It requires no model download. On Linux
with `strace` available, the offline tests also deny and inspect native connection attempts
during voice detection. Some tests need optional hardware, encoders or local samples.

See [third-party notices](THIRD_PARTY.md) for the bundled model and fonts, and the
[packaging scripts](../packaging/) for the separate desktop runtime and hashed wheels.
