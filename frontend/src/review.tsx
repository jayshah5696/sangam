import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { AlertTriangle } from 'lucide-react'
import {
  api,
  type ChatProposal,
  type ChatProposalCitation,
  type ChatProposalSource,
  type DocumentSummary,
} from './api'
import { citationHref } from './citationNavigation'
import { RevisionMergeView } from './components/RevisionMergeView'
import { PageHeader } from './components/ui/PageHeader'
import { StateMessage } from './components/ui/StateMessage'
import { useWorkbench } from './workbench'
import { AssignmentStatus } from './components/projects/ProjectAssignments'
import { queryKeys } from './queryKeys'
import { formatDateTime } from './formatDateTime'

type ProposalStatus = Pick<ChatProposal, 'status'>
type ReviewQueryClient = {
  invalidateQueries: (filters: { queryKey: readonly unknown[] }) => Promise<void>
}

export function reviewableProposals<T extends ProposalStatus>(proposals: T[]): T[] {
  return proposals.filter((proposal) => proposal.status === 'pending' || proposal.status === 'stale')
}

export async function refreshReviewQueries(queryClient: ReviewQueryClient, documentId: string) {
  await queryClient.invalidateQueries({ queryKey: queryKeys.chat.proposalsRoot })
  await queryClient.invalidateQueries({ queryKey: queryKeys.documents.root })
  await queryClient.invalidateQueries({ queryKey: queryKeys.document.detail(documentId) })
}

export function ReviewInbox() {
  const proposals = useQuery({
    queryKey: queryKeys.chat.workspaceReviewProposals,
    queryFn: () => api.listOpenChatProposals(),
  })
  const documents = useQuery({ queryKey: queryKeys.documents.all, queryFn: api.listDocuments })
  const reviewable = reviewableProposals(proposals.data ?? [])
  const documentsById = useMemo(
    () => new Map((documents.data ?? []).map((document) => [document.document_id, document])),
    [documents.data],
  )

  const failed = proposals.isError || documents.isError
  const loading = proposals.isLoading || documents.isLoading
  return (
    <section className="page">
      <PageHeader title="Review" />
      {failed ? (
        <StateMessage
          kind="error"
          title="Suggested edits could not be loaded"
          action={
            <button onClick={() => void Promise.all([proposals.refetch(), documents.refetch()])}>
              Retry
            </button>
          }
        />
      ) : loading ? (
        <StateMessage kind="loading" title="Loading suggested edits" />
      ) : reviewable.length === 0 ? (
        <StateMessage kind="empty" title="Nothing needs review" />
      ) : (
        reviewable.map((proposal, index) => (
          <ProposalCard
            key={proposal.proposal_id}
            primary={index === 0}
            proposal={proposal}
            documentSummary={documentsById.get(proposal.document_id)}
          />
        ))
      )}
    </section>
  )
}

function ProposalCard({
  proposal,
  primary,
  documentSummary,
}: {
  proposal: ChatProposal
  /** Only one card on the page may show the filled button. */
  primary: boolean
  documentSummary?: DocumentSummary
}) {
  const navigate = useNavigate()
  const workbench = useWorkbench()
  const queryClient = useQueryClient()
  const [reason, setReason] = useState('')
  const [editedContent, setEditedContent] = useState(proposal.content)
  const [editMode, setEditMode] = useState(false)
  const [openForm, setOpenForm] = useState<'revise' | 'dismiss' | null>(null)
  const [revisionInstruction, setRevisionInstruction] = useState('')
  const [handoffError, setHandoffError] = useState(false)
  const revisionTrigger = useRef<HTMLButtonElement>(null)
  const dismissTrigger = useRef<HTMLButtonElement>(null)
  const [showIntervening, setShowIntervening] = useState(false)
  const [handingOff, setHandingOff] = useState(false)
  const actionRunning = useRef(false)
  const refreshAttempt = useRef<{ instruction: string; content: string; key: string } | null>(null)
  const announcedAssignments = useRef(new Set<string>())
  const fresh = useQuery({
    queryKey: queryKeys.assignments.detail(proposal.proposal_id),
    queryFn: () => api.proposalAssignments(proposal.proposal_id),
    refetchInterval: (query) =>
      query.state.data?.some(
        (assignment) => assignment.status === 'running' || assignment.status === 'queued',
      )
        ? 1500
        : false,
  })
  const assignments = fresh.data
  useEffect(() => {
    const completed = (assignments ?? []).filter(
      (assignment) =>
        assignment.status === 'completed' && !announcedAssignments.current.has(assignment.assignment_id),
    )
    if (!completed.length) return
    for (const assignment of completed) announcedAssignments.current.add(assignment.assignment_id)
    void queryClient.invalidateQueries({ queryKey: queryKeys.chat.workspaceReviewProposals })
  }, [assignments, queryClient])

  /** Start one card action. A second click is ignored until the first action settles. */
  const runAction = (start: () => void) => {
    if (actionRunning.current) return
    actionRunning.current = true
    start()
  }
  const finishAction = () => {
    actionRunning.current = false
  }
  /** Repeating the same request reuses its key, so it cannot start twice. Changed input is a new request. */
  const refreshKeyFor = (instruction: string, content: string) => {
    const previous = refreshAttempt.current
    if (previous?.instruction === instruction && previous.content === content) return previous.key
    const key = crypto.randomUUID()
    refreshAttempt.current = { instruction, content, key }
    return key
  }
  const refresh = useMutation({
    mutationFn: () =>
      api.refreshProposal(
        proposal.proposal_id,
        revisionInstruction,
        editedContent,
        refreshKeyFor(revisionInstruction, editedContent),
      ),
    onSettled: finishAction,
    onSuccess: async () => {
      refreshAttempt.current = null
      setOpenForm(null)
      await queryClient.invalidateQueries({ queryKey: queryKeys.assignments.detail(proposal.proposal_id) })
    },
  })

  const documentQuery = useQuery({
    queryKey: queryKeys.document.review(proposal.document_id),
    queryFn: () => api.getDocument(proposal.document_id),
  })
  const historyQuery = useQuery({
    queryKey: queryKeys.document.revisionReview(proposal.document_id, proposal.expected_revision_id),
    queryFn: () => api.revision(proposal.document_id, proposal.expected_revision_id),
    enabled: Boolean(documentQuery.data),
  })
  const apply = useMutation({
    mutationFn: (overrideContent?: string) => api.applyChatProposal(proposal, overrideContent),
    onSuccess: () => refreshReviewQueries(queryClient, proposal.document_id),
    onError: () => refreshReviewQueries(queryClient, proposal.document_id),
    onSettled: finishAction,
  })
  const dismiss = useMutation({
    mutationFn: () => api.dismissChatProposal(proposal.proposal_id, reason),
    onSuccess: async () => {
      setReason('')
      await queryClient.invalidateQueries({ queryKey: queryKeys.chat.proposalsRoot })
    },
    onSettled: finishAction,
  })
  const document = documentQuery.data
  const expectedRevision = historyQuery.data
  const original = expectedRevision?.content
  const current = document?.current_revision_id === proposal.expected_revision_id
  const busy = apply.isPending || dismiss.isPending || refresh.isPending || handingOff
  const isEdited = editedContent !== proposal.content

  const openDocument = () => {
    workbench.ensureDocumentOpen(proposal.document_id, document?.title ?? documentSummary?.title)
    void navigate({ to: '/documents/$documentId', params: { documentId: proposal.document_id } })
  }

  const handleRequestRevision = async () => {
    const instruction = revisionInstruction.trim()
    if (!instruction) {
      finishAction()
      return
    }
    setHandoffError(false)
    setHandingOff(true)
    const context = `Request a revision of proposal ${proposal.proposal_id}.\nDocument: ${proposal.document_id}\nReviewed revision: ${proposal.expected_revision_id}\nFeedback: ${instruction}`
    try {
      await navigate({
        to: '/chat',
        search: {
          document: proposal.document_id,
          thread: proposal.thread_id ?? undefined,
          proposal: proposal.proposal_id,
          prompt: context,
          returnTo: `/documents/${proposal.document_id}`,
        },
        state: {
          sangamChatInitialPrompt: `${context}\n\nExact reviewed wording:\n${editedContent}\n\nRead the current document and return a fresh proposal. Keep the original proposal available for review.`,
        },
      })
    } catch {
      setHandoffError(true)
    } finally {
      finishAction()
      setHandingOff(false)
    }
  }

  const closeForm = () => {
    const trigger = openForm === 'revise' ? revisionTrigger : dismissTrigger
    setOpenForm(null)
    trigger.current?.focus()
  }
  const closeFormOnEscape = (event: React.KeyboardEvent) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    closeForm()
  }

  const citations: ChatProposalCitation[] = proposal.citations ?? []
  const stale = Boolean(document) && !current

  const title = document?.title ?? documentSummary?.title ?? 'Document'

  const revisionButton = (
    <button
      type="button"
      disabled={busy}
      onClick={() => setOpenForm(openForm === 'revise' ? null : 'revise')}
      aria-expanded={openForm === 'revise'}
      ref={revisionTrigger}
    >
      Request changes
    </button>
  )
  const revisionForm = openForm === 'revise' && (
    <div className="review-form" role="region" aria-label="Request changes" onKeyDown={closeFormOnEscape}>
      <label>
        What should change?
        <input
          value={revisionInstruction}
          maxLength={500}
          disabled={busy}
          onChange={(event) => setRevisionInstruction(event.target.value)}
          autoFocus
        />
      </label>
      <div className="review-actions">
        <button
          type="button"
          disabled={!revisionInstruction.trim() || busy}
          onClick={() => runAction(() => refresh.mutate())}
        >
          Create another suggestion
        </button>
        <button
          type="button"
          disabled={!revisionInstruction.trim() || busy}
          onClick={() => runAction(() => void handleRequestRevision())}
        >
          Continue in chat
        </button>
        <button type="button" disabled={busy} onClick={closeForm}>
          Cancel
        </button>
      </div>
      {refresh.isError && (
        <StateMessage
          compact
          kind="error"
          title="Another suggestion could not be created"
          description={refresh.error.message}
        />
      )}
    </div>
  )
  const newSuggestions = (Boolean(assignments?.length) || fresh.isError) && (
    <div role="region" aria-label="New suggestion">
      {assignments?.map((assignment) => (
        <AssignmentStatus key={assignment.assignment_id} assignment={assignment} />
      ))}
      {fresh.isError && (
        <StateMessage
          compact
          kind="error"
          title="The new suggestion could not be loaded"
          description={fresh.error.message}
        />
      )}
    </div>
  )

  return (
    <article id={`proposal-${proposal.proposal_id}`} className="review-card" aria-label={title}>
      <header>
        <h2>
          <a
            href={`/documents/${proposal.document_id}`}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey) return
              event.preventDefault()
              if (!busy) openDocument()
            }}
          >
            {title}
          </a>
        </h2>
        {proposal.summary && <p>{proposal.summary}</p>}
        {proposal.rationale && proposal.rationale !== proposal.summary && (
          <p className="review-why">{proposal.rationale}</p>
        )}
      </header>

      {(proposal.judgment_needed || proposal.model_opinion) && (
        <dl className="review-notes">
          {proposal.judgment_needed && (
            <div>
              <dt>Check first</dt>
              <dd>{proposal.judgment_needed}</dd>
            </div>
          )}
          {proposal.model_opinion && (
            <div>
              <dt>Unverified AI opinion</dt>
              <dd>{proposal.model_opinion}</dd>
            </div>
          )}
        </dl>
      )}

      {stale && (
        <section className="review-stale" aria-label="Document changed">
          <p>
            <AlertTriangle size="var(--icon-control)" aria-hidden="true" />
            The document changed after this edit was suggested, so it cannot be applied.
          </p>
          <div className="review-actions">
            {revisionButton}
            {original !== undefined && (
              <button
                type="button"
                aria-expanded={showIntervening}
                onClick={() => setShowIntervening(!showIntervening)}
              >
                {showIntervening ? 'Hide document changes' : 'Show document changes'}
              </button>
            )}
          </div>
          {showIntervening && document && original !== undefined && (
            <div className="review-diff" role="region" aria-label="Document changes">
              <RevisionMergeView original={original} modified={document.content} />
            </div>
          )}
          {revisionForm}
          {newSuggestions}
        </section>
      )}

      <div className="review-actions">
        <button
          type="button"
          className={primary ? 'primary-button' : 'secondary-action'}
          disabled={!current || busy || !expectedRevision || documentQuery.isError || historyQuery.isError}
          onClick={() => runAction(() => apply.mutate(isEdited ? editedContent : undefined))}
        >
          {apply.isPending ? 'Applying…' : isEdited ? 'Apply edited change' : 'Apply change'}
        </button>
        {!stale && revisionButton}
        <button
          type="button"
          disabled={busy}
          ref={dismissTrigger}
          aria-expanded={openForm === 'dismiss'}
          onClick={() => setOpenForm(openForm === 'dismiss' ? null : 'dismiss')}
        >
          Dismiss
        </button>
        <div className="review-edit-actions">
          {isEdited && (
            <button type="button" disabled={busy} onClick={() => setEditedContent(proposal.content)}>
              Undo my edits
            </button>
          )}
          <button type="button" onClick={() => setEditMode((prev) => !prev)}>
            {editMode ? 'Show changes' : 'Edit wording'}
          </button>
        </div>
      </div>

      {!stale && revisionForm}
      {openForm === 'dismiss' && (
        <div className="review-form" role="region" aria-label="Dismiss" onKeyDown={closeFormOnEscape}>
          <label>
            Reason (optional)
            <input
              value={reason}
              maxLength={500}
              disabled={busy}
              onChange={(event) => setReason(event.target.value)}
              autoFocus
            />
          </label>
          <div className="review-actions">
            <button type="button" disabled={busy} onClick={() => runAction(() => dismiss.mutate())}>
              {dismiss.isPending ? 'Dismissing…' : 'Dismiss suggestion'}
            </button>
            <button type="button" disabled={busy} onClick={closeForm}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {apply.isError && (
        <StateMessage
          compact
          kind="error"
          title="The change could not be applied"
          description="Your wording is kept. Check whether the document changed, then try again."
        />
      )}
      {dismiss.isError && (
        <StateMessage compact kind="error" title="The suggestion could not be dismissed. Try again." />
      )}
      {handoffError && (
        <StateMessage
          compact
          kind="error"
          title="Chat could not be opened. Your request is kept. Try again."
        />
      )}
      {!stale && newSuggestions}

      {editMode ? (
        <textarea
          className="review-edit-textarea"
          value={editedContent}
          disabled={busy}
          onChange={(e) => setEditedContent(e.target.value)}
          rows={16}
          aria-label="Suggested wording"
        />
      ) : historyQuery.isLoading || documentQuery.isLoading ? (
        <StateMessage compact kind="loading" title="Loading changes" />
      ) : historyQuery.isError || documentQuery.isError || original === undefined ? (
        <StateMessage
          compact
          kind="error"
          title="The changes could not be loaded"
          action={
            <button
              type="button"
              onClick={() => void (documentQuery.isError ? documentQuery : historyQuery).refetch()}
            >
              Retry
            </button>
          }
        />
      ) : (
        <div className="review-diff">
          <RevisionMergeView original={original} modified={editedContent} />
        </div>
      )}

      {(citations.length > 0 || proposal.evidence_status === 'unavailable') && (
        <section className="review-sources" aria-label="Sources">
          <h3>Sources</h3>
          {citations.length === 0 && <p>The source was deleted or cannot be opened.</p>}
          {citations.map((citation, index) => (
            <ReviewSource key={index} citation={citation} />
          ))}
        </section>
      )}

      <ReviewBackground proposal={proposal} />
    </article>
  )
}

function sourceTitle(source: ChatProposalSource | ChatProposalCitation) {
  return source.title || source.path?.split('/').pop() || 'Untitled document'
}

/** The server sends a line range as "Lines 3\u20135", also when the range is one line. */
function lineRangeText(location: string) {
  return location.replace(/^Lines (\d+)\u2013(\d+)$/, (_, first: string, last: string) =>
    first === last ? `Line ${first}` : `Lines ${first} to ${last}`,
  )
}

function ReviewSource({ citation }: { citation: ChatProposalCitation }) {
  return (
    <div className="review-source">
      {citation.snippet && <blockquote>{citation.snippet}</blockquote>}
      <div className="page-row-meta">
        {citation.available === false ? (
          <>
            <span>{sourceTitle(citation)}</span>
            {!citation.snippet && <span>This source was changed or deleted.</span>}
          </>
        ) : (
          <a
            href={citationHref({
              documentId: citation.document_id,
              revisionId: citation.revision_id ?? undefined,
              pageNumber: citation.page_number ?? undefined,
              annotationId: citation.annotation_id ?? undefined,
              quoteStart: citation.quote_start ?? undefined,
              quoteEnd: citation.quote_end ?? undefined,
            })}
          >
            {sourceTitle(citation)}
          </a>
        )}
        {citation.page_number ? <span>Page {citation.page_number}</span> : null}
        {citation.location && <span>{lineRangeText(citation.location)}</span>}
      </div>
    </div>
  )
}

/** What the AI was given and read, plus the IDs needed to trace the suggestion. */
function ReviewBackground({ proposal }: { proposal: ChatProposal }) {
  const context = proposal.evidence
  const read = proposal.sources_retrieved ?? []
  return (
    <details className="review-background">
      <summary>Background</summary>
      {context && (
        <div className="review-source">
          <h3>Open in chat when this was suggested</h3>
          {context.selected_text && <blockquote>{context.selected_text}</blockquote>}
          <div className="page-row-meta">
            <a
              href={citationHref({
                documentId: context.document_id,
                revisionId: context.revision_id,
                pageNumber: context.pdf_page_number ?? undefined,
                annotationId: context.annotation_id ?? undefined,
              })}
            >
              Open that version
            </a>
            {context.pdf_page_number ? <span>Page {context.pdf_page_number}</span> : null}
          </div>
        </div>
      )}
      {read.length > 0 && (
        <div className="review-retrieved-sources">
          <h3>Read by the AI</h3>
          <ul>
            {read.map((source, index) => (
              <li key={index} className="page-row-meta">
                <a
                  href={citationHref({
                    documentId: source.document_id,
                    revisionId: source.revision_id ?? undefined,
                    pageNumber: source.page_number ?? undefined,
                  })}
                >
                  {sourceTitle(source)}
                </a>
                {source.page_number ? <span>Page {source.page_number}</span> : null}
              </li>
            ))}
          </ul>
          {proposal.sources_retrieved_truncated && <p>Only the first 50 are listed.</p>}
        </div>
      )}
      <dl className="review-ids">
        <div>
          <dt>Suggested</dt>
          <dd>
            <time dateTime={proposal.created_at}>{formatDateTime(proposal.created_at)}</time>
          </dd>
        </div>
        <div>
          <dt>Suggestion ID</dt>
          <dd>
            <code>{proposal.proposal_id}</code>
          </dd>
        </div>
        {proposal.thread_id && (
          <div>
            <dt>Chat ID</dt>
            <dd>
              <code>{proposal.thread_id}</code>
            </dd>
          </div>
        )}
        <div>
          <dt>Version ID</dt>
          <dd>
            <code>{proposal.expected_revision_id}</code>
          </dd>
        </div>
      </dl>
    </details>
  )
}

export function ReviewRoute() {
  return <ReviewInbox />
}
