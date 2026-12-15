import { useState } from 'react'
import { ExternalLink } from './ExternalLink'

export function V3Banner() {
  const [dismissed, setDismissed] = useState(false)
  if (dismissed) return null

  return (
    <div
      role="region"
      aria-label="Lectern 3 release notice"
      className="bg-desk-raised border-desk-edge/70 text-chalk flex shrink-0 items-center justify-between gap-3 border-b px-4 py-2 text-xs"
    >
      <p className="min-w-0">
        Lectern 3 is out: multi-lecture courses, past-exam cards, and a signed macOS app.{' '}
        <ExternalLink href="https://lectern.stegra05.com/" className="text-lamp font-medium">
          Download Lectern 3
        </ExternalLink>
      </p>
      <button
        type="button"
        onClick={() => setDismissed(true)}
        aria-label="Dismiss Lectern 3 notice"
        className="text-chalk-dim hover:text-chalk -m-1 shrink-0 rounded-sm p-1 transition-colors duration-150"
      >
        ✕
      </button>
    </div>
  )
}
