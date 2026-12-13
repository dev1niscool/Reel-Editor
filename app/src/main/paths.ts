// Every filesystem location the app uses lives here, so packaging can adjust one file.
// This module never imports electron: index.ts calls initPaths() with the electron values,
// and tests call it with temp folders.
import { existsSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'

export interface PathContext {
  isPackaged: boolean
  /** process.resourcesPath in production. */
  resourcesPath: string
  /** app.getPath('documents') */
  documentsDir: string
  /** app.getPath('userData') */
  userDataDir: string
  /** The app/ folder in dev (where package.json lives). */
  appDir: string
  /** Optional override of the Reel Editor root (Settings > Storage). */
  rootOverride?: string | null
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
}

let ctx: PathContext | null = null

export function initPaths(c: PathContext): void {
  ctx = { platform: process.platform, env: process.env, ...c }
}

export function setRootOverride(root: string | null): void {
  need().rootOverride = root
}

function need(): PathContext {
  if (!ctx) throw new Error('paths not initialised')
  return ctx
}

const isWin = (): boolean => need().platform === 'win32'
const env = (): NodeJS.ProcessEnv => need().env ?? process.env

/** Repo root in dev (the folder holding app/, engine/, templates/). */
export function repoRoot(): string {
  return resolve(need().appDir, '..')
}

// ---- Reel Editor root (user documents) -----------------------------------------------------

export const BIN_FOLDERS = {
  raw: 'Raw takes',
  broll: 'B-roll',
  music: 'Music',
  images: 'Images',
  exports: 'Exports'
} as const

export type BinKey = keyof typeof BIN_FOLDERS

export function reelEditorRoot(): string {
  const c = need()
  if (env().REELEDITOR_ROOT) return resolve(env().REELEDITOR_ROOT as string)
  if (c.rootOverride) return c.rootOverride
  return join(c.documentsDir, 'Reel Editor')
}

export const projectsDir = (): string => join(reelEditorRoot(), 'Projects')
export const libraryDir = (): string => join(reelEditorRoot(), 'Library')
export const binDir = (bin: BinKey): string => join(libraryDir(), BIN_FOLDERS[bin])
export const stylePath = (): string => join(reelEditorRoot(), 'My style.json')

// ---- App data (not user-facing) -------------------------------------------------------------

export const settingsDir = (): string => need().userDataDir
export const settingsFile = (): string => join(need().userDataDir, 'settings.json')
export const modelsDir = (): string => env().REELEDITOR_MODELS_DIR ?? join(need().userDataDir, 'models')

// ---- Bundled resources -----------------------------------------------------------------------

function resource(...p: string[]): string {
  return join(need().resourcesPath, ...p)
}

/** The folder that contains the `reelengine` Python package. */
export function engineDir(): string {
  if (need().isPackaged) return resource('engine')
  const e = env().REELEDITOR_ENGINE_DIR
  if (e) return resolve(e)
  const repoEngine = join(repoRoot(), 'engine')
  if (existsSync(join(repoEngine, 'reelengine', '__main__.py'))) return repoEngine
  return fakeEngineDir()
}

/** A tiny stand-in engine for UI work before the real one lands. Dev and tests only. */
export function fakeEngineDir(): string {
  return join(need().appDir, 'dev', 'fake-engine')
}

export function engineMode(): 'real' | 'fake' {
  return resolve(engineDir()) === resolve(fakeEngineDir()) ? 'fake' : 'real'
}

export function pythonExe(): string {
  if (need().isPackaged) {
    return isWin() ? resource('python', 'python.exe') : resource('python', 'bin', 'python3')
  }
  const e = env().REELEDITOR_PYTHON
  if (e) return e
  const venv = join(engineDir(), '.venv')
  const venvPy = isWin() ? join(venv, 'Scripts', 'python.exe') : join(venv, 'bin', 'python')
  if (existsSync(venvPy)) return venvPy
  return isWin() ? 'python' : 'python3'
}

/** First match for an executable on PATH, or null. */
export function which(name: string): string | null {
  const exts = isWin() ? (env().PATHEXT ?? '.EXE;.CMD;.BAT').split(';').map((e) => e.toLowerCase()) : ['']
  for (const dir of (env().PATH ?? env().Path ?? '').split(isWin() ? ';' : ':')) {
    if (!dir) continue
    for (const ext of exts) {
      const p = join(dir.replace(/^"|"$/g, ''), name + ext)
      if (existsSync(p)) return p
    }
  }
  return null
}

function bundledBin(name: 'ffmpeg' | 'ffprobe'): string {
  const exe = isWin() ? `${name}.exe` : name
  if (need().isPackaged) return resource('ffmpeg', exe)
  return which(name) ?? name // dev: from PATH
}

export function ffmpegPath(): string {
  return (!need().isPackaged && env().REELENGINE_FFMPEG) || bundledBin('ffmpeg')
}

export function ffprobePath(): string {
  return (!need().isPackaged && env().REELENGINE_FFPROBE) || bundledBin('ffprobe')
}

export function fontsDir(): string | null {
  if (need().isPackaged) return resource('fonts')
  const p = join(repoRoot(), 'packaging', 'fonts')
  return existsSync(p) ? p : null
}

export function sampleDir(): string {
  return need().isPackaged ? resource('sample') : join(repoRoot(), 'site', 'assets')
}

export function templatesDir(): string {
  if (need().isPackaged) return resource('templates')
  return join(repoRoot(), 'templates')
}

/** Small test template shipped with the app, used to prove the animation renderer. */
export function testAnimationDir(): string {
  if (need().isPackaged) return resource('test-animation')
  return join(need().appDir, 'resources', 'test-animation')
}

/** Environment for every engine process. */
export function engineEnv(): NodeJS.ProcessEnv {
  const base = { ...env() }
  // Electron-hosted shells set this; it must never leak into child processes.
  delete base.ELECTRON_RUN_AS_NODE
  for (const k of Object.keys(base)) {
    if (/^(?:OPENAI_|ANTHROPIC_|CODEX_|HF_TOKEN|HUGGING_FACE_HUB_TOKEN|GITHUB_TOKEN|GH_TOKEN|AWS_SECRET)/i.test(k)) delete base[k]
  }
  // The user's own Python setup must not reach the bundled engine. The engine runs
  // with -s -E (engine.ts), which already ignores these; they are removed for any python it starts.
  for (const k of ['PYTHONHOME', 'PYTHONSTARTUP', 'PYTHONSAFEPATH', 'PYTHONINSPECT', 'PYTHONUSERBASE']) delete base[k]
  const out: NodeJS.ProcessEnv = {
    ...base,
    DO_NOT_TRACK: '1',
    ORT_DISABLE_TELEMETRY: '1',
    HF_HUB_DISABLE_TELEMETRY: '1',
    HF_HUB_DISABLE_IMPLICIT_TOKEN: '1',
    HF_HUB_DISABLE_XET: '1',
    HF_HUB_OFFLINE: '1',
    TRANSFORMERS_OFFLINE: '1',
    PYTHONPATH: engineDir(),
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
    PYTHONUNBUFFERED: '1',
    PYTHONNOUSERSITE: '1',
    REELENGINE_MODELS: modelsDir(),
    REELENGINE_ROOT: reelEditorRoot()
  }
  // The engine's cache default ignores Electron's isolated userData directory.
  if (out.REELENGINE_CACHE === undefined && env().REELEDITOR_USER_DATA) out.REELENGINE_CACHE = settingsDir()
  if (out.REELENGINE_CACHE_DIR === undefined && env().REELEDITOR_USER_DATA) out.REELENGINE_CACHE_DIR = join(settingsDir(), 'cache')
  // Only absolute paths: a bare name means "not found", and the engine does its own PATH search.
  if (isAbsolute(ffmpegPath())) out.REELENGINE_FFMPEG = ffmpegPath()
  if (isAbsolute(ffprobePath())) out.REELENGINE_FFPROBE = ffprobePath()
  const fonts = fontsDir()
  if (fonts) out.REELENGINE_FONTS = fonts
  return out
}

export function demoEditDir(): string {
  return need().isPackaged ? resource('demo-edit') : join(need().appDir, 'resources', 'demo-edit')
}

export function denoExe(): string {
  const exe = isWin() ? 'deno.exe' : 'deno'
  return need().isPackaged ? resource('deno', exe) : join(repoRoot(), 'packaging', 'cache', 'deno', exe)
}

export function pythonModuleDir(name: 'yt_dlp' | 'yt_dlp_ejs'): string {
  const python = need().isPackaged ? resource('python') : join(engineDir(), '.venv')
  return join(python, isWin() ? 'Lib' : 'lib/python3.11', 'site-packages', name)
}
