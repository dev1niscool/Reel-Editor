// Whole-video changes that can be applied without a model, including when ChatGPT is on.
// Match the ENTIRE instruction. Searching for a substring could invert a negative request
// or apply part of a sentence to the wrong section of the video.
import type { Project } from './project';

export interface FastCall { name: string; args: Record<string, unknown> }
export interface FastPlan { kind: string; calls: FastCall[]; summary: string }

export function oneChange(kind: string, name: string, args: Record<string, unknown>, summary: string): FastPlan {
  return { kind, calls: [{ name, args }], summary };
}

/** A recognized command with nothing left to change is still a local command. */
export function unchanged(summary: string): FastPlan {
  return { kind: 'unchanged', calls: [], summary };
}

export function normalizeCommand(note: string): string {
  return note.toLowerCase().replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '')
    .replace(/^please,? |,? please$/g, '').replace(/\b(?:the |my )?(?:captions?|subtitles?|subs|words on screen|text)\b/g, 'captions')
    .replace(/\b(?:the |my )?(?:background music|music|beat)\b/g, 'music').trim();
}

export function planFastNote(note: string, p: Project): FastPlan | null {
  const n = normalizeCommand(note);
  if (!n || n.length > 80) return null;
  const style = p.captions.style;
  const size = Number(style.size) || 105;
  if (/^(?:(?:no|remove|turn off|take out|get rid of|hide|without) captions|(?:turn )?captions off)$/.test(n)) {
    return p.captions.enabled ? oneChange('captions-off', 'set_caption_style', { enabled: false }, 'I took the captions off.') : unchanged('Captions are already off.');
  }
  if (/^(?:(?:add|turn on|put back|bring back|show|enable) captions|(?:turn )?captions on)$/.test(n)) {
    return p.captions.enabled ? unchanged('Captions are already on.') : oneChange('captions-on', 'set_caption_style', { enabled: true }, 'I put the captions back on.');
  }
  const smaller = /^(?:(?:make )?captions (?:a bit |a little )?smaller|(?:use |make )?smaller captions|captions (?:are )?too (?:big|large)|shrink captions)$/.test(n);
  const bigger = /^(?:(?:make )?captions (?:a bit |a little )?(?:bigger|larger)|(?:use |make )?(?:bigger|larger) captions|captions (?:are )?(?:hard to read|too (?:small|tiny))|enlarge captions)$/.test(n);
  if (smaller || bigger) {
    const next = Math.round(Math.min(160, Math.max(80, size * (smaller ? 0.85 : 1.15))));
    if (smaller ? next >= size : next <= size) return unchanged(smaller ? 'Captions are already at the smallest size.' : 'Captions are already at the largest size.');
    const change = smaller ? 'smaller' : 'bigger';
    return oneChange(`captions-${change}`, 'set_caption_style', { size: next, enabled: true }, `I made the captions a bit ${change}.`);
  }
  const up = /^(?:(?:move |put |make )?captions (?:up|higher)(?: a bit| a little)?|(?:higher|raise) captions|captions (?:are )?too low)$/.test(n);
  const down = /^(?:(?:move |put |make )?captions (?:down|lower)(?: a bit| a little)?|lower captions|captions (?:are )?too high)$/.test(n);
  if (up || down) {
    const pos = Number(style.position) || 0.75;
    const next = Math.round(Math.min(0.85, Math.max(0.5, pos + (up ? -0.06 : 0.06))) * 100) / 100;
    if (up ? next >= pos : next <= pos) return unchanged(up ? 'Captions are already at the highest position.' : 'Captions are already at the lowest position.');
    const direction = up ? 'up' : 'down';
    return oneChange(`captions-${direction}`, 'set_caption_style', { position: next }, `I moved the captions ${direction} a little.`);
  }

  const m = p.music;
  const missing = !m.enabled || !m.track;
  if (/^(?:(?:no|remove|turn off|take out|get rid of|without|kill|mute) music|(?:turn )?music off)$/.test(n)) {
    if (missing) return unchanged('Music is already off.');
    return oneChange('music-off', 'choose_music', { track: null }, 'I took the music out.');
  }
  if (/^(?:(?:make |turn )?music (?:a little |a bit )?(?:quieter|softer|down|less loud)|music (?:is )?too loud|(?:quieter|softer|lower|turn down) music)(?: a bit| a little)?$/.test(n)) {
    if (missing) return unchanged('There is no song to adjust. Add a song in Music first.');
    if (m.level === 'quiet') return unchanged('Music is already at the quietest level.');
    return oneChange('music-quieter', 'choose_music', { track: m.track, level: 'quiet' }, 'I turned the music down so your voice comes through.');
  }
  if (/^(?:(?:make |turn )?music (?:a little |a bit )?(?:louder|up)|music (?:is )?too (?:quiet|soft)|(?:louder|raise|turn up|can'?t hear) music)(?: a bit| a little)?$/.test(n)) {
    if (missing) return unchanged('There is no song to adjust. Add a song in Music first.');
    if (m.level !== 'quiet') return unchanged('Music is already at the highest level for speech.');
    return oneChange('music-louder', 'choose_music', { track: m.track, level: 'under-voice' }, 'I turned the music up a little, still under your voice.');
  }
  return null;
}
