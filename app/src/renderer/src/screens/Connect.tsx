import type { Go, Screen } from '../nav'
import { ConnectAI, USING_CODEX } from '../components/connect'
import { useNotify } from '../App'
import { Icon } from '../components/icons'

const BACK_LABEL: Record<Exclude<Screen, { name: 'connect' }>['name'], string> = {
  home: 'My videos', new: 'New video', script: 'Back to my script', working: 'Back to my video',
  reel: 'Back to my video', library: 'Library', style: 'My style', settings: 'Settings'
}

export function Connect({ back, go }: { back?: Exclude<Screen, { name: 'connect' }>; go: Go }) {
  const notify = useNotify()
  const leave = () => go(back ?? { name: 'home' })
  return (
    <div className="page narrow" data-testid="connect-screen">
      <button className="back" onClick={leave} data-testid="connect-back">
        <Icon name="back" size={16} /> {BACK_LABEL[back?.name ?? 'home']}
      </button>
      <div className="page-head"><div>
        <h1>Editing mode</h1>
        <p className="muted">Change modes at any time. Your saved versions stay on disk.</p>
      </div></div>
      <section className="panel">
        <ConnectAI onConnected={() => { leave(); notify(USING_CODEX) }} />
      </section>
    </div>
  )
}
