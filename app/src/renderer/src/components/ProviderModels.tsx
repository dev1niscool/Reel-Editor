import { useCallback, useEffect, useRef, useState } from 'react'
import { reel } from '../api'
import { Spinner } from './ui'

type Options = Awaited<ReturnType<typeof reel.ai.modelOptions>>
type Provider = keyof Options
export type ModelPreferences = ReturnType<typeof useProviderModels>

/** One local metadata read for both Settings controls. Read back the actual selection after
 * main has verified access, including when the user declines the cost confirmation. */
export function useProviderModels() {
  const [options, setOptions] = useState<Options | null>(null)
  const [pending, setPending] = useState<Provider | null>(null)
  const [failed, setFailed] = useState(false)
  const [error, setError] = useState<{ provider: Provider; text: string } | null>(null)
  const revision = useRef(0)
  const refresh = useCallback(async () => {
    const current = ++revision.current
    setFailed(false)
    try {
      const result = await reel.ai.modelOptions()
      if (revision.current === current) setOptions(result)
    } catch {
      if (revision.current === current) setFailed(true)
    }
  }, [])
  useEffect(() => {
    void refresh()
    return () => { revision.current++ }
  }, [refresh])

  const choose = async (provider: Provider, id: string) => {
    const current = options?.[provider]
    if (pending || id === current?.selected || !current?.choices.some((c) => c.id === id)) return
    setPending(provider)
    setError(null)
    try {
      await reel.ai.chooseModel(provider, id)
    } catch (e) {
      const code = e && typeof e === 'object' && 'code' in e ? e.code : null
      const text = code === 'CLAUDE_VERIFY' ? 'Couldn’t verify this model. Check workspace access and your internet connection.'
        : code === 'MODEL_CHOICE' ? 'That model is unavailable. Choose another from the refreshed list.'
        : code === 'BUSY' ? 'Finish your edit before changing models.'
        : 'Couldn’t change the model. Please try again.'
      setError({ provider, text })
    } finally {
      await refresh()
      setPending(null)
    }
  }
  return { options, failed, error, pending, refresh, choose }
}

export function ModelPicker({ provider, models, disabled }: {
  provider: Provider; models: ModelPreferences; disabled: boolean
}) {
  const { options, pending, error, failed } = models
  const list = options?.[provider]
  const codex = provider === 'codex'
  const description = provider + '-model-help'
  const current = list?.choices.find((c) => c.id === list.selected)
  return (
    <div className="provider-model">
      <label>
        <span>Editing model</span>
        {pending === provider && <Spinner />}
        {list?.choices.length ? (
          <select className="filter" data-testid={provider + '-model'} value={list.selected}
            title={current?.label} aria-label={codex ? 'Codex editing model' : 'Claude API editing model'}
            aria-describedby={description} disabled={disabled || !!pending || failed}
            onChange={(e) => void models.choose(provider, e.target.value)}>
            {list.choices.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        ) : !failed && <Spinner />}
      </label>
      <p className="muted-sm" id={description}>
        {codex
          ? 'Used for future edits and scripts. Available models and usage limits depend on your ChatGPT plan.'
          : 'Used for future edits and scripts. Anthropic charges for API usage and rates vary by model.'}
      </p>
      {failed && <p className="muted-sm" role="alert">
        Couldn’t read the model list. <button className="link" onClick={models.refresh}>Retry</button>
      </p>}
      {error?.provider === provider && <p className="banner error" role="alert">{error.text}</p>}
    </div>
  )
}
