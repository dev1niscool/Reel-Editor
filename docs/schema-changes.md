# Project file reference

The [JSON schema](../engine/reelengine/schema/project.schema.json) describes the editable project. Preserve unknown optional fields on read and write. Paths in shared examples use forward slashes.

| Field | Meaning |
| --- | --- |
| `sources[].id`, `sources[].path` | Local recording and its project-relative path |
| `sources[].rotation` | Clockwise quarter-turn angle in degrees to display the recording upright |
| `sources[].mirror` | Optional horizontal flip of the reframed source. Captions and B-roll stay readable. |
| `sources[].originalName`, `sources[].hdr` | Source name and video dynamic range metadata |
| `transcript.file`, `transcript.model` | Word timings file and optional speech model identity |
| `cut.keep` | Ordered inclusive `from` and `to` word IDs. A cut can reorder or repeat ranges. |
| `cut.gapCap`, `cut.minSaving` | Pause limit and minimum useful saving in seconds |
| `captions.style`, `captions.corrections`, `captions.hidden` | Presentation, text fixes and suppressed ranges. Caption size uses 1080-wide units. |
| `music.startAt` | Source audio offset in seconds |
| `music.loop` | Optional repetition beginning at the chosen offset. Defaults to off. |
| `music.automation` | Level changes linked to the edit |
| `notes[].attachments` | Up to four project-relative media paths. Companion metadata sits beside each asset. |
| `version` | Last finished version number |

In `work/transcript.json` each word uses `s` and `e` for measured source edges. `ws` and `we` may preserve raw model timing. `p` can store confidence and `gaps` can describe silent runs inside a word. A final version's `timeline.json` instead uses the edited output time for each word occurrence.

See the [sample project](../app/resources/demo-edit/project.json) and its [output timeline](../app/resources/demo-edit/timeline.json).
