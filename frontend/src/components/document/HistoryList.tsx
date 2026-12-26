import { MoreHorizontal } from 'lucide-react'
import { type RevisionSummary } from '../../api'
import { formatDateTime } from '../../formatDateTime'
import { ActionMenu, ActionMenuItem } from '../ActionMenu'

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
    <section className="history-section" aria-label="Versions">
      {history.map((revision) => (
        <article className="revision" key={revision.revision_id}>
          <div className="revision-copy">
            <strong>{revisionStory(revision)}</strong>
            <time>{formatDateTime(revision.created_at)}</time>
          </div>
          {!binary && (
            <div className="revision-actions">
              <button disabled={busy} onClick={() => onPreview(revision)}>
                Preview
              </button>
              {revision.revision_id !== currentRevisionId && (
                <>
                  <button onClick={() => onCompare(revision.revision_id)}>Compare</button>
                  <ActionMenu
                    label="Version actions"
                    icon={<MoreHorizontal size="var(--icon-control)" />}
                    className="revision-menu-trigger"
                  >
                    {(close) => {
                      const choose = (action: () => void) => () => {
                        close()
                        action()
                      }
                      return (
                        <>
                          <ActionMenuItem
                            disabled={busy}
                            onSelect={choose(() => onRestore(revision.revision_id))}
                          >
                            Restore this version
                          </ActionMenuItem>
                          <ActionMenuItem onSelect={choose(() => onCopy(revision))}>
                            Copy to editor
                          </ActionMenuItem>
                          {onExpose && (
                            <ActionMenuItem onSelect={choose(() => onExpose(revision.revision_id))}>
                              Publish this version’s link
                            </ActionMenuItem>
                          )}
                        </>
                      )
                    }}
                  </ActionMenu>
                </>
              )}
            </div>
          )}
        </article>
      ))}
    </section>
  )
}

/** One line that names a version in a list or a menu. */
export function versionLabel(revision: RevisionSummary) {
  return `${formatDateTime(revision.created_at)}, ${revisionStory(revision)}`
}

function revisionStory(revision: RevisionSummary) {
  if (revision.summary) return revision.summary
  const agent = revision.actor_kind === 'agent'
  const actor = agent ? (revision.actor_display_name ?? 'Agent') : 'You'
  const operation = revision.operation.toLowerCase()
  if (operation.includes('restore')) return `${actor} restored an earlier version`
  if (operation.includes('merge')) return `${actor} merged changes`
  if (operation.includes('create')) return `${actor} created this document`
  if (operation.includes('import')) return `${actor} imported this document`
  return `${actor} edited this document`
}
