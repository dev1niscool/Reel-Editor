import { createContext, useContext } from 'react'
import type { ProviderInfo } from '../../../shared/api'

/** A saved sign-in or an encrypted key alone never means a provider is active. */
export const ProviderCtx = createContext<ProviderInfo | null>(null)

export function editingProvider(p: ProviderInfo | null) {
  if (!p?.connected) return null
  if (p.id === 'codex-cli') return 'ChatGPT'
  if (p.id === 'claude-api') return 'Claude API'
  return null
}

export const useEditingProvider = () => editingProvider(useContext(ProviderCtx))
