import { isComposingKey } from '../../keyboard'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Trash2, X } from 'lucide-react'
import { api, type Document, type DocumentSummary } from '../../api'
import { announceCitationNavigation } from '../../citationNavigation'
import { citationHref } from '../../citationNavigation'
import { chatNavigationState } from '../../chatNavigation'
import { useDocumentSessions } from '../../documentSessions'
import { itemToEvidenceReference, type EvidenceItem } from '../../evidenceCitation'
import { useTheme } from '../../theme'
import { EVIDENCE_STAYS_PINNED_MESSAGE, useWorkspaceEvidence } from '../../workspaceEvidenceState'
import { SourceVersionComparisonModal } from './SourceVersionComparisonModal'
import { ClaimMatrixView } from './ClaimMatrixView'
import { ModalDialog } from '../ui/ModalDialog'
import { StateMessage } from '../ui/StateMessage'
import { queryKeys } from '../../queryKeys'

export function WorkspaceEvidenceRail({ document }: { document?: Document | null }) {
  const navigate = useNavigate()
  const sessions = useDocumentSessions()
  const { updatePreferences } = useTheme()
  const { evidence, error, retry, removeEvidence, updateEvidence, replaceEvidenceRevision, clearEvidence } =
    useWorkspaceEvidence()
  const documentsQuery = useQuery({ queryKey: queryKeys.documents.all, queryFn: api.listDocuments })

  const [viewMode, setViewMode] = useState<'list' | 'matrix'>('list')
  const [filterQuery, setFilterQuery] = useState('')
  const [comparingPair, setComparingPair] = useState<[EvidenceItem, EvidenceItem] | null>(null)
  const [comparingWithId, setComparingWithId] = useState<string | null>(null)
  const [inspectingChangeItem, setInspectingChangeItem] = useState<EvidenceItem | null>(null)

  const activeDraftId = document?.content_type !== 'application/pdf' ? (document?.document_id ?? '') : ''
  const availableDrafts = (documentsQuery.data ?? []).filter(
    (candidate) => candidate.content_type !== 'application/pdf',
  )

  const filteredEvidence = evidence.filter((item) => {
    if (!filterQuery.trim()) return true
    const q = filterQuery.toLowerCase()
    return (
      item.selectedText.toLowerCase().includes(q) ||
      item.sourceTitle.toLowerCase().includes(q) ||
      (item.claim && item.claim.toLowerCase().includes(q)) ||
      (item.note && item.note.toLowerCase().includes(q))
    )
  })

  const openSource = (item: EvidenceItem) => {
    const target = {
      documentId: item.sourceDocumentId,
      revisionId: item.pinnedRevisionId,
      pageNumber: item.pageNumber ?? undefined,
      annotationId: item.annotationId ?? undefined,
      title: item.sourceTitle,
      textLocator: item.textLocator,
    }
    announceCitationNavigation(target)
    void navigate({
      href: citationHref(target),
    })
  }

  const askInChat = (item: EvidenceItem) => {
    updatePreferences({ rightVisible: true, rightTab: 'chat' })
    void navigate({
      to: '/chat',
      search: {
        document: item.sourceDocumentId,
        revision: item.pinnedRevisionId,
        returnTo: `/documents/${item.sourceDocumentId}`,
      },
      state: chatNavigationState(item.selectedText, {
        pageNumber: item.pageNumber,
        annotationId: item.annotationId,
      }),
    })
  }

  const handleStartCompare = (item: EvidenceItem) => {
    if (comparingWithId === null) {
      setComparingWithId(item.id)
    } else if (comparingWithId === item.id) {
      setComparingWithId(null)
    } else {
      const first = evidence.find((e) => e.id === comparingWithId)
      if (first) {
        setComparingPair([first, item])
      }
      setComparingWithId(null)
    }
  }

  return (
    <section className="workspace-evidence-rail" aria-label="Workspace evidence">
      <header className="evidence-rail-header">
        <h3>Evidence</h3>
        {evidence.length > 0 && (
          <div className="evidence-rail-meta">
            <div className="evidence-view-toggle" role="group" aria-label="Evidence display mode">
              <button
                type="button"
                className={`evidence-view-btn ${viewMode === 'list' ? 'active' : ''}`}
                onClick={() => setViewMode('list')}
                aria-label="List view"
              >
                List
              </button>
              <button
                type="button"
                className={`evidence-view-btn ${viewMode === 'matrix' ? 'active' : ''}`}
                onClick={() => setViewMode('matrix')}
                aria-label="Claim matrix view"
              >
                Matrix
              </button>
            </div>
            <button
              type="button"
              className="icon-button-sm"
              title="Remove all evidence"
              aria-label="Clear all kept evidence"
              onClick={() => void clearEvidence().catch(() => {})}
            >
              <Trash2 size="var(--icon-inline)" />
            </button>
          </div>
        )}
      </header>
      {error && (
        <StateMessage
          compact
          kind="error"
          title="The evidence could not be saved"
          description={error}
          action={
            <button type="button" className="secondary-action" onClick={retry}>
              Retry
            </button>
          }
        />
      )}

      {viewMode === 'matrix' ? (
        <ClaimMatrixView
          evidence={evidence}
          onOpenPassage={openSource}
          onUpdateClassification={(id, status) => void updateEvidence(id, { claimClassification: status })}
        />
      ) : (
        <>
          {evidence.length > 3 && (
            <div className="evidence-filter-bar">
              <input
                type="search"
                aria-label="Filter evidence"
                placeholder="Filter evidence"
                value={filterQuery}
                onChange={(event) => setFilterQuery(event.target.value)}
              />
            </div>
          )}

          {comparingWithId && (
            <div className="evidence-compare-prompt" role="status">
              <span>Choose a second passage to compare.</span>
              <button type="button" className="secondary-action" onClick={() => setComparingWithId(null)}>
                Cancel
              </button>
            </div>
          )}

          {comparingPair && (
            <ExcerptComparisonModal pair={comparingPair} onClose={() => setComparingPair(null)} />
          )}

          {inspectingChangeItem && (
            <SourceVersionComparisonModal
              item={inspectingChangeItem}
              requirePassageRemap
              onClose={() => setInspectingChangeItem(null)}
              onUpdateRevision={async (newRevisionId, content) => {
                const result = await replaceEvidenceRevision(inspectingChangeItem.id, newRevisionId, content)
                if (result.status === 'passage-not-found') throw new Error(EVIDENCE_STAYS_PINNED_MESSAGE)
                setInspectingChangeItem(null)
              }}
            />
          )}

          {filteredEvidence.length === 0 ? (
            error ? null : (
              <p className="inspector-empty">
                {evidence.length === 0
                  ? 'Select text in a document, then choose Keep as evidence.'
                  : 'No matching evidence.'}
              </p>
            )
          ) : (
            <div className="evidence-items-list" role="feed" aria-label="Kept evidence list">
              {filteredEvidence.map((item) => (
                <EvidenceCard
                  key={item.id}
                  item={item}
                  activeDraftId={activeDraftId}
                  availableDrafts={availableDrafts}
                  isComparingTarget={comparingWithId === item.id}
                  onInsert={async (targetDraftId) => {
                    const [inserted] = await Promise.all([
                      sessions.insertEvidence(targetDraftId, itemToEvidenceReference(item)),
                      navigate({ to: '/documents/$documentId', params: { documentId: targetDraftId } }),
                    ])
                    updatePreferences({ rightVisible: !matchMedia('(max-width: 900px)').matches })
                    if (!inserted) throw new Error('The passage was not inserted. Try again.')
                  }}
                  onOpenSource={() => openSource(item)}
                  onAskInChat={() => askInChat(item)}
                  onCompare={() => handleStartCompare(item)}
                  onInspectSourceChange={() => setInspectingChangeItem(item)}
                  onUpdateClaim={async (claim, targetDraftId) => {
                    if (!targetDraftId) throw new Error('Choose a document before you add a claim.')
                    const existing = sessions.getSession(targetDraftId)
                    if (existing.content === undefined || existing.draftPersistenceOperation === 'read')
                      await sessions.initializeDocument(await api.getDocument(targetDraftId))
                    const target = sessions.getSession(targetDraftId)
                    if (target.draftPersistenceState === 'failed')
                      throw new Error(
                        'The chosen document has unsaved changes that need attention. Open it first.',
                      )
                    return updateEvidence(item.id, {
                      claim,
                      claimTarget: {
                        documentId: targetDraftId,
                        anchor: target.viewState?.anchor ?? 0,
                        head: target.viewState?.head ?? 0,
                        revisionId: target.baseRevisionId,
                      },
                    })
                  }}
                  onUpdateNote={(note) => updateEvidence(item.id, { note })}
                  onRemove={() => removeEvidence(item.id)}
                />
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}

function EvidenceCard({
  item,
  activeDraftId,
  availableDrafts,
  isComparingTarget,
  onInsert,
  onOpenSource,
  onAskInChat,
  onCompare,
  onInspectSourceChange,
  onUpdateClaim,
  onUpdateNote,
  onRemove,
}: {
  item: EvidenceItem
  activeDraftId: string
  availableDrafts: DocumentSummary[]
  isComparingTarget: boolean
  onInsert: (targetDraftId: string) => Promise<void>
  onOpenSource: () => void
  onAskInChat: () => void
  onCompare: () => void
  onInspectSourceChange: () => void
  onUpdateClaim: (claim: string, targetDraftId: string) => Promise<void>
  onUpdateNote: (note: string) => Promise<void>
  onRemove: () => Promise<void>
}) {
  const [insertedTarget, setInsertedTarget] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [inserting, setInserting] = useState(false)
  const [editingClaim, setEditingClaim] = useState(false)
  const [claimText, setClaimText] = useState(item.claim ?? '')
  const [editingNote, setEditingNote] = useState(false)
  const [noteText, setNoteText] = useState(item.note ?? '')
  const [targetDraft, setTargetDraft] = useState('')
  const destination = activeDraftId || targetDraft
  const inserted = insertedTarget === destination
  const commitMetadata = async (action: () => Promise<void>, done?: () => void) => {
    try {
      await action()
      setActionError(null)
      done?.()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    }
  }

  const sourceDocQuery = useQuery({
    queryKey: queryKeys.document.detail(item.sourceDocumentId),
    queryFn: () => api.getDocument(item.sourceDocumentId),
    enabled: Boolean(item.pinnedRevisionId),
  })

  const sourceDoc = sourceDocQuery.data
  const sourceChanged =
    Boolean(sourceDoc && item.pinnedRevisionId) && sourceDoc?.current_revision_id !== item.pinnedRevisionId

  const handleInsert = async () => {
    const draftId = destination
    if (!draftId) return
    setInserting(true)
    await commitMetadata(
      () => onInsert(draftId),
      () => setInsertedTarget(draftId),
    )
    setInserting(false)
  }

  return (
    <article
      className={`evidence-card ${isComparingTarget ? 'comparing-selected' : ''}`}
      aria-label={`Evidence from ${item.sourceTitle}`}
    >
      <header className="evidence-card-header">
        <div className="evidence-card-source">
          <button type="button" className="evidence-source-link" title="Open source" onClick={onOpenSource}>
            {item.sourceTitle}
          </button>
          {item.pageNumber && <span className="evidence-page">Page {item.pageNumber}</span>}
        </div>
        <button
          type="button"
          className="icon-button-sm"
          title="Remove evidence"
          aria-label="Remove evidence"
          onClick={() => void commitMetadata(onRemove)}
        >
          <X size="var(--icon-inline)" />
        </button>
      </header>
      {actionError && (
        <StateMessage compact kind="error" title="This did not work" description={actionError} />
      )}

      {sourceChanged && (
        <div className="evidence-source-changed-alert" role="alert">
          <strong>Source changed</strong>
          <button
            type="button"
            className="quiet-action"
            aria-label="Compare source versions"
            onClick={onInspectSourceChange}
          >
            Compare
          </button>
        </div>
      )}

      <blockquote className="evidence-card-quote">
        <p>{item.selectedText}</p>
      </blockquote>

      {item.claim || editingClaim ? (
        <div className="evidence-card-claim">
          <span className="evidence-meta-label">Claim</span>
          {editingClaim ? (
            <div className="evidence-meta-edit">
              <input
                aria-label="Claim statement"
                value={claimText}
                onChange={(e) => setClaimText(e.target.value)}
                onKeyDown={(e) => {
                  if (isComposingKey(e.nativeEvent)) return
                  if (e.key === 'Enter') {
                    void commitMetadata(
                      () => onUpdateClaim(claimText, destination),
                      () => setEditingClaim(false),
                    )
                  }
                }}
              />
              <button
                type="button"
                className="secondary-action"
                onClick={() => {
                  void commitMetadata(
                    () => onUpdateClaim(claimText, destination),
                    () => setEditingClaim(false),
                  )
                }}
              >
                Save
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="evidence-meta-text"
              onClick={() => setEditingClaim(true)}
              title="Edit claim"
            >
              {item.claim}
            </button>
          )}
        </div>
      ) : (
        <button type="button" className="evidence-inline-add" onClick={() => setEditingClaim(true)}>
          Add claim
        </button>
      )}

      {item.note || editingNote ? (
        <div className="evidence-card-note">
          <span className="evidence-meta-label">Note</span>
          {editingNote ? (
            <div className="evidence-meta-edit">
              <input
                aria-label="Evidence note"
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                onKeyDown={(e) => {
                  if (isComposingKey(e.nativeEvent)) return
                  if (e.key === 'Enter') {
                    void commitMetadata(
                      () => onUpdateNote(noteText),
                      () => setEditingNote(false),
                    )
                  }
                }}
              />
              <button
                type="button"
                className="secondary-action"
                onClick={() => {
                  void commitMetadata(
                    () => onUpdateNote(noteText),
                    () => setEditingNote(false),
                  )
                }}
              >
                Save
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="evidence-meta-text"
              onClick={() => setEditingNote(true)}
              title="Edit note"
            >
              {item.note}
            </button>
          )}
        </div>
      ) : (
        <button type="button" className="evidence-inline-add" onClick={() => setEditingNote(true)}>
          Add note
        </button>
      )}

      <div className="evidence-card-actions">
        {!activeDraftId && (
          <select
            className="evidence-draft-select"
            aria-label="Document to insert into"
            value={targetDraft}
            onChange={(e) => setTargetDraft(e.target.value)}
          >
            <option value="">Choose a document</option>
            {availableDrafts.map((d) => (
              <option key={d.document_id} value={d.document_id}>
                {d.path ?? d.title}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          className="secondary-action"
          disabled={!destination || inserting}
          onClick={() => void handleInsert()}
        >
          {inserted ? 'Inserted' : inserting ? 'Inserting…' : 'Insert at cursor'}
        </button>

        <button type="button" className="quiet-action" title="Ask about this passage" onClick={onAskInChat}>
          Ask
        </button>
        <button
          type="button"
          className={`quiet-action ${isComparingTarget ? 'active' : ''}`}
          title="Compare with another passage"
          onClick={onCompare}
        >
          Compare
        </button>
      </div>
    </article>
  )
}

function ExcerptComparisonModal({
  pair,
  onClose,
}: {
  pair: [EvidenceItem, EvidenceItem]
  onClose: () => void
}) {
  const [a, b] = pair
  return (
    <ModalDialog className="evidence-modal-dialog" ariaLabel="Compare passages" onClose={onClose}>
      <div className="evidence-modal-content">
        <header className="evidence-modal-header">
          <h2>Compare passages</h2>
          <button type="button" className="icon-button-sm" onClick={onClose} aria-label="Close comparison">
            <X size="var(--icon-control)" />
          </button>
        </header>
        <div className="evidence-comparison-columns">
          <div className="evidence-comparison-pane">
            <h3>{a.sourceTitle}</h3>
            {a.claim && <p className="comparison-claim">{a.claim}</p>}
            <blockquote className="evidence-card-quote">
              <p>{a.selectedText}</p>
            </blockquote>
            {a.note && <p className="small-muted">{a.note}</p>}
          </div>
          <div className="evidence-comparison-pane">
            <h3>{b.sourceTitle}</h3>
            {b.claim && <p className="comparison-claim">{b.claim}</p>}
            <blockquote className="evidence-card-quote">
              <p>{b.selectedText}</p>
            </blockquote>
            {b.note && <p className="small-muted">{b.note}</p>}
          </div>
        </div>
      </div>
    </ModalDialog>
  )
}
