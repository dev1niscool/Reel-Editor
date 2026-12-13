// Extractive helpers. All publishable words come from the current cut or its caption corrections.
// Script cues are marked so the creator can fill in missing details before recording.
import { type Post, type Project, type Transcript, type Word, keptWords } from './project';
import type { ScriptResult } from './types';

export function visibleWords(p: Project, t: Transcript): Word[] {
  return p.cut.keep.length ? keptWords(t, p.cut.keep) : t.words;
}

export function spokenToken(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function spokenLines(p: Project, t: Transcript): string[] {
  const words = visibleWords(p, t);
  const corrections = p.captions.corrections.map(({ from, to }) => ({
    tokens: from.trim().split(/\s+/).map(spokenToken), to: to.trim(),
  })).filter(c => c.to && c.tokens.every(Boolean)).sort((a, b) => b.tokens.length - a.tokens.length);
  const lines: string[] = [];
  let line: string[] = [];
  const flush = () => {
    const text = line.join(' ').replace(/\s+([,.!?])/g, '$1').trim();
    if (text) lines.push(text);
    line = [];
  };
  for (let i = 0; i < words.length; i++) {
    const before = words[i - 1];
    const w = words[i];
    if (before && (w.source !== before.source || w.s - before.e > .65 || w.s < before.s)) flush();
    const correction = corrections.find(c => c.tokens.every((v, j) => v === spokenToken(words[i + j]?.w ?? '')));
    if (correction) {
      i += correction.tokens.length - 1;
      const mark = words[i].w.trim().match(/[,.!?。！？]$/)?.[0] ?? '';
      line.push(correction.to + (correction.to.endsWith(mark) ? '' : mark));
    } else line.push(w.w.trim());
    if (/[.!?。！？]$/.test(words[i].w.trim()) || line.length >= 32) flush();
  }
  flush();
  return lines;
}

// Keep a short list of English function words and speech fillers out of the tag suggestions.
// Retain Unicode letters and digits, so titles and keywords don't lose accents or non-Latin text.
const stopWords = new Set(('the and for are was were that this those from has have had how what where when who just well would could should would ' +
  'hello welcome first away let not your you about then into out why here does doing with every some one two get really there like our their they its his her ' +
  'can cant did dont than very too okay wait again right but because now only been will until all also more going want know there ' +
  'ill ive thats youre able gotta gonna uh um').split(' '));

const sentence = (text: string): string => text.replace(/^\p{Ll}/u, ch => ch.toUpperCase()) + (/[.!?。！？]$/.test(text) ? '' : '.');

export function draftPost(p: Project, t: Transcript, rewrite = false): Post | null {
  const all = spokenLines(p, t);
  const usable = all.filter(l => !/\b(?:start (?:over|again)|try (?:that |this )?again|cut that|one more take)\b/i.test(l));
  const lines = usable.length ? usable : all;
  if (!lines.length) return null;
  const counts = new Map<string, number>();
  for (const line of lines) {
    for (const token of line.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
      if (token.length < 3 || token.length > 36 || stopWords.has(token) || !/\p{L}/u.test(token)) continue;
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
  }
  // Frequency comes first. Prefer detail words over short generic words on ties.
  const keywords = [...counts].sort((a, b) => b[1] - a[1] || Math.min(b[0].length, 9) - Math.min(a[0].length, 9)).slice(0, 10).map(([word]) => word);
  const phrases = lines.filter(line => line.length >= 12 && line.length <= 260);
  const source = phrases.length ? phrases : lines;
  const first = source[0];
  const closing = source.at(-1)!;
  const excerpt = (a: string, b?: string) => [sentence(a), ...(b && spokenToken(a) !== spokenToken(b) ? [sentence(b)] : [])].join('\n\n');
  let caption = excerpt(first, closing);
  if (rewrite) {
    // Rotate through complete excerpts in their original order. A short clip may
    // offer only one honest sentence. Never invent a second take in that case.
    const middle = source[Math.floor(source.length / 2)];
    const variants = [...new Set([caption, excerpt(middle, closing), excerpt(first, middle), excerpt(closing), excerpt(first)])];
    const current = p.post.caption.split('\n\nPhoto credits: ')[0].trim();
    const idx = variants.indexOf(current);
    caption = variants[(idx + 1) % variants.length];
  }
  // Empty tags are valid. Avoid unrelated filler tags for short clips.
  const hashtags = keywords.length >= 5 ? keywords.slice(0, 5).map(k => '#' + k) : [];
  return { caption, hashtags, keywords };
}

export function outlineScript(idea: string): ScriptResult {
  const lines = idea.split(/\r?\n+|(?<=[.!?])\s+/).map(l => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()).filter(Boolean);
  if (!lines.length) lines.push(idea.trim());
  const [topic, ...points] = lines;
  const hook = sentence(topic);
  const body = points.length ? points.map(sentence) : [
    '[Describe the problem in one sentence.]',
    '[Show the first step and explain why it matters.]',
    '[Give one specific example.]',
  ];
  const script = [hook, ...body, '[Show the result. Give viewers one thing to try.]'].join('\n\n');
  const onScreenText = lines.slice(0, 6).map(line => line.split(/\s+/).slice(0, 6).join(' ').replace(/[.!?]+$/, ''));
  return { hook, script, onScreenText };
}
