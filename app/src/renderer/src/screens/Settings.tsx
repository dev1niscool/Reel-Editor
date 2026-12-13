import type { AppInfo } from '../../../shared/api'
import { reel, userMessage } from '../api'
import type { Go } from '../nav'
import { ConnectAI, ModelDownload, USING_CODEX } from '../components/connect'
import { FOLDER_APP } from '../components/ui'
import { Icon } from '../components/icons'
import { Software } from '../components/Software'
import { ClaudeAPI, USING_CLAUDE } from '../components/ClaudeAPI'
import { useProviderModels } from '../components/ProviderModels'
import { useNotify } from '../App'

export function Settings({ info, onInfo }: { info: AppInfo; onInfo: (i: AppInfo) => void; go?: Go }) {
  const notify = useNotify()
  const models = useProviderModels()
  const change = async () => {
    try {
      const p = await reel.app.chooseFolder()
      if (!p) return
      onInfo(await reel.app.setRoot(p))
      notify('Project folder changed. Existing projects stay in their original folder.')
    } catch (e) {
      notify(userMessage(e), 'error')
    }
  }
  return (
    <div className="page narrow">
      <div className="page-head"><h1>Settings</h1></div>
      <section className="panel stack">
        <h2>Where your videos are kept</h2>
        <p className="muted">The active folder holds your projects, media library and exports. Changing it leaves existing files in place.</p>
        <div className="row">
          <p className="folder-line" title={info.root} data-testid="root-display">
            <Icon name="folder" /> <span className="ellipsis">{info.rootDisplay}</span>
          </p>
          <button className="btn small" onClick={() => reel.app.openFolder(info.root)}>Show in {FOLDER_APP}</button>
          <button className="btn small ghost" onClick={change}>Change…</button>
        </div>
      </section>
      <section className="panel stack">
        <h2>Speech model</h2>
        <p className="muted">Choose a model for new transcriptions. Switching keeps existing transcripts and downloaded models. Downloads only start when you request them.</p>
        <ModelDownload secondary />
      </section>
      <section className="panel"><ConnectAI models={models} onConnected={() => notify(USING_CODEX)} /></section>
      <ClaudeAPI models={models} onConnected={() => notify(USING_CLAUDE)} />
      <Software version={info.version} />
      <footer className="about-line">
        <span className="brand-mark" aria-hidden /> Reel Editor {info.version} · Open source (MIT)
        {info.engine.mode === 'fake' && <span> · Test engine</span>}
      </footer>
    </div>
  )
}
