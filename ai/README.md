# @reeleditor/ai

Reel Editor’s editing and writing layer runs locally by default. The same project actions serve offline editing and optional text suggestions from ChatGPT through the official Codex CLI or Claude through the paid Anthropic API. The engine handles transcription, analysis, previews and exports. This package has no third-party runtime dependencies.

## Start a local edit

```ts
import { createAI } from '@reeleditor/ai'

const editor = createAI({ host, settingsDir })
await editor.firstEdit(projectDir, onEvent, signal)
await editor.applyNote(projectDir, 'Yellow captions and tighten pauses', onEvent, signal)
const outline = await editor.writeScript('How I proof sourdough\nMix water and flour\nChill overnight', onEvent)
```

Supply an `EngineHost` and an app-private, writable `settingsDir`. Install the speech model in the desktop app before transcribing new footage. An existing transcript works without that step. A local first edit uses the engine’s take and pause analysis, applies supported style preferences, and can select music from the local Library. It keeps an existing post and cover. When the post is blank it drafts a caption and topic keywords from kept speech, including caption corrections. Short clips with fewer than five usable terms get no filler hashtags.

The offline script helper turns a topic and optional lines of supporting material into a filming outline. Fill in the bracketed directions before recording.

## Local notes

Combine commands with `and` or `then`. The editor saves one version for the complete note. A failed action or render restores the prior project and any preferences saved during that note. Use double quotes around exact words. A destructive cut requires a unique match in the current cut or a specified occurrence. A repeated cut, matching opening title, or setting already at its limit gets a local reply without creating another version.

Recognized commands stay local, including explicitly timed attachments. Mixing a local command with wording the editor cannot match stops the whole note. If an AI provider is selected, an unfamiliar request with no recognized commands can go to ChatGPT. Start a note with **`Local:`** or **`Offline:`** to rule out any Codex request, including a status check, regardless of the wording.

| Goal | Example |
| --- | --- |
| Change caption size, color or position | `Make captions smaller and yellow captions and move captions up` |
| Change case and grouping | `Lowercase captions and 2 words per caption` |
| Follow the speaker one word at a time | `Highlight each word` or `Highlight spoken words in yellow` |
| Pick a highlight color | `Highlight each word in mint` or `Highlight each word in #70C7FF` |
| Animate each caption as it appears | `Pop in captions` |
| Turn either effect off | `Turn off word highlighting` or `Turn off caption motion` |
| Correct matching captions throughout the video | `Replace "flower" with "flour"` |
| Change pacing | `Tighten pauses` or `Relax pauses` |
| Remove a repeated phrase | `Cut the first "let me try again"` |
| Flip the source footage | `Flip video` or `Flip it back` |
| Add or remove zooms | `Zoom on "cold proof"` or `Remove zooms` |
| Add an opening card | `Add title "Better sourdough"` |
| Animate a spoken quote in the desktop app | `Animate "water and flour"` |
| Place a matching local image or clip | `Show coffee cup when I say "first thing"` |
| Place a file attached to this note | `Show this when I say "first thing"` |
| Choose a local track and set the volume | `Add music "piano" and quieter music` |
| Repeat the song from its start point | `Loop music` or `Stop looping the music` |
| Take the music out | `Remove music` |
| Refresh the social draft from the current cut | `Write a post` |
| Try a different excerpt locally | `Local: Rewrite my post caption` |
| Remember a supported preference | `Always highlight each word` or `Always pop in captions` |

Word highlighting defaults to yellow, or mint over yellow text. Use white, yellow, orange, pink, coral, red, blue, sky, green, mint, cyan, purple, black or a six-digit hex color.

`Write a post` uses the current cut and corrections. A standalone `Rewrite my post caption` requests a creative rewrite from the connected provider. In local mode or inside a combined local note, it offers a different excerpt if the cut contains enough sentences. A single sentence can support only one extract.

Media lookup prefers exact names and unique keyword matches in `Library/Images`, `Library/B-roll` and `Library/Music`. The editor asks for more detail when several files match. Local notes never fetch missing assets. The desktop app supplies the animation renderer. The standalone Python host supports ordinary text cards.

## First-edit visuals

When the desktop host supplies `findStock` and a connected import sets `firstCut.visuals`, the provider plans photos and clips using word IDs. The app resolves these against kept speech, checks for gaps around existing visuals, prefers local matches and searches Commons for short topics. New desktop imports set `firstCut.imageSources` to `all`, which lets the host compare a second source for photos. It chooses NASA for space, iNaturalist for nature or Flickr for other subjects. Existing imports without that field retain Commons-only searches. The Google Images shortcut is a manual browser action and is never available as an agent tool. Up to seven additions are staged before the final render. The editor can skip unsuitable or unavailable media. Disabling the option suppresses this pass and video overlays on that first edit.

## Optional paid Claude access

The host supplies a protected `claudeKey` reader and a `model` selector. After the user approves API billing, the desktop app checks the exact model using the Anthropic Models endpoint, saves the key securely if possible and selects `claude-api`. A separate consent record binds that selection to the chosen model. No environment key, subscription or CLI login is consumed by this adapter. Requests go directly to the Anthropic Messages API and contain text and validated editor actions. See [privacy and billing](../docs/privacy.md).

## Optional ChatGPT access

Use the desktop installer to configure the managed Codex CLI. The embedding app supplies `localCodex.bin` as a verified absolute executable path, or a synchronous function returning that path or `null`. The editor never scans PATH for alternative installations. A private `settingsDir/codex` home keeps this sign-in separate from other Codex sessions. Only the official CLI handles credentials. The Codex adapter neither reads tokens nor accepts OpenAI API keys. Automatic uses the first visible model by bundled priority. Overrides must exist in the same offline catalog.

```ts
const editor = createAI({
  host, settingsDir, localCodex: { bin: verifiedCodexPathOrNull },
  onLocalFallback: status => showProvider(status)
})
const choices = await editor.providers() // passive, no CLI launch
const status = await editor.codexStatus() // explicit local check
if (status.state === 'ready' && userOptedIn) await editor.setActive('codex-cli')
await editor.setActive('none') // cancels model requests and returns to local editing
```

The desktop app runs sign-in or sign-out only on request, with `await privateCodexEnv(settingsDir)` and `codexPrivacyArgs()`. Opting into model editing is a separate step. The editor checks for a ChatGPT session before every model request. Signing out and switching to local editing are separate actions. A connection test sends a small synthetic request to OpenAI and can use plan capacity.

If the verified CLI or ChatGPT session becomes unavailable, or a Codex request fails or reaches a usage limit, editing switches to local mode. This revokes the saved selection and cancels other pending Codex requests. The sign-in remains with Codex. Reinstalling the CLI, checking status or restarting the app cannot reconnect it. Choose **Connect ChatGPT** again to opt back in. Cancelling an individual task leaves the selection unchanged. A queued note submitted in local mode stays local even if you connect before it runs.

The optional `onLocalFallback` callback updates the host's connection indicator immediately. The `firstEdit` result also reports `aiEdited`, so a host can distinguish a completed assisted edit from a local fallback. If the operating system prevents both replacing and removing the saved selection, the editor blocks Codex for the current session and reports the file permission issue.

ChatGPT receives text needed for the requested task. This may include the idea, note, project title, transcript, saved style preferences, edit decisions, current post, media filenames, attachment metadata and local render metrics. The CLI supplies its own account and request metadata, including session and installation identifiers. Source footage, sound, still frames and thumbnails stay local. OpenAI’s plan limits and data policies apply. Reel Editor has no credit system or API billing fallback.

Each Codex request uses an ephemeral, read-only session. The editor disables CLI analytics, feedback, telemetry exporters, user config, web access tools, hooks, shell tools, plugins, MCP servers and subagents. It creates a minimal text-only model catalog from the installed CLI’s bundled metadata to exclude model-specific tools. Only validated editor actions are applied. An incompatible CLI fails closed. The editor uses a private temporary directory for the text response and deletes it after the request.

## Development

Run these from the `ai` directory.

```sh
npm run typecheck
npm run build
npm test
node dist/cli.js first-edit --project DIR --engine-cwd ../engine --python PYTHON --root ROOT
node dist/cli.js apply-note --project DIR --note 'Tighten pauses' --engine-cwd ../engine --python PYTHON --root ROOT
node dist/cli.js write-script --idea 'A better sourdough crust'
```

The developer CLI defaults to local editing even when the app is connected. An explicit `--provider codex-cli` also requires `--codex-bin ABSOLUTE_PATH` and a private sign-in in the `codex` subfolder of the chosen `--settings DIR`. Supply only a verified official executable. `--provider replay --fixture FILE` uses local recordings. `pick-takes` requires one of those providers and accepts `--in transcript.json --out cut.json`. The optional developer flag `--record FILE` saves model replies locally and may include project text.

The test suite uses synthetic projects, local fixtures and a disposable mock CLI. It requires neither sign-in nor a live model. Ship the Markdown prompts in `ai/prompts` alongside `dist`, or set `promptsDir` in the host.

### Check a new Codex release locally

After the build, run this opt-in smoke test with a verified official executable.

```sh
node scripts/check-codex.mjs --loopback-only /absolute/path/to/codex
```

The test uses a fresh temporary home, a synthetic sign-in status and a mock Responses endpoint bound to `127.0.0.1`. It verifies a single text request, zero native tools, disabled CLI analytics, no authorization header, and no session databases left in the sign-in folder. It also checks that personal instructions and image parts stay out of the request. No real account or model is used.
