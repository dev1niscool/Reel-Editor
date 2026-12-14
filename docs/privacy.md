# Privacy in the desktop app

**You can edit without an account.** The bundled demo and music work offline. To transcribe your own footage, download the model you want under **Settings → Speech model**. After setup, local editing, transcription, captions, previews and exports run on your computer. Reel Editor sends no usage analytics or crash reports to its developers.

To keep a project offline, disconnect either AI provider before editing, leave automatic update checks off and use local files outside cloud-synced folders. This guide covers the packaged desktop app. The public website is hosted on GitHub Pages. Its fonts, scripting, images, music and interactive examples come from that same site. The sample only uses bundled footage. There is no upload form or analytics script. GitHub handles web requests under [its privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

## When the app goes online

Online services can see your public IP address, request time, software information and what you request. Their own privacy policies apply.

| What you do | Who receives the request | What goes out |
| --- | --- | --- |
| Download, resume or re-download a speech model | [Hugging Face](https://huggingface.co/) and its file servers | The selected model name, version, filenames and any download position. Hugging Face receives no recordings or transcripts. |
| Approve a missing Windows component when prompted during a model download or first edit | [Microsoft](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist) | A request for the Visual C++ installer. Reel Editor verifies the file and opens Microsoft Setup for your approval. |
| Choose **Check now** or enable **Check automatically** under **Settings → Software & sources** | [GitHub](https://github.com/dev1niscool/Reel-Editor/releases) | A request for the latest public release. The app compares versions locally. Automatic checks are **off by default**. Enabling them can trigger a check immediately, then about once a day while the app runs. Updates require manual installation. |
| Choose **Install Codex** and confirm the download | [GitHub and its download servers](https://github.com/openai/codex/releases) | A request for a specific Codex version for your operating system and processor. Reel Editor verifies the download and installs its own copy. |
| Connect ChatGPT, sign in or out, or use connected editing | [OpenAI](https://openai.com/policies/privacy-policy/) | Codex handles sign-in using your browser. Connected edits can also send project text and metadata. |
| Confirm Claude or change its active model | [Anthropic](https://www.anthropic.com/legal/privacy) at `api.anthropic.com` | The API key and model ID for a model availability check. The check generates no text. |
| Edit or write with Claude connected | Anthropic Messages API | Authenticated, separately billed text requests. An import or note may require several calls. |
| Import a new take with an AI connection and **Automatically add photos and video B-roll** on | Wikimedia Commons plus Flickr, NASA or iNaturalist | Short subjects from kept speech and requests for matching media. Each photo lookup can compare Commons with one other source. Video searches use Commons. This starts on for connected imports. Turn it off before importing to skip this search. |
| Submit an image search or import a result | The sources selected in **Find images** | The search words and preview requests. **All sources** can contact Wikimedia Commons, Flickr, NASA and iNaturalist. Import requests a larger copy from the selected source. |
| Choose **Google Images** | Google in your usual browser | A separate search with your typed terms. Your browser may use its own cookies and account. Automatic editing never opens Google or sends Google the transcript. |
| Submit a music search, look up a public video link or import a track | [YouTube and Google](https://policies.google.com/privacy) via the bundled [yt-dlp](https://github.com/yt-dlp/yt-dlp) | Search words or a video ID, player requests and possibly a YouTube visitor ID. Search may also try your words with “official audio” added. Import requests audio from Google’s media servers. The bundled Deno helper may run locally. The app does not use your browser’s YouTube cookies. |

## What connecting AI means

**Connecting is optional. A saved connection can stay enabled across launches.** After you approve it, starting or resuming an edit, sending an editing note or asking for a script can send requests without another prompt.

Text can include spoken words from the transcript, titles, ideas, notes, scripts, draft posts, style preferences, edit decisions, settings, filenames, attachment details and render measurements. Codex also sends account, session and installation information. The editor excludes video, audio, images and thumbnails from these requests. It disables Codex analytics and feedback for its copy.

In **Settings → ChatGPT via Codex**, **Disconnect** returns to local editing and keeps the sign-in. **Sign out** also asks Codex to end this app’s separate session. Neither action recalls requests already sent. OpenAI’s terms and your account settings govern how OpenAI handles them.

**Claude uses the paid API.** [Anthropic requires approval to offer subscription sign-in](https://code.claude.com/docs/en/agent-sdk/overview#get-started). Use a key for one workspace from [Claude Console](https://platform.claude.com/). Pro and Max do not cover API charges. Haiku 5.5 is the default. A switch to Sonnet 5 or Opus 5 can change costs. The app asks for confirmation before activating a paid model. Use Anthropic’s workspace spending limits to cap costs.

The main process stores the key in `claude-key.bin` under app data, encrypted using the operating system’s credential storage. Without a supported secure backend it stays in memory for the session. **Disconnect Claude** turns off requests. **Forget key** also removes the local copy. Revoke the key through Claude Console to disable it elsewhere. Neither action undoes charges already incurred. A disconnected or failed provider never enables the other one.

**Automatic visuals** checks local library filenames and can look up short topics from kept speech. The model identifies word positions. The app builds the queries locally, filtering likely names, contact information and sensitive terms. These filters can miss context. Disable this option for private subjects. Image services receive the search terms only. The editor saves matches in `Library/Images` and `Library/B-roll` with source information. Imports started in v0.3.0 keep their Wikimedia-only search scope if resumed. Deleting an edit leaves the Library copies intact.

### Sources and credits

| Source | Search and downloads | Terms shown with the result |
| --- | --- | --- |
| [Wikimedia Commons](https://commons.wikimedia.org/) | `commons.wikimedia.org`, `thumb.wikimedia.org`, `upload.wikimedia.org` | CC0 photos and clips |
| [Flickr](https://www.flickr.com/creativecommons/) | Public tags and photo metadata on `www.flickr.com`, JPEGs from `live.staticflickr.com` | Public domain, CC0 or selected Creative Commons licenses, including noncommercial and share-alike |
| [NASA](https://images.nasa.gov/) | `images-api.nasa.gov`, `images-assets.nasa.gov` | [NASA media usage guidelines](https://www.nasa.gov/nasa-brand-center/images-and-media/). Some images include third-party work. |
| [iNaturalist](https://www.inaturalist.org/) | `api.inaturalist.org`, `inaturalist-open-data.s3.amazonaws.com` | CC0, CC BY or CC BY-NC |

No extra account or API key is needed for these searches. Preview and import requests omit browser cookies and reject redirects. The editor checks file size, image headers and dimensions before decoding. It re-encodes downloaded photos to remove embedded metadata.

**Review the terms on the source page before posting.** Personal use alone does not grant blanket permission. BY requires attribution, NC means noncommercial use and SA can require the same license for adaptations. Credits are available in Library and Visuals. When metadata is available for a visual in the chosen version, exporting saves a separate credits text file beside the video. Include the necessary credits when you share. They are not burned into the video or automatically posted.

## Sharing a finished video

**Send to my phone → Start local link** serves the exported video, its filename and your post caption directly from your computer. **The link uses unencrypted HTTP.** Use trusted Wi-Fi and check the selected network. Anyone who can reach the computer and has the link or QR code can access the share. Close the panel to stop sharing. It also expires after 15 minutes. Copies already saved remain.

Rendering animations can also use a temporary local address (`127.0.0.1`). Only this computer can reach it.

Source pages, Instagram and cloud drives open in your usual browser and may use its cookies. The email option opens a draft containing the filename. You attach and send the video yourself. System sharing, security checks, clipboard sync and backups follow your device settings.

## Where your files stay

**Settings → Where your videos are kept** shows the active folder. It defaults to `Documents/Reel Editor`. Changing folders leaves existing files in place.

- `Projects/<project>/` holds copied footage in `media/`, notes and edits in `app.json` and `project.json`, transcripts and attachments in `work/`, and previous renders and captions in `versions/`.
- `Library/` holds raw takes, B-roll, music, images and separate copies in `Exports/`. Online imports include a nearby `.<filename>.credits.json` file with source details.
- `My style.json` holds saved editing preferences.

App data normally lives in `%APPDATA%\Reel Editor` on Windows, `~/Library/Application Support/Reel Editor` on macOS or `~/.config/Reel Editor` on Linux (`$XDG_CONFIG_HOME/Reel Editor` if configured). It includes `settings.json`, `updates.json`, local timing history, caches, `models/`, and, if used, `tools/codex/`, `ai/ai-settings.json` and the private sign-in folder `ai/codex/`. Keep this folder private. **Settings → Software & sources → Installed components** lists software sources and locations.

Speech models from [the pinned Hugging Face revisions](../engine/reelengine/models/speech-models.json) go under `models/<model-name>/` in app data. Changing models leaves previous downloads in place. The optional [official Codex binary](../app/src/main/codex-release.json) goes under `tools/codex/0.177.4/` as `codex.exe` on Windows or `codex` on macOS and Linux. These installs are private to Reel Editor. The [Windows prerequisite guide](../packaging/README.md#download-and-verify) describes the separate Microsoft installer and system paths.

Codex, stock video and music imports use temporary folders that the app tries to remove after each task. Interrupted jobs may leave files behind. Paused speech downloads keep partial files for resuming.

Deleting a project sends it to the system trash. Check originals, library copies, exports, old folders and backups separately. Uninstalling can leave documents and app data behind. Sign out before removing app data. Back up anything you want to keep and quit the app before deleting files.

### Check the source

[Storage](../app/src/main/paths.ts) · [Local animation rendering](../templates/animations/render.mjs) · [Speech downloads](../engine/reelengine/transcribe.py) · [Windows setup](../app/src/main/windows-runtime.ts) · [Updates](../app/src/main/update-check.ts) · [Codex installation](../app/src/main/managed-codex.ts) · [Connected editing](../ai/README.md) · [Claude API](../ai/src/providers/claude.ts) · [Key storage](../app/src/main/claude-key.ts) · [Visual search](../app/src/main/stock.ts) · [Music search](../engine/reelengine/youtube_music.py) · [Phone sharing](../app/src/main/phone-share.ts)
