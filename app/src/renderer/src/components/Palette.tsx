import { useEffect, useRef, useState } from 'react'
import type { ProjectSummary } from '../../../shared/api'
import { reel } from '../api'
import type { Go, Screen } from '../nav'
import { Icon, type IconName } from './icons'
import { Modal, MOD } from './ui'

type Command = { label: string; icon: IconName; shortcut?: string; run: () => void; detail?: string }
export const PALETTE = 'reel:commands'
export const SHORTCUTS = 'reel:shortcuts'
export const EXPORT_EVENT = 'reel:export'

/** Filter the commands and local projects together, with the active result always in view. */
export function Palette({ go, screen, close }: { go: Go; screen: Screen; close: () => void }) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const results = useRef<HTMLDivElement>(null)
  useEffect(() => {
    void reel.projects.list().then(setProjects).catch(() => {})
  }, [])
  const commands: Command[] = [
    { label: 'New video', icon: 'plus', shortcut: MOD + 'N', run: () => go({ name: 'new' }) },
    ...(screen.name === 'reel' && !document.querySelector('[data-testid="drawer"]') ? [
      { label: 'Export this version', icon: 'upload' as const, shortcut: MOD + 'E', run: () => window.dispatchEvent(new Event(EXPORT_EVENT)) },
      ...(document.querySelector('[data-testid=edit-myself]') ? [
        { label: 'Edit the cut', icon: 'scissors' as const, run: () => document.querySelector<HTMLButtonElement>('[data-testid=edit-myself]')?.click() }
      ] : []),
      { label: 'Find in transcript', icon: 'transcript' as const, shortcut: MOD + 'F', run: () => document.querySelector<HTMLInputElement>('#find-speech')?.focus() }
    ] : []),
    { label: 'My videos', icon: 'film', run: () => go({ name: 'home' }) },
    { label: 'Media library', icon: 'folder', shortcut: MOD + 'L', run: () => go({ name: 'library' }) },
    { label: 'Write a script', icon: 'script', run: () => go({ name: 'script' }) },
    { label: 'My style', icon: 'sliders', run: () => go({ name: 'style' }) },
    { label: 'Settings', icon: 'settings', shortcut: MOD + ',', run: () => go({ name: 'settings' }) },
    { label: 'Keyboard shortcuts', icon: 'keyboard', shortcut: '?', run: () => window.dispatchEvent(new Event(SHORTCUTS)) }
  ]
  for (const p of projects) commands.push({
    label: p.title, detail: p.version ? 'Version ' + p.version : 'Project', icon: 'video',
    run: () => go({ name: p.status === 'ready' || p.version ? 'reel' : 'working', slug: p.slug })
  })
  const tokens = query.toLocaleLowerCase().trim().split(/\s+/)
  const matches = commands.filter(({ label }) => tokens.every((part) => label.toLocaleLowerCase().includes(part)))
  useEffect(() => {
    results.current?.children[index]?.scrollIntoView({ block: 'nearest' })
  }, [index, query])

  function run(cmd: Command) {
    close()
    requestAnimationFrame(cmd.run)
  }
  return (
    <Modal testid="commands" wide onClose={close}>
      <h2 className="sr-only">Find a command or video</h2>
      <div className="palette-input">
        <Icon name="search" size={21} />
        <input
          data-autofocus type="text" value={query} role="combobox" aria-label="Find a command or video"
          aria-expanded aria-controls="commands" aria-activedescendant={matches.length ? 'result-' + index : undefined}
          placeholder="Search commands and videos…" onChange={(e) => { setQuery(e.target.value); setIndex(0) }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !matches.length) return
            if (e.key === 'Enter') run(matches[index])
            else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setIndex((index + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length)
            }
          }}
        />
        <button className="icon-btn" aria-label="Close" onClick={close}><Icon name="x" /></button>
      </div>
      <div ref={results} role="listbox" id="commands" aria-label="Results" className="palette-results">
        {matches.map((cmd, i) => (
          <button key={i} id={'result-' + i} role="option" tabIndex={-1} aria-selected={index === i} onClick={() => run(cmd)}>
            <Icon name={cmd.icon} />
            <span className="ellipsis">{cmd.label}</span>
            {cmd.detail && <span className="muted-sm">{cmd.detail}</span>}
            {cmd.shortcut && <kbd>{cmd.shortcut}</kbd>}
          </button>
        ))}
      </div>
      {!matches.length && <p className="palette-empty">No matching commands or videos.</p>}
    </Modal>
  )
}

export function Shortcuts({ close }: { close: () => void }) {
  const sections = [
    { label: 'Workspace', keys: [
      ['Commands', MOD + 'K'], ['New video', MOD + 'N'], ['Library', MOD + 'L'], ['Settings', MOD + ','], ['Export', MOD + 'E'], ['Shortcuts', '?']
    ] },
    { label: 'Editor', keys: [
      ['Play / pause', 'Space'], ['Previous / next frame', '← · →'], ['Jump 5 seconds', 'J · L'], ['Mute', 'M'], ['Find in transcript', MOD + 'F'], ['Set loop start / end', 'I · O'], ['Clear loop', 'X'], ['Undo in edit panel', MOD + 'Z'], ['Redo', MOD + 'Shift+Z']
    ] }
  ]
  return (
    <Modal testid="shortcuts" wide onClose={close}>
      <div className="row"><h2>Keyboard shortcuts</h2><span className="spacer" /><button className="icon-btn" aria-label="Close" onClick={close}><Icon name="x" /></button></div>
      <div className="shortcut-groups">
        {sections.map((section) => <section key={section.label}>
          <h3 className="eyebrow">{section.label}</h3>
          {section.keys.map(([label, key]) => <div className="row" key={label}><span>{label}</span><kbd>{key}</kbd></div>)}
        </section>)}
      </div>
      <p className="muted-sm">Playback shortcuts are available outside text fields and dialogs.</p>
    </Modal>
  )
}
