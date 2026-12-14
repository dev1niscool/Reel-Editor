import { app, BrowserWindow, clipboard, dialog, ipcMain, session, shell, type IpcMainInvokeEvent } from 'electron'
import { existsSync, promises as fs, realpathSync } from 'node:fs'
import { basename, join } from 'node:path'
import {
  binDir,
  denoExe,
  pythonModuleDir,
  engineDir,
  engineEnv,
  engineMode,
  initPaths,
  ffmpegPath,
  ffprobePath,
  pythonExe,
  reelEditorRoot,
  setRootOverride,
  settingsDir
} from './paths'
import { createEngineRunner, killAllEngines, toUserError, type RunEngine } from './engine'
import { logDuration } from './diagnostics'
import { handleMediaProtocol, registerMediaScheme } from './media'
import {
  addChat,
  detail,
  ensureRoot,
  listProjects,
  listVersions,
  projectDir,
  readAppState,
  readProject,
  readWords,
  recoverInterrupted,
  titleFromFile,
  updateAppState,
  writeJson,
  writeProject
} from './store'
import { addToLibrary, isVideo, listLibrary } from './library'
import { createJobManager } from './jobs'
import { createLiveVideos } from './live-video'
import { rememberQuestion, styleConsent } from './style-consent'
import { createAI, readFirstCut, type FirstCut, type AgentResult, type EngineHost, type ReelEditorAI } from '@reeleditor/ai'
import { createClaudeKey } from './claude-key'
import { createConnections, selectedModel } from './ai-connections'
import { runAccount } from './account'
import { isLocalAbsolutePath } from './inside-folder'
import { localStat, ensureLocalDirectory } from './local-files'
import { canLoad, canOpen } from './network'
import { createManagedCodex } from './managed-codex'
import { createWindowsRuntime } from './windows-runtime'
import { createMusicSearch } from './youtube'
import mediaTools from '../../../packaging/media-tools.json'
import { createStockLibrary, createAutoStock } from './stock'
import { loadDemo, newProjectFolder, seedScores } from './demo'
import { copyExport } from './export'
import { CODEX_GUIDE } from '../shared/config'
import { closeAnimationRenderer, renderAnimation, TEST_TEMPLATE } from './animation'
import { createModelManager, installedSpeechModels, modelName } from './models'
import { loadSettings, saveSettings } from './settings'
import { createPidRegistry } from './orphans'
import { createVendorConnect, type VendorConnect } from './vendor-connect'
import type { ComponentInfo, AppInfo, DropResult, ExportResult, JobEvent, ProjectJson } from '../shared/api'
import { versionMessage } from '../shared/describe'
import { mergeSourcesPatch } from '../shared/mirror'
import { displayPath } from '../shared/display-path'
import { registerPhoneIpc, stopPhoneShare } from './phone-ipc'
import { checkNoteAttachments, forChat, pickClipboardType, registerAttachmentIpc } from './attachments'
import { createUpdateService } from './update-check'
import { createJobFeedback, createMainWindow, feedbackLog, installMenu, startDragOut, titleBarOverlay, windowStateFile, type AppCommand } from './window'

const TEST = !app.isPackaged && process.env.REELEDITOR_TEST === '1'
const DEV_PROVIDERS = !app.isPackaged && process.env.REELEDITOR_DEV === '1'
if (isLocalAbsolutePath(process.env.REELEDITOR_USER_DATA)) app.setPath('userData', process.env.REELEDITOR_USER_DATA)
// Local Chromium UI. No crash reporter, analytics, dictionary downloads or browser sync.
for (const flag of ['disable-background-networking', 'disable-component-update', 'disable-sync', 'disable-breakpad', 'no-pings'])
  app.commandLine.appendSwitch(flag)
// Embedded Chromium only needs local resources. Explicit third-party requests run in Node.
app.commandLine.appendSwitch('no-proxy-server')
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE [::1]')
if (TEST && process.platform === 'darwin') app.commandLine.appendSwitch('use-mock-keychain')

// Apply before either the main session or a temporary animation session is created.
// On Linux spellcheck:false on a BrowserWindow alone can still start a dictionary download.
app.on('session-created', s => {
  if (process.platform !== 'darwin') s.setSpellCheckerLanguages([])
  s.setSpellCheckerEnabled(false)
})
registerMediaScheme()

initPaths({
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  documentsDir: app.getPath('documents'),
  userDataDir: app.getPath('userData'),
  appDir: app.getAppPath()
})

// ---- logging ------------------------------------------------------------------------------------
// Diagnostic events can contain user-provided text or file names. Do not persist or upload them.
function log(line: string): void {
  if (!app.isPackaged && process.env.REELEDITOR_DEBUG === '1') console.log(line)
}

app.on('render-process-gone', (_event, contents, details) => {
  log(`[render-process-gone] type=Renderer webContentsId=${contents.id} reason=${details.reason} exitCode=${details.exitCode}`)
})
app.on('child-process-gone', (_event, details) => {
  log(`[child-process-gone] type=${details.type} reason=${details.reason} exitCode=${details.exitCode}`)
})
app.on('browser-window-created', (_event, window) => {
  window.on('unresponsive', () => log(`[unresponsive] type=Renderer windowId=${window.id}`))
  window.on('responsive', () => log(`[responsive] type=Renderer windowId=${window.id}`))
})

function showOpenDialog(options: Electron.OpenDialogOptions): Promise<Electron.OpenDialogReturnValue> {
  return logDuration(`[dialog] ${options.title ?? 'Open folder'}`, log, async () => {
    const result = await dialog.showOpenDialog(win!, options)
    log(`[dialog] returned canceled=${result.canceled} selectedCount=${result.filePaths.length}`)
    return result
  })
}

// ---- engine, AI, jobs ----------------------------------------------------------------------------
let pidRegistry: ReturnType<typeof createPidRegistry> | null = null
const runEngine: RunEngine = createEngineRunner({
  python: pythonExe,
  env: engineEnv,
  cwd: engineDir,
  log,
  onSpawn: (pid) => pidRegistry?.add(pid),
  onExit: (pid) => pidRegistry?.remove(pid)
})

const host: EngineHost = {
  findStock: createAutoStock(fetch),
  runEngine,
  renderAnimation: (template, params, outPath) => renderAnimation(template, params, outPath),
  reelEditorRoot
}

let ai: ReelEditorAI
let vendors: VendorConnect
let connections: ReturnType<typeof createConnections>
let win: BrowserWindow | null = null
const aiDir = join(settingsDir(), 'ai')

function broadcast(channel: string, payload: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}

const managed = createManagedCodex({
  root: settingsDir(), request:fetch,
  progress: p => broadcast('ai:installProgress', p)
})
const windowsRuntime = createWindowsRuntime({
  root: settingsDir(),
  python: pythonExe,
  request: fetch,
  async confirm(detail) {
    if (!win || win.isDestroyed()) return false
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: ['Cancel', 'Open Microsoft installer'],
      defaultId: 0,
      cancelId: 0,
      message: 'Install the Microsoft runtime for local editing?',
      detail
    })
    return response === 1
  }
})
const music = createMusicSearch({
  python:pythonExe, deno:denoExe, ffmpeg:ffmpegPath, engineDir,
  progress:p => broadcast('music:progress',p), openExternal:url => shell.openExternal(url)
})
const stock = createStockLibrary({ request:fetch, openExternal: url => shell.openExternal(url) })

// The window, menu, Dock/taskbar and notifications (window.ts) hear about every job too.
const sendCommand = (c: AppCommand): void => broadcast('app:command', c)
const feedback = createJobFeedback({
  window: () => win,
  send: sendCommand,
  test: TEST
})
if (TEST) (globalThis as { __reelFeedback?: unknown }).__reelFeedback = feedbackLog
// Honest progress (main/progress.ts): phase times measured on this computer, per minute of video.
const speedHistoryFile = (): string => join(settingsDir(), 'speed-history.json')
const jobs = createJobManager(
  (e: JobEvent) => {
    broadcast('job:event', e)
    feedback.onJobEvent(e)
  },
  log,
  {
    loadHistory: async () => JSON.parse(await fs.readFile(speedHistoryFile(), 'utf8')),
    saveHistory: (h) => writeJson(speedHistoryFile(), h),
    mediaSeconds: async (slug) =>
      ((await readProject(slug)).sources ?? []).reduce((a: number, s: { duration?: number }) => a + (Number(s?.duration) || 0), 0)
  },
  // render events carry a playable URL (a stable copy for drafts: main/live-video.ts)
  ((live) => (slug: string, e) => live(projectDir(slug), e))(createLiveVideos())
)
async function ensureRuntime(signal: AbortSignal) {
  signal.throwIfAborted()
  signal.addEventListener('abort', windowsRuntime.cancel, { once:true })
  try {
    await windowsRuntime.ensure()
  } finally {
    signal.removeEventListener('abort', windowsRuntime.cancel)
  }
  signal.throwIfAborted()
}
const models = createModelManager(runEngine, (s) => broadcast('model:progress', s), () => jobs.runningCount() > 0, ensureRuntime)
const updates = createUpdateService({
  path: join(settingsDir(), 'updates.json'), version: app.getVersion(), request: fetch,
  now: Date.now, openExternal: url => shell.openExternal(url),
  send: n => broadcast('update:change', n)
})

function components(): ComponentInfo[] {
  const packaged = app.isPackaged
  const ffmpeg = { version:packaged ? '7.1.6' : 'System', source:'https://ffmpeg.org/releases/' }
  const infos = [
    { name:'Electron', version:process.versions.electron, source:'https://github.com/electron/electron/releases', destination:process.execPath },
    { name:'Python', version:packaged ? '3.11.18' : 'Development', source:packaged ? 'https://github.com/astral-sh/python-build-standalone/releases' : 'https://python.org/', destination:pythonExe() },
    { name:'FFmpeg', ...ffmpeg, destination:ffmpegPath() },
    { name:'FFprobe', ...ffmpeg, destination:ffprobePath() }
  ]
  for (const [name, destination] of [
    ['yt-dlp',pythonModuleDir('yt_dlp')], ['yt-dlp-ejs',pythonModuleDir('yt_dlp_ejs')], ['deno',denoExe()]
  ] as const) {
    const {version,source} = mediaTools[name]
    if (existsSync(destination)) infos.push({name: name === 'deno' ? 'Deno' : name,version,source,destination})
  }
  for (const speech of installedSpeechModels())
    infos.push({name:'Faster Whisper',version:speech.name,source:speech.source,destination:speech.destination})
  const cli = managed.info()
  if (cli?.installed) infos.push({name:'OpenAI Codex CLI',version:cli.version,source:cli.source,destination:cli.destination})
  return infos
}

// ---- helpers ------------------------------------------------------------------------------------
type Handler = (e: IpcMainInvokeEvent, ...args: any[]) => unknown

/** Every IPC call returns {ok, value} or {ok:false, error:{code,userMessage}} so errors stay friendly. */
function handle(channel: string, fn: Handler): void {
  ipcMain.handle(channel, async (e, ...args) => {
    try {
      if (!win || win.isDestroyed() || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame)
        throw {code:'NOT_ALLOWED',userMessage:'Only the editor can perform this action.'}
      return { ok: true, value: await fn(e, ...args) }
    } catch (err) {
      const u = toUserError(err)
      log(`[ipc ${channel}] ${u.code}: ${u.message ?? u.userMessage}`)
      const link = (err as { link?: unknown })?.link
      return { ok: false, error: { code: u.code, userMessage: u.userMessage, ...(typeof link === 'string' ? { link } : {}) } }
    }
  })
}

async function appInfo(): Promise<AppInfo> {
  const s = await loadSettings()
  // The real long path, never an 8.3 short name like USERNA~1 (design critique 1.9).
  let root = reelEditorRoot()
  try {
    if (localStat(root)?.isDirectory()) root = realpathSync.native(root)
  } catch {
    /* not created yet: show it as configured */
  }
  return {
    version: app.getVersion(),
    platform: process.platform,
    root,
    rootDisplay: displayPath(
      root,
      { documents: app.getPath('documents'), desktop: app.getPath('desktop'), home: app.getPath('home') },
      process.platform
    ),
    firstRunDone: s.firstRunDone,
    engine: { mode: engineMode(), dir: engineDir(), python: pythonExe() },
    ai: 'package',
    test: TEST,
    dev: DEV_PROVIDERS
  }
}

function startFirstEdit(slug: string, initArgs: { title: string; files: string[]; firstCut: FirstCut } | null, grant = ai.captureSession()): string {
  const dir = projectDir(slug)
  return jobs.start(slug, 'first-edit', async (emit, signal) => {
    await ensureRuntime(signal)
    if (initArgs && !existsSync(join(dir, 'project.json'))) {
      emit({ type: 'status', message: 'Copying your video', pct: 0 })
      await runEngine(
        'init',
        ['--project', dir, '--title', initArgs.title, '--slug', slug, ...initArgs.files],
        (p) => emit({ type: 'status', message: 'Copying your video', pct: Math.round(p.pct * 0.01) }),
        signal
      )
      const project = await readProject(slug)
      await writeProject(slug, { ...project, firstCut: initArgs.firstCut })
    }
    // A render event with firstLook = the quick no-AI draft is ready while the AI keeps editing; the
    // Working screen plays it (shared/live.ts) and says what it is. Once listening is done (the first
    // status of a later phase), the words heard go to the Working screen ("I heard: ...").
    let heard = false
    const r = await ai.firstEdit(
      dir,
      (e) => {
        emit(e)
        if (!heard && e.type === 'status' && e.phase && e.phase !== 'listen') {
          heard = true
          void readProject(slug)
            .then((p) => readWords(dir, p))
            .then((w) => w.length && emit({ type: 'heard', words: w.map((x) => x.w) }))
            .catch(() => undefined)
        }
      },
      signal, grant
    )
    // Honest "What I did": only an AI that ran to the end picked the takes and wrote the caption.
    // A notice means it stopped and (usually) the simple edit stepped in, so claim nothing.
    const aiEdited = r.aiEdited === true
    await updateAppState(slug, (s) => {
      s.aiEdited = aiEdited
    })
    if (r.notice?.userMessage) await addChat(slug, 'editor', r.notice.userMessage)
    return replyAskingAboutStyle(slug, r, r.summary)
  })
}

/** The editor's reply into the chat, then one "Remember this for next time?" per My style rule the AI
 * proposed or saved (a saved one is taken out again until the user says Yes): main/style-consent.ts. */
async function replyAskingAboutStyle(slug: string, r: AgentResult, summary: string): Promise<{ summary: string; version: number; quiet: true }> {
  const c = styleConsent(summary, r.styleRulesAdded, r.styleSuggestions)
  if (c.undo.length) {
    const rules = await ai.styleRules().catch(() => [])
    for (const rule of rules) if (c.undo.includes(rule.text)) await ai.removeStyleRule(rule.id).catch(() => undefined)
  }
  await addChat(slug, 'editor', c.summary, r.version)
  for (const rule of c.suggestions) await addChat(slug, 'editor', rememberQuestion(rule), undefined, ['remember-yes', 'remember-no'], rule)
  return { summary: c.summary, version: r.version, quiet: true }
}

const EDITABLE: (keyof ProjectJson)[] = ['title', 'cut', 'captions', 'music', 'broll', 'zooms', 'cover', 'post']

async function exportVersion(slug: string, n: number): Promise<ExportResult> {
  const dir = projectDir(slug)
  let versions = await listVersions(dir, false)
  let v = versions.find((x) => x.n === n)
  if (!v) throw { code: 'NO_VERSION', userMessage: 'This video is not ready yet. Wait for it to finish, then try again.' }
  if (jobs.forSlug(slug)) throw { code: 'BUSY', userMessage: 'I am still working on this video. Wait until it is done, then export.' }
  if (v.draft) {
    // A preview is not the full-quality file: make it first, as a normal job (progress, Stop, and
    // nothing else can run on this video meanwhile) (review 25).
    jobs.start(slug, 'rerender', async (emit, signal) => {
      emit({ type: 'status', message: 'Making the full-quality video', pct: 1, phase: 'final' })
      const r: any = await runEngine(
        'render',
        ['--project', dir],
        (pr) => emit({ type: 'status', message: pr.message || 'Making the full-quality video', pct: pr.pct, phase: 'final' }),
        signal
      )
      const version = Number(r?.version ?? 0)
      emit({ type: 'render', version, draft: false })
      return { summary: '', version, quiet: true }
    })
    await jobs.forSlug(slug)?.done
    versions = await listVersions(dir, false)
    v = versions[versions.length - 1]
    if (!v || v.draft) throw { code: 'EXPORT_FAILED', userMessage: 'I could not make the full-quality video. Try Export again.' }
  }
  const result = await copyExport(v, await readProject(slug))
  if (!TEST) shell.showItemInFolder(result.video)
  return result
}

// ---- IPC ----------------------------------------------------------------------------------------
function registerIpc(): void {
  let chosenFolder: string | null = null
  handle('app:components', components)
  handle('app:info', () => appInfo())
  handle('app:finishFirstRun', async () => {
    await saveSettings({ firstRunDone: true })
  })
  handle('app:openFolder', async (_e, p: string) => {
    if (TEST) return
    const st = localStat(p, reelEditorRoot())
    if (!st) return
    if (st?.isDirectory()) await shell.openPath(p)
    else shell.showItemInFolder(p)
  })
  handle('app:copyText', (_e, t: string) => clipboard.writeText(String(t)))
  handle('app:dimTitleBar', (_e, on: boolean) => {
    if (process.platform !== 'darwin' && win && !win.isDestroyed()) win.setTitleBarOverlay(titleBarOverlay(on === true))
  })
  ipcMain.on('app:startDrag', (e, file: string) => {
    try {
      if (e.sender !== win?.webContents || e.senderFrame !== win.webContents.mainFrame) return
      startDragOut(e.sender, file, [reelEditorRoot()])
    } catch (err) {
      log(`[drag] ${String(err)}`)
    }
  })
  handle('app:chooseFolder', async () => {
    const r = await showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    chosenFolder = r.canceled ? null : r.filePaths[0]
    return chosenFolder
  })
  handle('app:setRoot', async (_e, p: string) => {
    if (jobs.runningCount()) throw { code: 'BUSY', userMessage: 'Wait until your video is finished, then change where videos are kept.' }
    if (chosenFolder !== p || !isLocalAbsolutePath(p)) throw {code:'ROOT',userMessage:'Choose a folder on this computer.'}
    chosenFolder = null
    const root = basename(p) === 'Reel Editor' ? p : join(p, 'Reel Editor')
    await ensureLocalDirectory(root)
    const previous = (await loadSettings()).root
    await stopPhoneShare()
    music.cancel()
    setRootOverride(root)
    try {
      await ensureRoot()
      await seedScores()
      await saveSettings({ root })
    } catch (err) {
      setRootOverride(previous)
      throw err
    }
    return appInfo()
  })

  registerPhoneIpc({ handle, roots: () => [binDir('exports')], send: broadcast, log, test: TEST })
  // pictures, GIFs and clips on a note (main/attachments.ts)
  registerAttachmentIpc({
    handle,
    runEngine,
    log,
    projectDir,
    readProject,
    busy: (slug) => !!jobs.forSlug(slug),
    clipboardImage: async () => {
      // Electron's async clipboard: the first item that carries a picture, as bytes
      for (const item of await clipboard.read()) {
        const type = pickClipboardType(item.types)
        if (!type) continue
        const blob = await item.getType(type)
        if (blob instanceof Blob) return { mime: type, bytes: new Uint8Array(await blob.arrayBuffer()) }
      }
      return null
    },
    choose: async (filters) => {
      const r = await showOpenDialog({ title: 'Attach a picture or a clip', properties: ['openFile', 'multiSelections'], filters })
      return r.canceled ? null : r.filePaths
    }
  })

  handle('model:status', () => models.status())
  handle('model:select', (_e, name: unknown) => {
    if (jobs.runningCount()) throw { code: 'BUSY', userMessage: 'Wait for your edits to finish before changing the speech model.' }
    return models.select(name)
  })
  handle('model:download', (_e, repair: unknown) => models.download(repair === true))
  handle('model:cancel', () => models.cancel())

  handle('ai:providers', () => ai.providers())
  handle('ai:active', () => ai.active())
  handle('ai:installInfo', () => managed.info())
  handle('ai:install', async () => {
    const file = managed.info()
    if (!file || file.installed) return file
    const { response } = await dialog.showMessageBox(win!, {
      type: 'question', buttons: ['Cancel', 'Download Codex'], defaultId: 0, cancelId: 0,
      message: 'Install OpenAI Codex CLI ' + file.version + ' for Reel Editor?',
      detail: [
        'Reel Editor will download ' + Math.ceil(file.bytes / 1e6) + ' MB and verify the download and the program with SHA-256.',
        'Source\n' + file.source, 'Installed program\n' + file.destination, 'Private sign-in folder\n' + file.home,
        'No administrator rights or PATH changes. Connecting your account is a separate step.'
      ].join('\n\n')
    })
    if (response !== 1) return null
    try { return await managed.install() }
    catch (err) {
      if ((err as {code?:string})?.code === 'CANCELLED') return null
      throw err
    }
  })
  handle('ai:cancelInstall', () => managed.cancel())
  handle('ai:vendorInstallPage', () => shell.openExternal(CODEX_GUIDE))
  handle('ai:vendorStatus', () => vendors.status())
  handle('ai:claudeInfo', () => connections.info())
  handle('ai:connectClaude', (_e, key: unknown) => connections.connect(key))
  handle('ai:forgetClaude', () => connections.forget())
  handle('ai:modelOptions', () => connections.options())
  handle('ai:chooseModel', (_e, provider: unknown, id: unknown) => connections.choose(provider, id))
  handle('ai:vendorConnect', () => {
    if (connections.busy()) throw {code:'BUSY',userMessage:'Finish choosing your AI connection first.'}
    return vendors.connect()
  })
  handle('ai:vendorCancel', () => vendors.cancel())
  handle('ai:vendorSignInAgain', () => vendors.signInAgain())
  handle('ai:setActive', async (_e, id: unknown) => {
    if (id !== 'none') throw {code:'NOT_ALLOWED', userMessage:'Use the connection buttons to enable AI.'}
    connections.cancel()
    vendors.cancel()
    await ai.setActive('none')
    broadcast('ai:change', await ai.active())
  })
  handle('ai:signOut', async () => {
    vendors.cancel()
    if ((await ai.active()).id === 'codex-cli') {
      await ai.setActive('none')
      broadcast('ai:change', await ai.active())
    }
    const bin = managed.bin()
    if (!bin || (await runAccount(bin, 'logout', aiDir, AbortSignal.timeout(30_000))).code !== 0) {
      throw {code:'SIGN_OUT',userMessage:'Could not confirm sign-out from this copy of Codex.'}
    }
  })
  handle('music:search', (_e, query) => music.search(query))
  handle('music:openSource', (_e, id) => music.openSource(id))
  handle('music:importTrack', (_e, id) => music.importTrack(id))
  handle('music:cancel', () => music.cancel())
  handle('music:analyze', (_e, file) => {
    if (typeof file !== 'string' || !localStat(file, binDir('music'))?.isFile() || !/\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(file))
      throw {code:'MUSIC_MISSING',userMessage:'Please choose an audio track from your Library.'}
    return runEngine('song-info', ['--file', file])
  })
  handle('stock:search', (_e, query, source) => stock.search(query, source))
  handle('stock:googleImages', (_e, query) => stock.googleImages(query))
  handle('stock:importImage', (_e, id) => stock.importImage(id))
  handle('stock:openSource', (_e, id) => stock.openSource(id))
  handle('projects:demo', () => loadDemo())
  handle('projects:list', () => listProjects())
  handle('projects:get', async (_e, slug: string) => {
    const d = await detail(slug)
    const running = jobs.forSlug(slug)
    d.job = running
      ? { id: running.id, kind: running.kind, message: running.message, pct: running.pct, overall: running.overall, secondsLeft: running.secondsLeft, overdue: running.overdue, thinking: running.thinking }
      : null
    if (!running && d.status === 'working') d.status = 'interrupted'
    return d
  })
  handle('projects:create', async (_e, files: string[], direction?: unknown) => {
    const grant = ai.captureSession()
    const firstCut = readFirstCut(direction ?? { style:'story', score:true })
    if (!firstCut) throw { code:'BAD_FIRST_CUT', userMessage:'Choose Natural, Story or Punchy to start your edit.' }
    if (!Array.isArray(files) || files.some(file => !isLocalAbsolutePath(file)))
      throw { code:'BAD_FILE', userMessage:'Select video files on this computer to start.' }
    // Stamp only new, disclosed imports. Interrupted 0.3.0 projects retain the Commons-only scope.
    if (firstCut.visuals) firstCut.imageSources = 'all'
    const videos = files.filter(isVideo)
    const others = files.filter((f) => !isVideo(f))
    const skipped: DropResult[] = others.length ? await addToLibrary(others, runEngine, log) : []
    if (!videos.length) {
      const sorted = skipped.filter((s) => s.bin)
      throw {
        code: 'NO_VIDEO',
        userMessage: sorted.length
          ? 'That was not a video, so I put it in your Library. Drop a video file (like .mp4 or .mov) to make a reel.'
          : 'Drop a video file (like .mp4 or .mov) to make a reel.'
      }
    }
    for (const v of videos) {
      if (!localStat(v)?.isFile()) {
        throw { code: 'NOT_FOUND', userMessage: `I could not open "${basename(v)}". Check that the file is still there and try again.` }
      }
    }
    await ensureRoot()
    const title = titleFromFile(videos[0])
    const slug = await newProjectFolder(title)
    await updateAppState(slug, (s) => {
      s.status = 'working'
      s.title = title
    })
    const jobId = startFirstEdit(slug, { title, files: videos, firstCut }, grant)
    return { slug, jobId, skipped }
  })
  handle('projects:resume', async (_e, slug: string) => {
    const dir = projectDir(slug)
    if (!existsSync(join(dir, 'project.json'))) {
      throw { code: 'CANNOT_RESUME', userMessage: 'This video never finished copying. Delete it and drop the video in again.' }
    }
    return { jobId: startFirstEdit(slug, null) }
  })
  handle('projects:note', async (_e, slug: string, text: string, attachments?: unknown) => {
    const grant = ai.captureSession()
    const note = String(text ?? '').trim()
    const dir = projectDir(slug)
    // never trust the page: every attached ref is re-read from THIS project's own sidecars
    const files = await checkNoteAttachments(dir, attachments)
    if (!note && !files.length) throw { code: 'EMPTY', userMessage: 'Type what you would like changed first.' }
    if (jobs.forSlug(slug)) throw { code: 'BUSY', userMessage: 'I am still working on this video. Give me a moment, or press Stop.' }
    await addChat(slug, 'you', note, undefined, undefined, undefined, files.map(forChat))
    const jobId = jobs.start(
      slug,
      'note',
      async (emit, signal) => {
        const opts = files.length ? { attachments: files.map((f) => f.asset) } : undefined
        const r: AgentResult = await ai.applyNote(dir, note, (e) => emit(e), signal, opts, grant)
        return replyAskingAboutStyle(slug, r, r.summary)
      },
      { note: note || files.map((f) => f.name).join(', ') }
    )
    return { jobId }
  })
  handle('projects:update', async (_e, slug: string, patch: Partial<ProjectJson>) => {
    if (jobs.forSlug(slug)) throw { code: 'BUSY', userMessage: 'I am still working on this video. Give me a moment, or press Stop.' }
    const p = await readProject(slug)
    for (const k of Object.keys(patch ?? {}) as (keyof ProjectJson)[]) {
      // the "Flip picture" toggle: only each take's mirror flag, never its path or size
      if (k === 'sources') {
        p.sources = mergeSourcesPatch(p.sources, patch.sources)
        continue
      }
      if (!EDITABLE.includes(k)) continue
      ;(p as any)[k] = (patch as any)[k]
    }
    await writeProject(slug, p)
    const d = await detail(slug)
    return d
  })
  // `change` = what the user changed, in plain words ("bigger yellow subtitles"), for the chat and the version button.
  // A manual change is render-only (no AI), called what it is ("Updating your subtitles", never the engine's
  // own step names like "Adding pictures"), and fast to SEE: a half-size preview first (the Reel screen plays
  // it), then the full-quality version (grandma 2: a colour change took 3 minutes and said "Adding pictures").
  handle('projects:rerender', async (_e, slug: string, change?: string, label?: string) => {
    const dir = projectDir(slug)
    const words = typeof label === 'string' && label.trim() ? label.trim().slice(0, 60) : 'Updating your video'
    const jobId = jobs.start(slug, 'rerender', async (emit, signal) => {
      emit({ type: 'status', message: words, pct: 1, phase: 'final' })
      const look: any = await runEngine(
        'render',
        ['--project', dir, '--draft', '--no-cover'],
        (p) => emit({ type: 'status', message: words, pct: Math.round(p.pct * 0.3), phase: 'final' }),
        signal
      )
      emit({ type: 'render', version: Number(look?.version ?? 0), draft: true, ...(look?.file ? { file: String(look.file) } : {}) })
      const r: any = await runEngine(
        'render',
        ['--project', dir],
        (p) => emit({ type: 'status', message: words, pct: 30 + Math.round(p.pct * 0.7), phase: 'final' }),
        signal
      )
      const version = Number(r?.version ?? (await readProject(slug)).version)
      emit({ type: 'render', version, draft: false, ...(r?.file ? { file: String(r.file) } : {}) })
      return { summary: versionMessage(version, typeof change === 'string' ? change.slice(0, 200) : ''), version }
    })
    return { jobId }
  })
  handle('projects:export', (_e, slug: string, n: number) => exportVersion(slug, n))
  handle('projects:remove', async (_e, slug: string) => {
    const running = jobs.forSlug(slug)
    if (running) {
      jobs.cancel(running.id)
      await running.done
    }
    if (TEST) await fs.rm(projectDir(slug), { recursive: true, force: true })
    else await shell.trashItem(projectDir(slug))
  })

  handle('jobs:cancel', (_e, id: string) => jobs.cancel(id))

  handle('library:list', async () => {
    await ensureRoot()
    return listLibrary()
  })
  handle('library:add', async (_e, paths: string[]) => {
    await ensureRoot()
    return addToLibrary(paths, runEngine, log)
  })
  handle('library:choose', async (_e, kind: 'music' | 'images') => {
    const filters =
      kind === 'music'
        ? [{ name: 'Songs', extensions: ['mp3', 'm4a', 'wav', 'aac', 'flac', 'ogg'] }]
        : [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic'] }]
    const r = await showOpenDialog({
      title: kind === 'music' ? 'Pick a song' : 'Pick pictures',
      properties: ['openFile', 'multiSelections'],
      filters
    })
    if (r.canceled || !r.filePaths.length) return []
    await ensureRoot()
    return addToLibrary(r.filePaths, runEngine, log)
  })

  handle('style:add', (_e, text: string) => ai.addStyleRule(String(text).trim()))
  handle('style:rules', () => ai.styleRules())
  handle('style:remove', (_e, id: string) => ai.removeStyleRule(id))
  // "Remember this for next time?" Yes saves the rule; either answer replaces the buttons with a plain reply.
  handle('style:answer', async (_e, slug: string, messageId: string, yes: boolean) => {
    const st = await readAppState(slug)
    const m = st.chat.find((x) => x.id === messageId)
    if (!m?.suggestion || !m.actions?.includes('remember-yes')) return
    if (yes) {
      if (!ai.addStyleRule) throw { code: 'NOT_READY', userMessage: 'I could not save that to My style. Try again later.' }
      await ai.addStyleRule(m.suggestion)
    }
    await updateAppState(slug, (s) => {
      const x = s.chat.find((y) => y.id === messageId)
      if (x) delete x.actions
    })
    await addChat(slug, 'editor', yes ? "Saved. I'll do that in your next videos too. You can remove it in My style." : 'OK, only for this video.')
  })

  handle('script:write', (_e, idea: string) => {
    if (!String(idea ?? '').trim()) throw { code: 'EMPTY', userMessage: 'Tell me your idea in a sentence or two first.' }
    return ai.writeScript(String(idea), () => {})
  })

  handle('update:check', () => updates.check())
  handle('update:status', () => updates.status())
  handle('update:setEnabled', (_e, on: unknown) => updates.setEnabled(on === true))
  handle('update:open', (_e, url: unknown) => updates.open(String(url)))
  handle('update:dismiss', (_e, version: unknown) => updates.dismiss(String(version)))

  handle('dev:renderTestAnimation', (_e, outPath: string, fullSize?: boolean, template?: string, params?: Record<string, unknown>) => {
    if (!TEST) throw { code: 'NOT_ALLOWED', userMessage: 'Not available.' }
    if (template) return host.renderAnimation(template, params ?? {}, outPath)
    return host.renderAnimation(TEST_TEMPLATE, { text: 'Hi', duration: fullSize ? 2 : 1 }, outPath)
  })
}

function createVendors(): VendorConnect {
  return createVendorConnect({
    status: ai.codexStatus,
    async consent() {
      const { response } = await dialog.showMessageBox(win!, {
        type:'question', buttons:['Cancel','Connect ChatGPT'], defaultId:0, cancelId:0,
        message:'Allow Reel Editor to send editing requests to OpenAI?',
        detail:[
          'While connected, Codex can send transcripts, notes, scripts, draft posts, style rules, titles, project settings and media names and metadata. The video, audio and image files stay local.',
          'With automatic visuals on, importing a video can send short topic searches to Wikimedia Commons, Flickr, NASA and iNaturalist. You can turn this off before importing.',
          'Your ChatGPT account must include Codex. OpenAI’s service terms and usage limits apply. You can disconnect in Settings.',
          'This sign-in is separate from your other Codex apps and is stored in ' + join(aiDir,'codex')
        ].join('\n\n')
      })
      return response === 1
    },
    async login(bin, signal) {
      if (bin !== managed.bin()) return { code:null }
      return runAccount(bin,'login',aiDir,signal)
    },
    async select() {
      await ai.setActive('codex-cli')
      broadcast('ai:change', await ai.active())
    },
    emit: i => broadcast('ai:vendor', i)
  })
}

// ---- window -------------------------------------------------------------------------------------
function createWindow(): void {
  win = createMainWindow({ preload: join(__dirname, '../preload/index.js'), stateFile: windowStateFile(settingsDir()), test: TEST })
  installMenu(sendCommand, DEV_PROVIDERS || !app.isPackaged)
  win.once('ready-to-show', () => win?.show())
  // Stop flashing the taskbar once the person is back.
  win.on('focus', () => win?.flashFrame(false))
  // The animation renderer keeps a hidden offscreen window; it must not keep the app alive.
  win.on('closed', () => {
    connections.cancel()
    vendors.cancel()
    void stopPhoneShare()
    music.cancel()
    void closeAnimationRenderer()
    win = null
  })
  // Links open in the system browser; the app window never navigates away.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (canOpen(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // The app is one page: it never navigates (review 30). Links go out through the handler above.
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL && canLoad(process.env.ELECTRON_RENDERER_URL, process.env.ELECTRON_RENDERER_URL)) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

const gotLock = TEST || app.requestSingleInstanceLock()
if (!gotLock) app.quit()
app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore()
    win.focus()
  }
})

app.whenReady().then(async () => {
  if (process.platform === 'darwin' && process.execPath.startsWith('/Volumes/')) {
    log('[start] executable is under /Volumes/ on macOS; running from a mounted volume that may be a read-only disk image')
  }
  if (process.platform === 'darwin' && process.execPath.includes('/AppTranslocation/')) {
    log('[start] executable is under /AppTranslocation/ on macOS; running from a read-only Gatekeeper translocated copy')
  }
  const renderer = session.defaultSession
  renderer.setPermissionRequestHandler((_webContents, _permission, decision) => decision(false))
  renderer.setPermissionCheckHandler(() => false)
  renderer.on('will-download', event => event.preventDefault())
  renderer.webRequest.onBeforeRequest((request, decision) => {
    decision({ cancel: !canLoad(request.url, app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL, join(__dirname, '../renderer')) })
  })
  pidRegistry = createPidRegistry(settingsDir())
  const reaped = await pidRegistry.reap().catch(() => 0)
  if (reaped) log(`[start] stopped ${reaped} engine process(es) left over from a crash`)
  const settings = await loadSettings()
  if (settings.root) setRootOverride(settings.root)
  process.env.REELENGINE_MODEL = process.env.REELENGINE_MODEL ? modelName() : settings.speechModel ?? 'small.en'
  await ensureRoot().then(seedScores).catch((e) => log(`[root] ${String(e)}`))
  const recovered = await recoverInterrupted().catch((e) => {
    log(`[recover] ${String(e)}`)
    return []
  })
  if (recovered.length) log(`[recover] cleaned up ${recovered.join(', ')}`)
  const key = createClaudeKey(settingsDir())
  ai = createAI({
    host, settingsDir: aiDir, dev: DEV_PROVIDERS, localCodex: { bin: managed.bin },
    claudeKey: key.get, model: p => selectedModel(settings, p),
    onLocalFallback: status => broadcast('ai:change', status)
  })
  vendors = createVendors()
  connections = createConnections({
    settings, key, ai, vendors, bin:managed.bin, aiDir,
    async confirm(message, detail) {
      const result = await dialog.showMessageBox(win!, {
        message, detail, type:'question', buttons:['Cancel','Use paid API'], defaultId:0, cancelId:0
      })
      return result.response === 1
    },
    async changed() { broadcast('ai:change', await ai.active()) }
  })
  handleMediaProtocol(() => [reelEditorRoot()])
  registerIpc()
  createWindow()
  updates.start() // a few seconds after the window, so launch is never slower
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

let quitting = false
app.on('before-quit', (e) => {
  managed.cancel()
  windowsRuntime.cancel()
  music.cancel()
  vendors?.cancel()
  connections?.cancel()
  updates.stop()
  models.cancel()
  void stopPhoneShare() // the "Send to my phone" link never outlives the app
  if (quitting || !jobs.runningCount()) {
    void killAllEngines()
    return
  }
  // Stop running work cleanly so the next start finds a tidy project.
  e.preventDefault()
  quitting = true
  void jobs
    .cancelAll()
    .then(() => killAllEngines())
    .finally(() => app.quit())
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

export { readAppState }
