import { useState } from 'react'

/** Copies `value`. The visible label stays short, so `label` names what is copied. */
export function CopyButton({ value, label }: { value: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setState('copied')
    } catch {
      setState('failed')
    }
  }
  return (
    <>
      <button type="button" className="copy-button" aria-label={label} onClick={() => void copy()}>
        {state === 'copied' ? 'Copied' : 'Copy'}
      </button>
      {state === 'copied' && (
        <span className="visually-hidden" role="status">
          Copied
        </span>
      )}
      {state === 'failed' && (
        <span className="error-text" role="alert">
          Could not copy. Select the text and copy it.
        </span>
      )}
    </>
  )
}
