import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react'
import type { AppCommand, AppInfo, ProviderInfo, FirstCut } from '../../shared/api'
import { reel, userMessage } from './api'
import type { Screen } from './nav'
import { Confirm, IS_MAC, MOD, Modal, Spinner, Toast } from './components/ui'
import { draggingOut } from './components/Player'
import { Icon, type IconName } from './components/icons'
import { ErrorBoundary } from './components/ErrorBoundary'
import { EXPORT_EVENT, PALETTE, SHORTCUTS, Palette, Shortcuts } from './components/Palette'
import { Home } from './screens/Home'
import { NewVideo } from './screens/NewVideo'
import { Working } from './screens/Working'
import { Reel } from './screens/Reel'
import { Library } from './screens/Library'
import { MyStyle } from './screens/MyStyle'
import { Settings } from './screens/Settings'
import { FirstRun } from './screens/FirstRun'
import { Script } from './screens/Script'
import { Connect } from './screens/Connect'
import { createFromFiles, describeSorted } from './screens/create'
import { PHOTO_SOURCES, VISUAL_TERMS } from './components/PhotoCredits'
import { editingProvider, ProviderCtx, useEditingProvider } from './components/provider'

type Notify = (text: string, kind?: 'error' | 'info') => void
const NotifyCtx = createContext<Notify>(() => {})
export const useNotify = (): Notify => useContext(NotifyCtx)

/** Fired on window when the note box took a drop itself (Reel.tsx): the window overlay goes away. */
export const NOTE_DROP_DONE = 'reel:note-drop-done'

const VISUALS_KEY = 'reel.firstCut.visuals'
type ImportError = (message: string) => void
type VideoImport = {
  startVideo: (paths: string[], onError?: ImportError) => Promise<void>
  automatic: boolean | undefined
  setAutomatic: (value: boolean) => void
}
const ImportCtx = createContext<VideoImport | null>(null)
export function useVideoImport() {
  const context = useContext(ImportCtx)
  if (!context) throw new Error('Import controls require an open workspace.')
  return context
}

/** All entry points share the preference. Local edits never display or submit this option. */
export function AutomaticVisuals({ disabled = false }: { disabled?: boolean }) {
  const { automatic, setAutomatic } = useVideoImport()
  const description = useId()
  const provider = useEditingProvider()
  if (automatic === undefined) return null
  return (
    <label className="toggle automatic-visuals" data-testid="visuals-disclosure" data-provider={provider}>
      <input type="checkbox" checked={automatic} disabled={disabled}
        data-testid="auto-visuals" aria-label="Automatically add photos and video B-roll"
        aria-describedby={description} onChange={(e) => setAutomatic(e.target.checked)} />
      <span>
        Automatically add photos and video B-roll
        <small id={description}>
          Use your Library and send short search terms from your transcript to {PHOTO_SOURCES}. {VISUAL_TERMS} Review credits in Visuals.
          {provider === 'Claude API' && <strong> Anthropic API charges apply even with automatic visuals off.</strong>}
        </small>
      </span>
    </label>
  )
}

const NAV = [
  { key: 'home', label: 'My videos', icon: 'film' },
  { key: 'library', label: 'Library', icon: 'folder' },
  { key: 'script', label: 'Script', icon: 'script' },
  { key: 'style', label: 'My style', icon: 'sliders' },
  { key: 'settings', label: 'Settings', icon: 'settings' }
] as const satisfies ReadonlyArray<{ key: Screen['name']; label: string; icon: IconName }>

function Brand() {
  return <div className="brand"><span aria-hidden className="brand-mark" />Reel Editor</div>
}

const hasFiles = (e: DragEvent): boolean => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [startupError, setStartupError] = useState('')
  const [screen, setScreen] = useState<Screen>({ name: 'home' })
  const [toast, setToast] = useState<{ text: string; kind?: 'error' | 'info'; id: number } | null>(null)
  const [provider, setProvider] = useState<ProviderInfo | null>(null)
  const [newRelease, setNewRelease] = useState(false)
  const [overlay, setOverlay] = useState<'commands' | 'shortcuts' | null>(null)
  const [leaving, setLeaving] = useState<Screen | null>(null)
  const [dragging, setDragging] = useState(false)
  const [overNote, setOverNote] = useState(false) // a drag over the note box (Reel.tsx): it attaches, no overlay
  const [libraryTick, setLibraryTick] = useState(0)
  const notify = useCallback<Notify>((text, kind) => setToast({ text, kind, id: Date.now() }), [])
  const closeToast = useCallback(() => setToast(null), [])
  const navigate = useCallback((s: Screen) => {
    setToast(null)
    setLeaving(null)
    setOverlay(null)
    setScreen(s)
    document.querySelector('.main')?.scrollTo(0, 0)
  }, [])
  const go = useCallback((s: Screen) => {
    if (document.querySelector('[data-unsaved]')) setLeaving(s)
    else navigate(s)
  }, [navigate])
  const [firstCut, setFirstCut] = useState<FirstCut>({ style:'story', score:true })
  const [automatic, setPreference] = useState(() => localStorage.getItem(VISUALS_KEY) !== '0')
  const preference = useRef(automatic)
  const setAutomatic = (enabled: boolean) => {
    preference.current = enabled
    setPreference(enabled)
    localStorage.setItem(VISUALS_KEY, enabled ? '1' : '0')
  }
  const [review, setReview] = useState<string[] | null>(null)
  const importing = useRef(false)
  const currentCut = useRef(firstCut)
  currentCut.current = firstCut
  const screenRef = useRef(screen)
  screenRef.current = screen

  // Never label a connected session as local while the saved mode is being checked.
  // A disconnect event during startup takes precedence over the in-flight snapshot.
  const startup = useRef(0)
  const providerChange = useRef(0)
  const activeProvider = useRef<ProviderInfo | null>(null)
  const updateProvider = useCallback((mode: ProviderInfo) => {
    activeProvider.current = mode
    setProvider(mode)
  }, [])
  const openWorkspace = useCallback(() => {
    const request = ++startup.current
    const revision = providerChange.current
    setStartupError('')
    void Promise.all([reel.app.info(), reel.ai.active()]).then(([workspace, mode]) => {
      if (request !== startup.current) return
      if (revision === providerChange.current) updateProvider(mode)
      setInfo(workspace)
    }).catch((e) => {
      if (request === startup.current) setStartupError(userMessage(e))
    })
  }, [updateProvider])
  useEffect(() => {
    const off = reel.ai.onChange((mode) => {
      providerChange.current++
      updateProvider(mode)
    })
    openWorkspace()
    return () => { startup.current++; off() }
  }, [openWorkspace, updateProvider])

  // This reads the saved mode locally. A connection event while the read is in flight wins.
  // Only an import that displayed the connected controls can authorize automatic searches.
  const importVideo = useCallback(async (paths: string[], disclosed: string | null, onError?: ImportError) => {
    if (importing.current) return
    importing.current = true
    const revision = providerChange.current
    const enabled = preference.current
    const { style, score } = currentCut.current
    try {
      const snapshot = await reel.ai.active()
      if (revision === providerChange.current) updateProvider(snapshot)
      const connected = editingProvider(activeProvider.current)
      if (connected && connected !== disclosed) {
        setReview(paths)
        return
      }
      const direction: FirstCut = connected
        ? { style, score, visuals: enabled && preference.current }
        : { style, score }
      await createFromFiles(paths, go, notify, onError, direction)
    } catch (error) {
      if (onError) onError(userMessage(error))
      else notify(userMessage(error), 'error')
    } finally {
      importing.current = false
    }
  }, [go, notify, updateProvider])

  // The main process keeps this cached locally. Reading it never starts a network request.
  useEffect(() => {
    const refresh = () => { void reel.update.status().then((s) => setNewRelease(!!s.notice)).catch(() => {}) }
    refresh()
    return reel.update.onChange(refresh)
  }, [])

  // Menu items (macOS) and notification clicks.
  useEffect(
    () =>
      reel.app.onCommand((c: AppCommand) => {
        if (document.querySelector('.modal')) return
        if (c.type === 'new-video') go({ name: 'new' })
        else if (c.type === 'settings') go({ name: 'settings' })
        else if (c.type === 'library') go({ name: 'library' })
        else if (c.type === 'export') window.dispatchEvent(new Event(EXPORT_EVENT))
        else if (c.type === 'open-reel') go({ name: 'reel', slug: c.slug })
      }),
    [go]
  )

  const firstRunDone = !!info?.firstRunDone
  useEffect(() => {
    if (!firstRunDone) return
    const commands = () => setOverlay('commands')
    const shortcuts = () => setOverlay('shortcuts')
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented || document.querySelector('.modal')) return
      if (e.key === '?' && !(e.target as HTMLElement)?.closest?.('textarea,input,select,[contenteditable]')) {
        e.preventDefault()
        shortcuts()
        return
      }
      if (!(IS_MAC ? e.metaKey : e.ctrlKey) || e.altKey || e.shiftKey) return
      const k = e.key.toLowerCase()
      if (k === 'k') commands()
      else if (IS_MAC) return // The system menu handles these on macOS.
      else if (k === 'n') go({ name: 'new' })
      else if (k === 'l') go({ name: 'library' })
      else if (k === ',') go({ name: 'settings' })
      else if (k === 'e') window.dispatchEvent(new Event(EXPORT_EVENT))
      else return
      e.preventDefault()
    }
    window.addEventListener(PALETTE, commands)
    window.addEventListener(SHORTCUTS, shortcuts)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener(PALETTE, commands)
      window.removeEventListener(SHORTCUTS, shortcuts)
      window.removeEventListener('keydown', key)
    }
  }, [firstRunDone, go])

  // The whole window is a drop target: a video makes a reel, anything on the Library
  // screen goes into the Library. Also: a dropped file must never navigate the window to the file.
  useEffect(() => {
    const blocked = () => !!document.querySelector('.modal, [data-unsaved], .drawer')
    let depth = 0
    const enter = (e: DragEvent) => {
      e.preventDefault()
      if (!hasFiles(e) || !firstRunDone || draggingOut() || blocked()) return
      depth++
      setDragging(true)
    }
    const over = (e: DragEvent) => {
      // the note box (Reel.tsx) sets its own drop effect: a file dropped there is attached to the note
      setOverNote(!!(e.target as Element | null)?.closest?.('[data-note-drop]'))
      if (e.defaultPrevented) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = firstRunDone && hasFiles(e) && !blocked() ? 'copy' : 'none'
    }
    const noteDropDone = () => {
      depth = 0
      setDragging(false)
      setOverNote(false)
    }
    const leave = () => {
      depth = Math.max(0, depth - 1)
      if (!depth) {
        setDragging(false)
        setOverNote(false)
      }
    }
    const drop = (e: DragEvent) => {
      e.preventDefault()
      depth = 0
      setDragging(false)
      setOverNote(false)
      if (draggingOut()) {
        ;(window as { __rsDraggingOut?: boolean }).__rsDraggingOut = false
        return
      }
      if (!firstRunDone || !e.dataTransfer || blocked()) return
      const paths = Array.from(e.dataTransfer.files).map((f) => reel.app.pathForFile(f)).filter(Boolean)
      if (!paths.length) return
      if (screenRef.current.name === 'library') {
        reel.library
          .add(paths)
          .then((r) => {
            notify(describeSorted(r) || 'Done.')
            setLibraryTick((t) => t + 1)
          })
          .catch((err) => notify(userMessage(err), 'error'))
      } else {
        // The whole window accepts drops, including screens without the import controls.
        const option = document.querySelector<HTMLElement>('.automatic-visuals')
        const control = option?.getBoundingClientRect()
        const disclosed = control && control.top >= 0 && control.bottom <= window.innerHeight
          ? option?.dataset.provider ?? null : null
        void importVideo(paths, disclosed)
      }
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    window.addEventListener(NOTE_DROP_DONE, noteDropDone)
    return () => {
      window.removeEventListener(NOTE_DROP_DONE, noteDropDone)
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [firstRunDone, importVideo, notify])

  if (!info) return (
    <div className="first-shell">
      <div className="titlebar" aria-hidden />
      <main className="startup">
        <Brand />
        {startupError ? (
          <>
            <h2>Couldn’t open the workspace</h2>
            <p className="muted" role="alert">{startupError}</p>
            <button className="btn" onClick={openWorkspace}>Try again</button>
          </>
        ) : <Spinner />}
      </main>
    </div>
  )
  const platform = `platform-${info.platform}`
  const toastEl = toast && <Toast key={toast.id} text={toast.text} kind={toast.kind} onClose={closeToast} />

  if (!info.firstRunDone) {
    return (
      <NotifyCtx.Provider value={notify}>
        <div className={`first-shell ${platform}`}>
          <div className="titlebar" aria-hidden />
          <ProviderCtx.Provider value={provider}>
          <FirstRun
            platform={info.platform}
            onDone={async () => {
              try {
                await reel.app.finishFirstRun()
                setInfo(await reel.app.info())
              } catch (e) {
                notify(userMessage(e), 'error')
              }
            }}
          />
          </ProviderCtx.Provider>
        </div>
        {toastEl}
      </NotifyCtx.Provider>
    )
  }

  const shown = screen.name === 'connect' ? (screen.back ?? { name: 'home' }) : screen
  const section = shown.name === 'new' || shown.name === 'working' || shown.name === 'reel' ? 'home' : shown.name
  const service = editingProvider(provider)
  const imports: VideoImport = {
    startVideo: (paths, onError) => importVideo(paths, service, onError),
    automatic: service ? automatic : undefined,
    setAutomatic
  }
  const compact = shown.name === 'reel'
  const back = shown.name === 'reel' ? { name: 'reel' as const, slug: shown.slug } : shown

  return (
    <NotifyCtx.Provider value={notify}>
      <ProviderCtx.Provider value={provider}>
      <ImportCtx.Provider value={imports}>
      <div className={`shell ${platform}${compact ? ' compact' : ''}`}>
        <header className="titlebar">
          <Brand />
          <button className="finder" data-testid="open-commands" onClick={() => setOverlay('commands')}>
            <Icon name="search" size={15} /> Search videos or commands <kbd>{MOD}K</kbd>
          </button>
          <button
            className={service === 'Claude API' ? 'mode metered' : 'mode'}
            data-testid="ai-status"
            onClick={() => go({ name: 'connect', back })}
            title={service === 'Claude API' ? 'Anthropic bills Claude API usage separately. Manage this connection.'
              : service ? 'ChatGPT through Codex is on. Manage this connection.' : 'Edits stay on this computer. Manage optional connections.'}
          >
            <Icon name={service ? 'sparkles' : 'lock'} size={14} />
            <span data-testid="sidebar-connect">{service ? service + ' on' : 'Local mode'}</span>
          </button>
        </header>
        <aside className="sidebar">
          <button className="btn primary quick-new" aria-label="New video" title={'New video (' + MOD + 'N)'} data-testid="new-video" onClick={() => go({ name: 'new' })}>
            <Icon name="plus" size={18} stroke={2.25} /><span>New video</span>
          </button>
          <nav aria-label="Main">
            {NAV.map((n) => (
              <button
                key={n.key}
                className={`nav-item${section === n.key ? ' active' : ''}`}
                aria-current={section === n.key ? 'page' : undefined}
                onClick={() => go({ name: n.key })}
                data-testid={`nav-${n.key}`}
              >
                <Icon name={n.icon} size={19} />
                {n.label}
                {n.key === 'settings' && newRelease && <span className="release-dot" title="An update is available" aria-label="An update is available" />}
              </button>
            ))}
          </nav>
          <button className="nav-item" onClick={() => setOverlay('shortcuts')} title="Keyboard shortcuts (?)">
            <Icon name="keyboard" size={20} /> Shortcuts
          </button>
        </aside>
        <main className="main">
          <ErrorBoundary resetKey={JSON.stringify(screen)} onReset={() => go({ name: 'home' })}>
            {screen.name === 'home' && <Home go={go} />}
            {screen.name === 'new' && <NewVideo go={go} firstCut={firstCut} setFirstCut={setFirstCut} />}
            {screen.name === 'script' && <Script go={go} workspace={info.root} />}
            {screen.name === 'working' && <Working key={screen.slug} slug={screen.slug} go={go} />}
            {screen.name === 'reel' && <Reel key={screen.slug} slug={screen.slug} go={go} fresh={screen.fresh} />}
            {screen.name === 'library' && <Library refreshKey={libraryTick} />}
            {screen.name === 'style' && <MyStyle />}
            {screen.name === 'settings' && <Settings info={info} onInfo={setInfo} go={go} />}
            {screen.name === 'connect' && <Connect back={screen.back} go={go} />}
          </ErrorBoundary>
        </main>
      </div>
      {overlay === 'commands' && <Palette screen={screen} go={go} close={() => setOverlay(null)} />}
      {overlay === 'shortcuts' && <Shortcuts close={() => setOverlay(null)} />}
      {leaving && (
        <Confirm
          title="Discard unsaved edits?" body="Leaving this screen will discard the current changes. Your saved versions will stay here."
          no="Keep editing" yes="Discard edits" danger onNo={() => setLeaving(null)} onYes={() => navigate(leaving)}
        />
      )}
      {review && (
        <Modal testid="review-import" onClose={() => setReview(null)}>
          <h2>Start a new edit?</h2>
          <p className="muted">{service ? service + ' can use your transcript and edit details.' : 'This edit will run on your computer.'}</p>
          <AutomaticVisuals />
          <div className="row">
            <span className="spacer" />
            <button className="btn ghost" data-autofocus onClick={() => setReview(null)}>Cancel</button>
            <button className="btn primary" data-testid="start-import" onClick={() => {
              setReview(null)
              void importVideo(review, service)
            }}>Start edit</button>
          </div>
        </Modal>
      )}
      </ImportCtx.Provider>
      </ProviderCtx.Provider>
      {dragging && !overNote && (
        <div className={`drop-overlay${screen.name === 'reel' ? ' light' : ''}`} data-testid="drop-overlay">
          <div>
            <Icon name="upload" size={28} />
            {screen.name === 'library'
              ? 'Drop to add to your Library'
              : screen.name === 'reel'
                ? 'Drop on your note to attach it, or here to make a new reel'
                : service && screen.name !== 'home' && screen.name !== 'new'
                  ? 'Drop to review your edit options'
                  : 'Drop to make a reel'}
          </div>
        </div>
      )}
      {toastEl}
    </NotifyCtx.Provider>
  )
}
