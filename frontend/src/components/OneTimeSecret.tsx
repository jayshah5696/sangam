import { useState } from 'react'

export function OneTimeSecret({
  title,
  description,
  value,
  copyLabel,
  setupCopies = [],
  compact = false,
  dismissLabel,
  onDismiss,
}: {
  title: string
  description?: string
  value: string
  copyLabel: string
  setupCopies?: readonly { label: string; copiedLabel: string; value: string }[]
  compact?: boolean
  dismissLabel?: string
  onDismiss?: () => void
}) {
  const [copyState, setCopyState] = useState<{ label: string; status: 'copied' | 'failed' } | null>(null)
  const copied = copyState?.status === 'copied' ? copyState.label : null

  const copy = async (copyValue: string, label: string) => {
    try {
      await navigator.clipboard.writeText(copyValue)
      setCopyState({ label, status: 'copied' })
    } catch {
      setCopyState({ label, status: 'failed' })
    }
  }

  const dismiss = onDismiss && (
    <button type="button" onClick={onDismiss}>
      {dismissLabel ?? 'Done'}
    </button>
  )

  return (
    <div className={`one-time-token${compact ? ' compact' : ''}`}>
      <div role="status">
        <strong>{title}</strong>
        {description && <p>{description}</p>}
      </div>
      <code>{value}</code>
      <div className="settings-actions">
        <button
          className={compact ? undefined : 'primary-button'}
          type="button"
          onClick={() => void copy(value, copyLabel)}
        >
          {copied === copyLabel ? 'Copied' : copyLabel}
        </button>
        {setupCopies.length === 0 && dismiss}
      </div>
      {setupCopies.length > 0 && (
        <div className="settings-actions" role="group" aria-label="Agent setup">
          {setupCopies.map(({ label, copiedLabel, value: instructions }) => (
            <button key={label} type="button" onClick={() => void copy(instructions, label)}>
              {copied === label ? copiedLabel : label}
            </button>
          ))}
        </div>
      )}
      {copyState?.status === 'failed' && (
        <p className="error-text" role="alert">
          {copyState.label === copyLabel
            ? 'Could not copy. Copy the value manually.'
            : 'Could not copy the setup. Try again.'}
        </p>
      )}
      {setupCopies.length > 0 && <div className="dialog-actions">{dismiss}</div>}
    </div>
  )
}
