// Validate all file references proposed by the model against local media directories.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// ---------------------------------------------------------------- paths

export class UnsafePathError extends Error {
  constructor(message: string) { super(message); this.name = 'UnsafePathError'; }
}

const DRIVE = /^[A-Za-z]:/;

/** Why a project path string is refused before it is resolved (null = acceptable shape). */
export function pathProblem(ref: unknown): string | null {
  if (typeof ref !== 'string' || !ref.trim()) return 'empty path';
  if (ref.includes('\0')) return 'NUL byte in path';
  const s = ref.replace(/\\/g, '/');
  if (s.startsWith('//')) return 'UNC or device path';
  if (s.startsWith('/') || DRIVE.test(s)) return 'absolute path';
  if (s.split('/').some((p) => p === '..')) return "'..' in path";
  return null;
}

/** realpath of `p`, or of its nearest existing ancestor + the rest (for files not written yet). */
function realish(p: string): string {
  let cur = path.resolve(p);
  const rest: string[] = [];
  for (;;) {
    try { return path.join(fs.realpathSync.native(cur), ...rest.reverse()); } catch { /* not there yet */ }
    const parent = path.dirname(cur);
    if (parent === cur) return path.join(cur, ...rest.reverse());
    rest.push(path.basename(cur));
    cur = parent;
  }
}

function inside(child: string, base: string): boolean {
  const norm = (x: string) => (process.platform === 'win32' ? x.toLowerCase() : x);
  const rel = path.relative(norm(realish(base)), norm(child));
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

// The project and app root can be user-selected locations. Descendant media and
// work folders must never redirect a read, write or cleanup to another directory.
export function plainDirectory(root: string, ...segments: string[]): boolean {
  let dir = root;
  try {
    for (const segment of segments) {
      dir = path.join(dir, segment);
      const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) return false;
    }
    return true;
  } catch { return false; }
}

export type PathMode = 'read' | 'write';

/** project.json path -> { ref (portable, relative), abs (real) } inside the allowed folders:
 * read: <project>/media, <project>/work, <root>/Library; write: <project>/work, <project>/versions.
 * An absolute input is accepted only when it already lies inside one of them, and comes back as
 * the relative ref. Symlinks and `..` are resolved BEFORE the check. Throws UnsafePathError. */
export function safeResolve(projectDir: string, root: string, ref: string, mode: PathMode = 'read'): { ref: string; abs: string } {
  if (typeof ref !== 'string' || !ref.trim() || ref.includes('\0')) throw new UnsafePathError('empty or invalid path');
  const s = ref.replace(/\\/g, '/');
  if (s.startsWith('//')) throw new UnsafePathError(`network or device paths are not allowed: ${ref}`);
  const bases: [string, string][] = mode === 'read'
    ? [[path.join(projectDir, 'media'), 'media'], [path.join(projectDir, 'work'), 'work'], [path.join(root, 'Library'), 'Library']]
    : [[path.join(projectDir, 'work'), 'work'], [path.join(projectDir, 'versions'), 'versions']];
  const cand = s.startsWith('/') || DRIVE.test(s) ? ref
    : s.startsWith('Library/') ? path.join(root, s) : path.join(projectDir, s);
  const real = realish(cand);
  for (const [base, prefix] of bases) {
    if (plainDirectory(path.dirname(base), path.basename(base)) && inside(real, base)) {
      const rel = path.relative(realish(base), real).split(path.sep).join('/');
      return { ref: rel ? `${prefix}/${rel}` : prefix, abs: real };
    }
  }
  throw new UnsafePathError(`"${ref}" is outside this project's media/work folders and the Library`);
}

/** The Python engine does not need AI credentials. */
export function childEnv(base: NodeJS.ProcessEnv = process.env, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries({ ...base, ...extra }).filter(([k]) => !/^(ANTHROPIC_|OPENAI_|CODEX_)/i.test(k)));
}

/** Give Codex just OS essentials and its normal sign-in location. Do not forward
 * account overrides, other applications' credentials, debug logs or runtime hooks. */
const CLI_KEYS = new Set([
  'PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'WINDIR', 'LOCALAPPDATA', 'APPDATA',
  'PROGRAMFILES', 'PROGRAMDATA', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR', 'CODEX_HOME',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR',
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_CURRENT_DESKTOP',
]);
export function cliEnv(base: NodeJS.ProcessEnv = process.env, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const source of [base, extra]) {
    for (const [key, value] of Object.entries(source)) {
      const k = key.toUpperCase();
      if (CLI_KEYS.has(k)) env[k] = value;
    }
  }
  return env;
}

/** The dev CLI's settings folder: OUTSIDE Documents, which is often synced to OneDrive or iCloud
 *. */
export function devSettingsDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return path.join(env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Reel Editor', 'ai-dev');
  if (platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Reel Editor', 'ai-dev');
  return path.join(env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'reel-editor', 'ai-dev');
}
