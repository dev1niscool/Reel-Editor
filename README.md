# Reel Editor

Free, open-source desktop video editor for Windows, macOS and Linux. Cut by transcript, add automatic B-roll and word-timed captions, and mix music locally. Optional AI editing with Codex or Claude.

[Visit the website](https://dev1niscool.github.io/Reel-Editor/) · [Download the desktop app](https://github.com/dev1niscool/Reel-Editor/releases/latest) · [Watch the walkthrough](https://dev1niscool.github.io/Reel-Editor/assets/tour.mp4) · [Privacy and downloads](docs/privacy.md)

[![Reel Editor showing a spoken transcript, an edited video, adjustment controls and filmstrip](site/assets/edited.webp)](https://dev1niscool.github.io/Reel-Editor/)

## Get the app

Choose your platform under **Assets** on the [release page](https://github.com/dev1niscool/Reel-Editor/releases). Download the matching file and compare its SHA-256 hash with `SHA256SUMS.txt`.

| Computer | Download | First launch |
| --- | --- | --- |
| Windows x64 | Setup `.exe` | Run the per-user installer. The app offers verified Microsoft setup if your media engine needs it. |
| Mac with Apple silicon, macOS 15 or later | `.dmg` | Open the disk image and drag Reel Editor to Applications. |
| Linux x64, Ubuntu 24.04 or compatible | `.tar.gz` | Extract the archive and open `reel-editor/reel-editor` from your desktop session. |

The Windows installer is unsigned. The Mac build has an ad hoc signature and no Apple notarization. Your system may warn or block installation. Read the [installation and verification guide](packaging/README.md) before proceeding.

Python, FFmpeg, FFprobe, yt-dlp and Deno come with the app. You can open the sample offline. For your own recordings, select a speech model in the app and download it once. English and multilingual options are available. Each download shows its source and location. [See the components and licenses](THIRD_PARTY.md).

## Try a real edit

1. Choose **Set up later** at the speech download step, continue locally and open **Try sample project**. The sample is a separate copy of *Chasing daylight*.
2. Paste this note into the editor.

   > Cut “The rain had soaked through both our jackets” and make the captions yellow.

3. Play Version 2. The sentence is gone, 23 words remain and the captions are yellow. Switch back to Version 1 to hear the difference.
4. Choose **Export**. The sample produces a 1080 × 1920 MP4, a cover, post text and matching SRT and WebVTT subtitles.

## Make it yours

- **Set the pace.** Choose Natural for longer pauses, Story for three-word captions or Punchy for tighter cuts with highlighted words. Drop in one or more recordings. Search the transcript, jump to a word or restore a phrase.
- **Style the captions.** Click a word, open Captions and preview the line at that point. Adjust the highlight color and pop-in effect. The exported SRT and VTT files stay plain.
- **Get a first cut with visuals.** Connect Codex or Claude and import a new recording. **Automatically add photos and video B-roll** starts on. Reel Editor looks for relevant subjects in the words you keep, checks your Library first and can search Wikimedia Commons, Flickr, the NASA Image and Video Library and iNaturalist. Review the matches in **Visuals**. Some subjects have no suitable match. Turn this off before importing to skip these lookups.
- **Find a specific image.** Open **Find images** in Library or Visuals to search all four sources together or choose one. The Google Images button opens a separate browser search for your words. You can save an image you have permission to use and add it to the Library.
- **Check the credits.** Personal projects can include images marked for noncommercial use. Some sources require attribution or sharing adaptations under the same license. The app keeps creator, source and usage details with imports and includes a credits text file with exports that use credited visuals. Review the terms before sharing.
- **Time the visuals.** Attach a photo or clip to an edit note, choose **Visuals → Match words** for suggestions based on local filenames, or use an animated title. A phrase stays attached to its picture when you cut the preceding line.
- **Mix the soundtrack.** Let the first cut match an original score to your pace and topic, or uncheck **Match an original score** for voice only. You can add your own file or search public YouTube results. The music picker favors official audio and Topic releases. It suggests where the music starts and lets you adjust the in-point, loop and volume. Estimates can miss an intro. Availability and rights vary by track.
- **Keep the decisions you like.** Compare renders, save supported style preferences, check the social overlays and transfer the final video to your phone on trusted Wi-Fi.

## Local editing and optional AI

No account, API key or Reel Editor credits are required. Try `Tighten pauses`, `2 words per caption` or `Animate "whole coast"`. See the [local command guide](ai/README.md#local-notes).

For automatic visuals, flexible notes and script writing, choose one connection in **Settings**.

- **Codex uses your ChatGPT plan.** Reel Editor can install a verified copy of OpenAI’s Codex CLI. Sign in with ChatGPT. Your plan must include Codex and its limits apply. Automatic selects the highest-priority visible model in that CLI. You can pick another model your account supports.
- **Claude requires a separately billed Anthropic API key.** [Anthropic requires prior approval](https://code.claude.com/docs/en/agent-sdk/overview#get-started) for third-party subscription login. Reel Editor uses a developer key for one workspace. Claude Pro and Max subscriptions do not cover these requests. Haiku 5.5 is the default. Sonnet 5 and Opus 5 have [different prices](https://platform.claude.com/docs/en/about-claude/pricing).

Your model choice applies to future AI edits and scripts. A single import can make several requests. The selected provider receives text such as transcripts, notes, draft posts and filenames. Your video and audio stay local. If a connection fails, the editor returns to local mode. It never switches to another provider automatically.

Reel Editor has no usage analytics or crash uploader. Automatic update checks are off by default. See [each optional connection, where files live and how to disconnect](docs/privacy.md).

## Develop and verify

For a source checkout, start with Node 24, CPython 3.11 or uv, and FFmpeg 6.1+ with FFprobe. [Development setup](docs/development.md) lists the native dependencies and all setup destinations.

```sh
node tools/setup.mjs --plan --with-music
node tools/setup.mjs --with-music
npm run dev
```

[Architecture](docs/architecture.md) · [Media engine](engine/README.md) · [Edit versions](docs/versions.md) · [Build installers](packaging/README.md) · [Security](SECURITY.md)

## Credits

Reel Editor builds on the MIT-licensed work of the Reel Studio contributors. Original notices are preserved in [LICENSE](LICENSE). [Third-party software](THIRD_PARTY.md), [sample footage](site/assets/CREDITS.md), [original music](tools/music/README.md), fonts and models have their own terms.
