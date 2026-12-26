import { useState } from 'react'
import type { Document } from '../../api'
import { RevisionMergeView } from '../RevisionMergeView'
import { downloadRecoveryFile, recoveryFilename } from './DraftRecoveryNotice'

export function ConflictRecoveryNotice({
  document,
  localContent,
  serverHead,
  loading,
  error,
  retrying,
  onRefresh,
  onRebaseAndRetry,
  onDiscard,
}: {
  document: Document
  localContent: string
  serverHead?: Document
  loading: boolean
  error: boolean
  retrying: boolean
  onRefresh: () => void
  onRebaseAndRetry: () => void
  onDiscard: () => void
}) {
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle')

  const copyDraft = async () => {
    try {
      await navigator.clipboard.writeText(localContent)
      setCopyStatus('copied')
    } catch {
      setCopyStatus('failed')
    }
  }

  return (
    <section
      className="notice conflict-notice conflict-recovery"
      role="alert"
      aria-labelledby="conflict-title"
    >
      <div className="conflict-recovery-copy">
        <strong id="conflict-title">This document was changed somewhere else</strong>
        <span>Your changes are not saved. Choose which version to keep.</span>
        {serverHead && (
          <details className="conflict-comparison">
            <summary>Compare versions</summary>
            <RevisionMergeView original={serverHead.content} modified={localContent} />
          </details>
        )}
        {error && (
          <p className="error-text" role="alert">
            The other version could not be loaded. Your text is unchanged.
          </p>
        )}
        {copyStatus === 'copied' && <small role="status">Copied.</small>}
        {copyStatus === 'failed' && (
          <small role="status">Your text could not be copied. Download it instead.</small>
        )}
        {confirmDiscard && (
          <div
            className="conflict-discard-confirmation"
            role="group"
            aria-label="Confirm use of the other version"
          >
            <strong>Discard your changes?</strong>
            <span>The other version replaces your text. You cannot undo this.</span>
            <div className="conflict-actions">
              <button type="button" className="danger-button" onClick={onDiscard}>
                Discard my changes
              </button>
              <button type="button" onClick={() => setConfirmDiscard(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
      <div className="conflict-actions">
        <button
          type="button"
          className="primary-button"
          disabled={!serverHead || loading || retrying}
          onClick={onRebaseAndRetry}
        >
          {retrying ? 'Saving…' : 'Keep my version'}
        </button>
        {!confirmDiscard && (
          <button
            type="button"
            className="danger-button"
            disabled={!serverHead || loading}
            onClick={() => setConfirmDiscard(true)}
          >
            Use the other version…
          </button>
        )}
        {error && (
          <button type="button" disabled={loading} onClick={onRefresh}>
            Retry
          </button>
        )}
        <button type="button" onClick={() => void copyDraft()}>
          Copy my text
        </button>
        <button
          type="button"
          onClick={() =>
            downloadRecoveryFile(localContent, recoveryFilename(document.title, document.content_type))
          }
        >
          Download my text
        </button>
      </div>
    </section>
  )
}
