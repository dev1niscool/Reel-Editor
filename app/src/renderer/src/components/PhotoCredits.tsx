import { useState } from 'react'
import type { VisualCredit } from '../../../shared/api'
import { reel, userMessage } from '../api'
import { Icon } from './icons'

export const PHOTO_SOURCES = 'Wikimedia Commons, Flickr, NASA and iNaturalist'
export const VISUAL_TERMS = 'Attribution, noncommercial or share-alike conditions may apply. NASA has separate media terms.'

export function creditLabel({ provider, license }: VisualCredit) {
  return license.startsWith(provider + ' ') ? license : provider + ' · ' + license
}

/** Sidecar text is credit information, never a navigation target or an image URL. */
export function PhotoCredits({ credit }: { credit: VisualCredit }) {
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const { title, author, provider, source, license, licenseUrl } = credit
  const copy = async () => {
    setError('')
    try {
      const citation = ['“' + title + '”', author, provider].filter(Boolean).join(' · ')
      await reel.app.copyText([citation, source, license, licenseUrl].filter(Boolean).join('\n'))
      setCopied(true)
    } catch (e) {
      setError(userMessage(e))
    }
  }
  return (
    <details className="visual-credit" data-testid="visual-credit" onToggle={() => { setCopied(false); setError('') }}>
      <summary>Credit · {creditLabel(credit)}</summary>
      <div className="credit-body">
        <div className="selectable">
          <strong>{title}</strong>
          {author && <p>{author}</p>}
          <p>{source}</p>
          {licenseUrl && <p>{licenseUrl}</p>}
        </div>
        <button className="btn small self-start" onClick={copy} data-testid="copy-credit">
          <Icon name={copied ? 'check' : 'copy'} size={14} />
          <span aria-live="polite">{copied ? 'Copied' : 'Copy credit'}</span>
        </button>
        {error && <p role="alert">{error}</p>}
      </div>
    </details>
  )
}
