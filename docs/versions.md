# Drafts and finished versions

A project has one editable `project.json`. Each finished render captures the state used to create it. Export copies files from the selected version.

| Location in a project | Purpose |
| --- | --- |
| `media/` | Local source copies |
| `work/transcript.json` | Words and original times |
| `work/assets/` | Imported note attachments and project assets |
| `versions/preview/` | Temporary drafts and short previews, replaced on subsequent previews |
| `versions/v1/`, `versions/v2/` and later | Finished edits with playable `export.mp4` and saved edit data |

## Numbering

A draft or window preview does not change the project's final version number. A final render can reuse the current version when the render inputs have not changed. Changed inputs create a new version. A version selector shows completed videos and skips unfinished folders.

The renderer uses [edit and asset fingerprints](../engine/reelengine/render.py) when choosing a version. The poster, subtitles, local notes and verification reports are separate files. The bundled sample and imported older projects can have fewer files than a new engine render.

## Playback and export

The final `timeline.json` stores output timestamps for each kept word. Captions are retimed to the same edit. Repeated phrases can appear more than once. A deleted phrase should disappear from the picture, audio and subtitles of the new version.

Post text and title changes can be saved without rendering a video again. When you export the **current version**, the app uses the latest title and post. An **earlier version** uses the title and post saved in its project snapshot when available. Exporting again preserves existing copies and chooses a new filename.

A typical export in `Library/Exports/` contains the following files.

```text
Chasing daylight - Version 2.mp4
Chasing daylight - Version 2 cover.png
Chasing daylight - Version 2 caption.txt
Chasing daylight - Version 2.srt
Chasing daylight - Version 2.vtt
```

For sharing, pick the specific output files you need. Project folders can include source clips, private notes, original words and filenames.

## Verification

[Local edit tests](../app/e2e/local-edits.spec.ts) cut a sentence, check the resulting subtitles and compare the original version and source hashes. [Desktop tests](../app/e2e/studio.spec.ts) also check the export bundle, scoped phone link, storage settings and reopening.
