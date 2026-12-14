# How Reel Editor builds a video

Reel Editor is a desktop application. It turns spoken takes into portrait videos and keeps the source media, text edits and rendered versions separate. The [public site](../site/) plays a fixed example and links to downloads. It has no project or media upload endpoint.

## The components

| Layer | Responsibility | Main entry points |
| --- | --- | --- |
| Desktop UI | Playback, transcript, timeline, adjustments, versions and settings | [React](../app/src/renderer/src/App.tsx), [typed bridge](../app/src/shared/api.ts) |
| Main process | File access, job cancellation, storage, setup, optional connections and exports | [Electron](../app/src/main/index.ts), [preload](../app/src/preload/index.ts), [jobs](../app/src/main/jobs.ts) |
| Editing decisions | Local commands, scripts, saved preferences and optional Codex or Claude suggestions | [Editor](../ai/src/editor.ts), [local notes](../ai/src/localNotes.ts), [allowed actions](../ai/src/tools.ts) |
| Media engine | Source analysis, speech recognition, cuts, rendering and verification | [CLI](../engine/reelengine/cli.py), [render](../engine/reelengine/render.py), [verify](../engine/reelengine/verify.py) |
| Titles and motion | Packaged templates with deterministic frame seeking and transparent video output | [Renderer](../templates/animations/render.mjs), [desktop adapter](../app/src/main/animation.ts) |
| Distribution | Verified runtimes, native packages, install tests, licenses and source archives | [Desktop builds](../packaging/README.md), [release workflow](../.github/workflows/desktop.yml) |

## Follow a new take

1. The main process accepts a local file selection or drop. The engine probes the files with FFprobe, records orientation and timing, and puts copies in the project's `media/` directory.
2. [Transcription](../engine/reelengine/transcribe.py) loads verified Faster Whisper model files locally. The transcript stores words in source time with stable IDs and a source identifier. A language model is unnecessary for this step.
3. [Analysis](../engine/reelengine/analyze.py) and [cut planning](../engine/reelengine/cut.py) identify pauses and potential retakes. The editable cut is an ordered list of inclusive word ranges. A draft can be viewed while additional decisions are made.
4. The editor applies local style rules and supported commands. The connected [Codex](../ai/src/providers/cli.ts) or [Claude](../ai/src/providers/claude.ts) adapter can request structured suggestions. For connected imports, [visual planning](../ai/src/autoVisuals.ts) resolves suggested word spans on the final cut, then checks local files and optional [stock media](../app/src/main/stock.ts). Only allowed editing actions pass through the local validator. A provider response cannot choose a program to run or supply arbitrary application code.
5. The renderer rebuilds the edited timeline, applies the portrait crop, generates [captions](../engine/reelengine/captions.py), places [B-roll](../engine/reelengine/broll.py), mixes [music](../engine/reelengine/music.py), and invokes FFmpeg. Template animations render in an isolated session. The engine records quality checks with the render.
6. A finished version includes its project snapshot and edited word timing. [Export](../app/src/main/export.ts) copies the selected video, associated cover and subtitles when available, and a text file with the post. Files with a colliding name get a numbered suffix.

## Three time coordinates

- **Source time** is measured in seconds within one original recording. It survives reordering. A cover frame can refer to this coordinate even if that moment was cut.
- **Word ID** refers to one word of one source. An anchored visual follows that word across edits. Removed anchors and repeated ranges need special handling.
- **Output time** follows the assembled cut. The renderer writes `timeline.json` in that order. Subtitle timestamps, playback highlighting and the exported MP4 use this timeline. The selected song has its own offset into the original audio.

For example, the included sample has 31 words. Removing `w4` through `w11` leaves the ranges `w0…w3` and `w12…w30`. Source times do not change. Rebuilding the new 23-word timeline moves the later subtitles earlier. The first version remains playable.

## Processes, storage and trust

The UI has a narrow preload bridge. Electron checks that requests come from the main frame. [Request filters](../app/src/main/network.ts) keep the packaged renderer local. The [media protocol](../app/src/main/media.ts) serves eligible files and byte ranges under the active workspace. Folder, link and type checks also run in the main process and engine.

The desktop [engine runner](../app/src/main/engine.ts) passes an argument array to the bundled interpreter. Commands emit line-delimited JSON progress, completion or error events. The main process manages overlapping jobs by project and cleans up child processes during cancellation and exit. Interruption recovery is separate from version selection.

Speech downloads, optional Codex setup, Windows prerequisites and update checks each have a dedicated handler. Online track import runs a separate [yt-dlp helper](../engine/reelengine/youtube_music.py). Library files are local after import. [Image search](../app/src/main/stock.ts) combines Wikimedia Commons with [Flickr](../app/src/main/flickr-images.ts), [NASA](../app/src/main/nasa-images.ts) and [iNaturalist](../app/src/main/nature-images.ts). Automatic lookups compare Commons with one topic-specific service. The main process accepts typed queries or short word spans and constructs provider-specific requests. Manual selections use expiring opaque IDs. [Visual credits](../app/src/main/visual-credits.ts) are read from validated local sidecars for the exported version. A temporary local network listener starts only for an approved phone transfer. Review [online actions and data locations](privacy.md) before extending these boundaries.

## Related contracts

- [Project schema](../engine/reelengine/schema/project.schema.json) and [field notes](schema-changes.md)
- [Drafts, final renders and exported copies](versions.md)
- [Local commands, provider consent and model testing](../ai/README.md)
- [Developer setup](development.md) and [manual editing checks](quality-rubric.md)
