import type { Go, Screen } from '../nav'
import { ConnectAI, USING_CODEX } from '../components/connect'
import { useNotify } from '../App'
import { ClaudeAPI, USING_CLAUDE } from '../components/ClaudeAPI'
import { useEditingProvider } from '../components/provider'
import { Icon } from '../components/icons'

const BACK_LABEL: Record<Exclude<Screen, { name: 'connect' }>['name'], string> = {
  home: 'My videos', new: 'New video', script: 'Back to my script', working: 'Back to my video',
  reel: 'Back to my video', library: 'Library', style: 'My style', settings: 'Settings'
}

export function Connect({ back, go }: { back?: Exclude<Screen, { name: 'connect' }>; go: Go }) {
  const notify = useNotify()
  const service = useEditingProvider()
  const leave = () => go(back ?? { name: 'home' })
  return (
    <div className="page narrow" data-testid="connect-screen">
      <button className="back" onClick={leave} data-testid="connect-back">
        <Icon name="back" size={16} /> {BACK_LABEL[back?.name ?? 'home']}
      </button>
      <div className="page-head"><div>
        <h1>Editing mode</h1>
        <p className="muted">Edit locally or connect one service at a time. Your versions stay on disk.</p>
      </div>
        <button className="btn small" onClick={() => {
          const panel = document.getElementById('claude-api')
          panel?.focus({ preventScroll: true })
          panel?.scrollIntoView({ block: 'start' })
        }}>{service === 'Claude API' ? 'Manage Claude API' : 'Claude API'} <Icon name="next" size={14} /></button>
      </div>
      <section className="panel">
        <ConnectAI onConnected={() => { leave(); notify(USING_CODEX) }} />
      </section>
      <ClaudeAPI onConnected={() => { leave(); notify(USING_CLAUDE) }} />
    </div>
  )
}
