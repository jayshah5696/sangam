import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { api, type Document } from '../../api'
import { useAlternativeCandidates, type AlternativeCandidate } from '../../alternativeDrafts'
import { RevisionMergeView } from '../RevisionMergeView'
import { ModalDialog } from '../ui/ModalDialog'
import { StateMessage } from '../ui/StateMessage'
import { queryKeys } from '../../queryKeys'

export interface AlternativeDraftsModalProps {
  document: Document
  open: boolean
  onClose: () => void
  onDocumentUpdated?: (updated: Document) => void
}

export function AlternativeDraftsModal({
  document,
  open,
  onClose,
  onDocumentUpdated,
}: AlternativeDraftsModalProps) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { candidates, registerCandidate, removeCandidate } = useAlternativeCandidates(document.document_id)

  const [newConclusionNote, setNewConclusionNote] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [comparingCandidateId, setComparingCandidateId] = useState<string | null>(null)
  const [applyingCandidateId, setApplyingCandidateId] = useState<string | null>(null)
  const [appliedSuccess, setAppliedSuccess] = useState<string | null>(null)

  const handleCreateCandidate = async (e: React.FormEvent) => {
    e.preventDefault()
    setCreating(true)
    setCreateError(null)
    try {
      const note = newConclusionNote.trim()
      const candidateTitle = note ? `${document.title} (${note})` : `${document.title} (Alternative)`

      const created = await api.createDocument(
        candidateTitle,
        undefined,
        document.content_type,
        document.content,
      )

      await registerCandidate({
        parentDocumentId: document.document_id,
        candidateDocumentId: created.document_id,
        baseRevisionId: document.current_revision_id,
        title: candidateTitle,
        conclusionNote: note || undefined,
      })

      setNewConclusionNote('')
      await queryClient.invalidateQueries({ queryKey: queryKeys.documents.root })
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : String(err))
    } finally {
      setCreating(false)
    }
  }

  const handleApplyChanges = async (candidate: AlternativeCandidate, candidateContent: string) => {
    setApplyingCandidateId(candidate.candidateDocumentId)
    try {
      const updated = await api.updateDocument(document, candidateContent)
      onDocumentUpdated?.(updated)
      setAppliedSuccess(candidate.candidateDocumentId)
      setTimeout(() => setAppliedSuccess(null), 3000)
      await queryClient.invalidateQueries({ queryKey: queryKeys.document.detail(document.document_id) })
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : String(err))
    } finally {
      setApplyingCandidateId(null)
    }
  }

  if (!open) return null

  return (
    <ModalDialog onClose={onClose} title="Alternative drafts" className="alternative-drafts-modal">
      <div className="alternative-drafts-content">
        {createError && (
          <StateMessage
            compact
            kind="error"
            title="The alternative draft was not saved"
            description={createError}
          />
        )}

        {appliedSuccess && <StateMessage compact kind="success" title="Original document updated" />}

        <form className="alternative-drafts-create-form" onSubmit={handleCreateCandidate}>
          <label htmlFor="alternative-draft-name">Draft name</label>
          <div className="candidate-input-wrap">
            <input
              type="text"
              value={newConclusionNote}
              onChange={(e) => setNewConclusionNote(e.target.value)}
              id="alternative-draft-name"
              disabled={creating}
            />
            <button type="submit" className="primary-button" disabled={creating}>
              {creating ? 'Creating…' : 'Create draft'}
            </button>
          </div>
        </form>

        {candidates.length > 0 && (
          <div role="feed" aria-label="Alternative drafts">
            {candidates.map((candidate) => (
              <CandidateCard
                key={candidate.id}
                candidate={candidate}
                parentDocument={document}
                isComparing={comparingCandidateId === candidate.candidateDocumentId}
                isApplying={applyingCandidateId === candidate.candidateDocumentId}
                onToggleCompare={() =>
                  setComparingCandidateId((prev) =>
                    prev === candidate.candidateDocumentId ? null : candidate.candidateDocumentId,
                  )
                }
                onApply={(content) => void handleApplyChanges(candidate, content)}
                onOpen={() => {
                  onClose()
                  void navigate({
                    to: '/documents/$documentId',
                    params: { documentId: candidate.candidateDocumentId },
                  })
                }}
                onRemove={() => void removeCandidate(candidate.candidateDocumentId)}
              />
            ))}
          </div>
        )}
        <div className="dialog-actions">
          <button type="button" className="secondary-action" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </ModalDialog>
  )
}

function CandidateCard({
  candidate,
  parentDocument,
  isComparing,
  isApplying,
  onToggleCompare,
  onApply,
  onOpen,
  onRemove,
}: {
  candidate: AlternativeCandidate
  parentDocument: Document
  isComparing: boolean
  isApplying: boolean
  onToggleCompare: () => void
  onApply: (content: string) => void
  onOpen: () => void
  onRemove: () => void
}) {
  const candidateDocQuery = useQuery({
    queryKey: queryKeys.document.detail(candidate.candidateDocumentId),
    queryFn: () => api.getDocument(candidate.candidateDocumentId),
    enabled: isComparing,
  })

  const candidateDoc = candidateDocQuery.data

  return (
    <article className="candidate-draft-card" aria-label={candidate.title}>
      <header className="candidate-card-header">
        <strong className="candidate-title">{candidate.title}</strong>
        <div className="candidate-actions">
          <button
            type="button"
            className="secondary-action"
            onClick={onToggleCompare}
            aria-expanded={isComparing}
          >
            {isComparing ? 'Hide comparison' : 'Compare'}
          </button>
          <button type="button" className="secondary-action" onClick={onOpen}>
            Open
          </button>
          <button
            type="button"
            className="quiet-action"
            onClick={onRemove}
            title="Remove from this list. The document stays in the workspace."
          >
            Remove
          </button>
        </div>
      </header>

      {isComparing && (
        <div className="candidate-compare-pane">
          {candidateDocQuery.isLoading ? (
            <p className="candidate-loading-diff">Loading draft…</p>
          ) : candidateDoc?.content === parentDocument.content ? (
            <p className="candidate-loading-diff">This draft is the same as the original.</p>
          ) : candidateDoc ? (
            <>
              <div>
                <button
                  type="button"
                  className="secondary-action"
                  disabled={isApplying}
                  onClick={() => onApply(candidateDoc.content)}
                >
                  {isApplying ? 'Replacing…' : 'Replace original with this draft'}
                </button>
              </div>
              <div>
                <RevisionMergeView original={parentDocument.content} modified={candidateDoc.content} />
              </div>
            </>
          ) : (
            <p className="candidate-error-diff">The draft could not be loaded.</p>
          )}
        </div>
      )}
    </article>
  )
}
