import { type RevisionSummary } from '../../api'
import { formatDateTime } from '../../formatDateTime'

export function HistoryList({
  binary,
  history,
  currentRevisionId,
  busy,
  onCompare,
  onPreview,
  onExpose,
  onCopy,
  onRestore,
}: {
  binary?: boolean
  history: RevisionSummary[]
  currentRevisionId: string
  busy: boolean
  onCompare: (revisionId: string) => void
  onPreview: (revision: RevisionSummary) => void
  onExpose?: (revisionId: string) => void
  onCopy: (revision: RevisionSummary) => void
  onRestore: (revisionId: string) => void
}) {
  return (
    <section className="history-section">
      <h3>History</h3>
      {history.map((revision) => (
        <article className="revision" key={revision.revision_id}>
          <div>
            <strong>{revisionStory(revision)}</strong>
            <time>{formatDateTime(revision.created_at)}</time>
          </div>
          <p>
            <span className="actor-badge">
              {revision.actor_display_name ?? revision.actor_id}
              {revision.actor_kind ? ` · ${revision.actor_kind}` : ''}
            </span>
            {revision.summary ? ` · ${revision.summary}` : ''}
          </p>
          {revision.operation_id && (
            <details className="revision-technical-details">
              <summary>Technical details</summary>
              <small className="revision-operation-id">
                {revision.operation} · operation {revision.operation_id}
              </small>
            </details>
          )}
          {!binary && (
            <div className="revision-actions">
              <button disabled={busy} onClick={() => onPreview(revision)}>
                Preview
              </button>
              {onExpose && revision.revision_id !== currentRevisionId && (
                <button onClick={() => onExpose(revision.revision_id)}>Expose URL</button>
              )}
              {revision.revision_id !== currentRevisionId && (
                <>
                  <button onClick={() => onCompare(revision.revision_id)}>Compare</button>
                  <button onClick={() => onCopy(revision)}>Copy to editor</button>
                  <button disabled={busy} onClick={() => onRestore(revision.revision_id)}>
                    Restore
                  </button>
                </>
              )}
            </div>
          )}
        </article>
      ))}
    </section>
  )
}

function revisionStory(revision: RevisionSummary) {
  if (revision.summary) return revision.summary
  const actor = revision.actor_kind === 'agent' ? 'Agent' : 'You'
  const operation = revision.operation.toLowerCase()
  if (operation.includes('restore')) return `${actor} restored an earlier revision`
  if (operation.includes('merge')) return `${actor} merged document changes`
  if (operation.includes('create')) return `${actor} created this document`
  if (operation.includes('import')) return `${actor} imported this document`
  if (operation.includes('update') || operation.includes('write')) return `${actor} revised this document`
  return `${actor} changed this document`
}
