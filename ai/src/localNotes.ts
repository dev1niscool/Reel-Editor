// Local notes use the same validated project actions and version transaction as a model edit.
// Each command sees the result of the previous one. Failure rolls back the complete note.
import * as path from 'node:path';
import type { AttachmentInfo } from './attachments';
import { type FastPlan, normalizeCommand, oneChange, planFastNote } from './fastnote';
import { draftPost, spokenToken, visibleWords } from './localWriting';
import { type Project, type Transcript, type Word, type WordAnchor, anchorWords, wordIndex } from './project';
import { type ToolContext, applyPost, executeTool, listLibraryFiles, load, resolveAsset } from './tools';
import { AIError } from './types';

const unsupported = () => new AIError('offline_note', 'I couldn’t match the whole note. Try “Yellow captions”, “Tighten pauses” or “Zoom on \"your exact words\"”.');
const colors = new Map(Object.entries({
  white: '#FFFFFF', yellow: '#FFD54A', orange: '#FF9C41', pink: '#FF93CE', coral: '#FF694C', red: '#FF5252',
  blue: '#6BB5FF', green: '#6DE59B', mint: '#63EAC7', cyan: '#67EAF7', purple: '#BB9AFF', black: '#000000',
}));

// Remove quotes from the command grammar before splitting. A title or caption may itself
// contain commas, 'and' or command words. Unpaired quotes are never interpreted.
function commands(note: string): string[] {
  if (note.includes('\0') || note.length > 4000) throw unsupported();
  const words: string[] = [];
  const masked = note.replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
    .replace(/(^|\s)'([^'\n]+)'(?=$|[\s,.!?])/g, '$1"$2"')
    .replace(/"([^"\n]+)"/g, (_, text: string) => '\0' + (words.push(text.trim()) - 1) + '\0');
  if (masked.includes('"') || words.some(w => !w)) throw unsupported();
  const parts = masked.replace(/,?\s+and then\s+/gi, ' and ').replace(/,\s*(?:and|then)\s+/gi, ', ')
    .split(/\s*(?:\band\b|\bthen\b|[,;\n]+)\s*/i).map(s => s.trim().replace(/[.!]+$/, '').replace(/^please | please$/gi, '')
      .replace(/\0(\d+)\0/g, (_, i: string) => '"' + words[Number(i)] + '"'));
  if (parts.length > 12 || parts.some(s => !s)) throw unsupported();
  return parts;
}

const permanent = /^(?:always|from now on|remember to)\s+/i;

/** Only these preferences can carry over to future projects. Never replay free-form
 * style text as a cut, an asset lookup, a publication change or a command sequence. */
export function localPreference(text: string, p: Project): FastPlan | null {
  const cmd = text.trim().replace(permanent, '');
  const n = normalizeCommand(cmd);
  const simple = planFastNote(cmd, p);
  if (simple) return simple;
  if (/^(?:remove|no|mute|turn off) music$/.test(n)) {
    return oneChange('music-off', 'choose_music', { track: null }, 'Music is off.');
  }
  const shade = n.match(/^(?:(?:use|make|set) )?(?:captions (?:to )?([a-z]+|#[0-9a-f]{6})|([a-z]+|#[0-9a-f]{6}) captions)$/);
  const key = shade?.[1] ?? shade?.[2];
  const color = key && (key.startsWith('#') ? key.toUpperCase() : colors.get(key));
  if (color) return oneChange('caption-color', 'set_caption_style', { enabled: true, color }, `The captions are ${key}.`);
  const casing = n.match(/^(?:(?:make|use|set) )?(?:captions (?:to )?)?(upper ?case|all caps|lower ?case|sentence case|original case)(?: captions)?$/)?.[1];
  if (casing && n.includes('captions')) {
    const value = casing.startsWith('lower') ? 'lower' : casing.startsWith('sentence') ? 'sentence' : casing.startsWith('original') ? 'as-is' : 'upper';
    return oneChange('caption-case', 'set_caption_style', { case: value, enabled: true }, `The captions use ${casing}.`);
  }
  const count = n.match(/^(?:use )?([1-4]|one|two|three|four) words? (?:per|in each) captions$/)?.[1];
  if (count) {
    const maxWords = Number(count) || ['','one','two','three','four'].indexOf(count);
    return oneChange('caption-words', 'set_caption_style', { maxWords, enabled: true }, `Each caption has up to ${maxWords} ${maxWords === 1 ? 'word' : 'words'}.`);
  }
  const tight = /^(?:(?:tighten|trim|shorten|cut|remove) (?:the )?(?:long )?(?:pauses|gaps|silence)|faster pace|speed up (?:the )?pacing|make it tighter)$/.test(n);
  const relaxed = /^(?:(?:relax|lengthen|keep) (?:the )?(?:pauses|gaps)|slower pace|slow down (?:the )?pacing|give (?:the )?pauses more room)$/.test(n);
  if (tight || relaxed) return oneChange('pace', 'set_gap_cap', { seconds: tight ? .12 : .4 },
    tight ? 'I limited pauses to 0.12 seconds.' : 'I left up to 0.4 seconds between words.');
  return null;
}

function matchPhrase(p: Project, t: Transcript, text: string, occurrence?: string): WordAnchor {
  const tokens = text.trim().split(/\s+/).map(spokenToken);
  const words = visibleWords(p, t);
  const matches: WordAnchor[] = [];
  const idx = wordIndex(t);
  if (tokens.length && tokens.every(Boolean)) {
    for (let i = 0; i + tokens.length <= words.length; i++) {
      const start = idx.byId.get(words[i].id)!;
      if (!tokens.every((v, j) => spokenToken(words[i + j].w) === v && words[i + j].source === words[i].source
          && idx.byId.get(words[i + j].id) === start + j)) continue;
      matches.push({ from: words[i].id, to: words[i + tokens.length - 1].id });
    }
  }
  if (!matches.length) throw new AIError('phrase_missing', `I couldn’t find “${text}” in this cut. Quote consecutive words from the transcript.`);
  if (matches.length > 1 && !occurrence) throw new AIError('phrase_repeated', `“${text}” occurs more than once. Quote a longer phrase or specify the first or last occurrence.`);
  return occurrence?.toLowerCase() === 'last' ? matches.at(-1)! : matches[0];
}

function span(words: Word[]): WordAnchor { return { from: words[0].id, to: words.at(-1)!.id }; }

function subtract(p: Project, t: Transcript, remove: WordAnchor): WordAnchor[] {
  const ids = new Set(anchorWords(t, remove).map(w => w.id));
  const kept: WordAnchor[] = [];
  for (const range of p.cut.keep.length ? p.cut.keep : [span(t.words)]) {
    let segment: Word[] = [];
    for (const w of anchorWords(t, range)) {
      if (!ids.has(w.id)) segment.push(w);
      else if (segment.length) { kept.push(span(segment)); segment = []; }
    }
    if (segment.length) kept.push(span(segment));
  }
  if (!kept.length) throw new AIError('empty_cut', 'That cut would remove the entire video. Quote a shorter phrase.');
  return kept;
}

function opening(p: Project, t: Transcript): WordAnchor {
  const words = visibleWords(p, t);
  if (!words.length) throw new AIError('no_words', 'Add a transcript before placing a title.');
  const selected = [words[0]];
  for (const word of words.slice(1, 8)) {
    const prev = selected.at(-1)!;
    if (word.source !== prev.source || word.s - prev.e > .55 || word.s < prev.s || /[.!?。！？]$/.test(prev.w.trim())) break;
    selected.push(word);
  }
  return span(selected);
}

function fileTerms(s: string): string[] { return s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []; }

/** Prefer exact names, then exact stems, then unique whole-keyword matches. User text
 * never becomes a path. Only files independently listed in the Library are candidates. */
async function localAsset(ctx: ToolContext, query: string, kind: 'music' | 'broll'): Promise<string> {
  const files = kind === 'music' ? await listLibraryFiles(ctx, 'music')
    : [...await listLibraryFiles(ctx, 'images'), ...await listLibraryFiles(ctx, 'broll')];
  const terms = fileTerms(query);
  const matches: { ref: string; score: number }[] = [];
  if (terms.length && !/[:/\\]/.test(query)) {
    for (const ref of files) {
      const name = path.basename(ref);
      const stem = fileTerms(path.parse(name).name);
      const score = name.toLowerCase() === query.toLowerCase() ? 3 : stem.join(' ') === terms.join(' ') ? 2 : terms.every(k => stem.includes(k)) ? 1 : 0;
      if (score && resolveAsset(ctx, ref, kind)) matches.push({ ref, score });
    }
  }
  matches.sort((a, b) => b.score - a.score);
  if (!matches.length) throw new AIError('asset_missing', `No local ${kind === 'music' ? 'song' : 'picture or clip'} matches “${query}”. Import a file into the Library or use a word from its filename.`);
  if (matches[1]?.score === matches[0].score) throw new AIError('asset_ambiguous', `Several files match “${query}”. Use a full name such as “${path.basename(matches[0].ref)}”.`);
  return matches[0].ref;
}

async function specificChange(ctx: ToolContext, text: string, p: Project, t: Transcript, attachments: AttachmentInfo[]): Promise<FastPlan> {
  const n = normalizeCommand(text);
  if (/^(?:(?:loop|repeat) music|(?:stop looping|stop repeating) music)$/.test(n)) {
    if (!p.music.enabled || !p.music.track) throw new AIError('no_song', 'Add a song before changing how it repeats.');
    const loop = !n.startsWith('stop');
    return oneChange('music-loop', 'choose_music', { loop }, loop ? 'The song will repeat if it ends before the video.' : 'The song will play once.');
  }
  const flip = /^(?:flip|mirror)(?: (?:my |the )?(?:video|picture|clip|it))?(?: horizontally)?$/.test(n);
  const back = /^(?:flip (?:it|(?:my |the )?(?:video|picture|clip)) back|unmirror(?: (?:my |the )?(?:video|picture|clip))?|undo (?:the )?flip)$/.test(n);
  if (flip || back) return oneChange('mirror', 'set_mirror', { on: flip }, flip ? 'I flipped the picture horizontally.' : 'I restored the original picture.');
  if (/^(?:remove|clear|no|delete) (?:all |the )?zooms?(?:-ins?)?$/.test(n)) return oneChange('zooms-off', 'set_zoom', { zooms: [] }, 'I removed the zooms.');

  const action = text.match(/^(cut(?: out)?|remove|delete|zoom(?: in)? on|punch in on|animate)(?: (?:the )?(first|last))? "([^"]+)"$/i);
  if (action) {
    const [, verb, occurrence, phrase] = action;
    const anchor = matchPhrase(p, t, phrase, occurrence);
    if (/^(zoom|punch)/i.test(verb)) {
      const zooms = p.zooms.filter(z => z.anchor.from !== anchor.from || z.anchor.to !== anchor.to).map(z => ({ anchor: z.anchor, scale: z.scale }));
      return oneChange('zoom', 'set_zoom', { zooms: [...zooms, { anchor, scale: 1.1 }] }, `I added a zoom on “${phrase}”.`);
    }
    if (/^animate/i.test(verb)) return oneChange('animate', 'add_broll', {
      anchor, treatment: 'animation', animation: { template: 'big-quote', params: { text: phrase } },
    }, `I animated “${phrase}” as you say it.`);
    return oneChange('cut', 'set_cut', { keep: subtract(p, t, anchor) }, `I cut “${phrase}”.`);
  }

  const fix = text.match(/^(?:replace|correct|change) "([^"]+)" (?:with|to) "([^"]+)"(?: in (?:the )?captions)?$/i);
  if (fix) {
    matchPhrase(p, t, fix[1], 'first');
    return oneChange('replace', 'add_caption_correction', { from: fix[1], to: fix[2] }, `I changed “${fix[1]}” to “${fix[2]}” throughout the captions.`);
  }
  const title = text.match(/^(?:add |set |show )?(?:a |the )?(?:title|headline) "([^"]+)"$/i);
  if (title) return oneChange('title', 'add_broll', {
    anchor: opening(p, t), treatment: 'text-pop', params: { text: title[1], style: 'label', tilt: 0 },
  }, `I added “${title[1]}” at the start.`);
  const song = text.match(/^(?:add|play|use|choose) (?:the )?(?:song|music|track) "([^"]+)"$/i);
  if (song) {
    const track = await localAsset(ctx, song[1], 'music');
    return oneChange('song', 'choose_music', { track, level: 'under-voice' }, `I added “${path.basename(track)}” under your voice.`);
  }
  const show = text.match(/^(?:show|place|add) (.+?) (?:when I say|on|over|at) "([^"]+)"$/i);
  if (show) {
    const anchor = matchPhrase(p, t, show[2]);
    const query = show[1].replace(/^"([^"]+)"$/, '$1');
    const file = /^(?:this|it|the attachment|this (?:photo|image|clip|video))$/i.test(query) && !show[1].startsWith('"');
    const asset = file ? attachments.shift()?.asset : await localAsset(ctx, query, 'broll');
    if (!asset) throw new AIError('asset_missing', 'Attach a picture or clip, or replace “this” with a filename from your Library.');
    return oneChange('visual', 'add_broll', { anchor, treatment: 'card-above-head', asset }, `I placed the visual on “${show[2]}”.`);
  }
  throw unsupported();
}

export async function applyPlan(ctx: ToolContext, plan: FastPlan): Promise<boolean> {
  for (const call of plan.calls) {
    if (ctx.signal?.aborted) throw new AIError('cancelled', 'Stopped.');
    if ((await executeTool(ctx, call.name, call.args)).isError) return false;
  }
  return true;
}

export async function applyLocalNote(ctx: ToolContext, note: string, attached: AttachmentInfo[], earlier: AttachmentInfo[]): Promise<{ kind: string; summary: string }> {
  const results: {kind: string; summary: string}[] = [];
  const files = [...(attached.length ? attached : earlier)];
  if (/^when I say /i.test(note.trim()) && files.length) note = 'Show this ' + note.trim();
  if (!attached.length && files.length > 1 && /\b(?:this|it|the attachment) when I say\b/i.test(note)) {
    throw new AIError('asset_ambiguous', 'More than one file is waiting. Attach the one you want to use.');
  }
  for (const command of commands(note)) {
    if (ctx.signal?.aborted) throw new AIError('cancelled', 'Stopped.');
    const { p, t } = await load(ctx);
    if (/^(?:write|draft|rewrite|create|make|update|refresh) (?:a |the |my )?(?:social )?(?:post|post kit|post caption)$/i.test(command)) {
      const post = draftPost(p, t);
      if (!post) throw new AIError('no_words', 'Add a transcript before drafting a post.');
      await applyPost(ctx, post);
      results.push({kind: 'post', summary: 'I drafted a post from the words in your cut.'});
      continue;
    }
    const remember = permanent.test(command);
    const preference = localPreference(command, p);
    if (remember && !preference) throw unsupported();
    const plan = preference ?? await specificChange(ctx, command, p, t, files);
    if (remember) plan.calls.push({ name: 'add_style_rule', args: { rule: command } });
    if (!await applyPlan(ctx, plan)) throw new AIError('local_edit', 'I couldn’t apply the requested change. Check any attached files or try a shorter note.');
    results.push(plan);
  }
  if (attached.length && files.length) throw new AIError('offline_note', 'Give each attached file a place in the video. Try “Show this when I say \"your exact words\"”.');
  return { kind: results.map(r => r.kind).join('+'), summary: results.map(r => r.summary).join(' ') };
}
