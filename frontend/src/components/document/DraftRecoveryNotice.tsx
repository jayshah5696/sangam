import { useState } from 'react'
import { textExtension } from '../../documentWorkspaceState'
import type { DraftPersistenceOperation, DraftPersistenceState } from '../../documentSessions'

export function offlineRecoveryMessage(state: DraftPersistenceState) {
  return state === 'persisted'
    ? 'You are offline. Your changes are kept in this browser and will be saved when you reconnect.'
    : 'You are offline. Your changes are not stored yet. Keep this tab open, or copy your text.'
}

export function recoveryFilename(title: string, contentType: string) {
  const stem = title
    .replace(/\.(?:html?|md|markdown|txt|csv)$/i, '')
    .replace(/[^a-z0-9._-]+/gi, '-')
    .replace(/^-+|-+$/g, '')
  const extension = textExtension(contentType).slice(1)
  return `${stem || 'sangam-draft'}.recovery.${extension}`
}

export function downloadRecoveryFile(content: string, filename: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

export function DraftRecoveryNotice({
  title,
  contentType,
  content,
  operation,
  error,
  retrying,
  onRetry,
}: {
  title: string
  contentType: string
  content: string
  operation?: DraftPersistenceOperation
  error?: string
  retrying: boolean
  onRetry: () => void
}) {
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  const staleCopy = operation === 'delete'

  const copyDraft = async () => {
    try {
      await navigator.clipboard.writeText(content)
      setCopyStatus('copied')
    } catch {
      setCopyStatus('failed')
    }
  }

  return (
    <div className="notice error-notice draft-recovery-notice" role="alert">
      <div className="draft-recovery-copy">
        <strong>
          {staleCopy
            ? 'An old copy could not be removed from this browser'
            : 'Your changes are not stored in this browser'}
        </strong>
        <span>
          {staleCopy
            ? 'Your document is saved.'
            : 'If you close this tab, changes that are not saved yet are lost.'}
        </span>
        {error && <small>{error}</small>}
        {copyStatus === 'copied' && <small role="status">Copied.</small>}
        {copyStatus === 'failed' && (
          <small role="status">Your text could not be copied. Download it instead.</small>
        )}
      </div>
      <div className="draft-recovery-actions">
        <button type="button" disabled={retrying} onClick={onRetry}>
          {retrying ? 'Retrying…' : 'Retry'}
        </button>
        <button type="button" onClick={() => void copyDraft()}>
          Copy my text
        </button>
        <button
          type="button"
          onClick={() => downloadRecoveryFile(content, recoveryFilename(title, contentType))}
        >
          Download my text
        </button>
      </div>
    </div>
  )
}
