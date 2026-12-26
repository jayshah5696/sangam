import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { App } from '@modelcontextprotocol/ext-apps'
import { RevisionComparison } from '../components/RevisionMergeView'
import { StateMessage } from '../components/ui/StateMessage'
import {
  proposalMetadataSchema,
  proposalPageSchema,
  proposalPassageSchema,
  revisionPassageSchema,
  type ProposalAction,
  type ProposalMutationAction,
  type Workspace,
} from './contracts'
import { z } from 'zod'
import { readable } from './labels'
import { AppActionError as ReviewError, callAppTool } from './tool-client'

type Proposal = z.infer<typeof proposalPassageSchema>
type ProposalMetadata = z.infer<typeof proposalMetadataSchema>
type ProposalPage = z.infer<typeof proposalPageSchema>

/** What the review shows. Edits live with the view that owns them, so leaving a view drops them. */
type ReviewView =
  | { mode: 'browsing' }
  | {
      mode: 'creating'
      summary: string
      content: string
      initialContent: string
      baseRevisionId: string
    }
  | {
      mode: 'reviewing'
      proposal: Proposal
      original: string
      reviewed: string
      reason: string
      changed: boolean
    }

/** A mutation keeps its exact arguments until its outcome is known or the user abandons the retry. */
type Mutation =
  | { mode: 'settled' }
  | { mode: 'mutating'; action: ProposalMutationAction }
  | { mode: 'retryPending'; action: ProposalMutationAction }

const retryLabels = {
  proposal_apply: 'Retry apply',
  proposal_create: 'Retry creation',
  proposal_dismiss: 'Retry dismissal',
} as const

function hasEdits(view: ReviewView) {
  switch (view.mode) {
    case 'browsing':
      return false
    case 'creating':
      return view.summary !== '' || view.content !== view.initialContent
    case 'reviewing':
      return view.reviewed !== view.proposal.content || view.reason !== ''
  }
}

/** Reflects a committed mutation locally, so a failed follow-up read cannot offer it again. */
function settleView(view: ReviewView, action: ProposalMutationAction, outcome: ProposalMetadata): ReviewView {
  if (view.mode !== 'reviewing' || action.type === 'proposal_create') return { mode: 'browsing' }
  const content = action.type === 'proposal_apply' ? action.content : view.proposal.content
  return {
    ...view,
    proposal: { ...view.proposal, ...outcome, content },
    reviewed: content,
    reason: '',
    changed: false,
  }
}

/** Refreshes the first page and keeps the pages the user already loaded after it. */
function mergeFirstPage(loaded: ProposalPage | null, first: ProposalPage): ProposalPage {
  if (!loaded || first.next_offset === null) return first
  const refreshed = new Set(first.items.map((item) => item.proposal_id))
  const later = loaded.items.filter((item) => !refreshed.has(item.proposal_id))
  if (loaded.items.length <= first.items.length || later.length === 0) return first
  const items = [...first.items, ...later]
  return { items, next_offset: loaded.next_offset === null ? null : items.length }
}

export function ProposalReview({
  app,
  workspace,
  active,
  initialContent,
  dirtyDocument,
  onApplied,
  onClose,
  onUnsavedChange,
  initialProposalId,
}: {
  app: App
  workspace: Workspace
  active: boolean
  initialContent: string
  dirtyDocument: boolean
  onApplied: () => Promise<void>
  onClose: () => void
  onUnsavedChange: (dirty: boolean) => void
  initialProposalId?: string | null
}) {
  const [page, setPage] = useState<ProposalPage | null>(null)
  const [view, setView] = useState<ReviewView>({ mode: 'browsing' })
  const [mutation, setMutation] = useState<Mutation>({ mode: 'settled' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [refreshError, setRefreshError] = useState('')
  const [dark, setDark] = useState(() => getComputedStyle(document.documentElement).colorScheme === 'dark')
  const generation = useRef(0)
  const observedRefresh = useRef<string | null>(null)
  const handledInitialProposal = useRef<string | null>(null)
  const selected = view.mode === 'reviewing' ? view.proposal : null
  const attempt = mutation.mode === 'settled' ? null : mutation.action
  const localDirty = attempt !== null || hasEdits(view)

  useEffect(() => {
    onUnsavedChange(localDirty)
  }, [localDirty, onUnsavedChange])
  useEffect(() => {
    const observer = new MutationObserver(() =>
      setDark(getComputedStyle(document.documentElement).colorScheme === 'dark'),
    )
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  async function request(action: ProposalAction) {
    return callAppTool(app, action)
  }

  async function run(operation: () => Promise<void>) {
    generation.current += 1
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The change failed.')
    } finally {
      setBusy(false)
    }
  }

  async function list(offset = 0) {
    const next = proposalPageSchema.parse(
      await request({ type: 'proposal_list', workspace_id: workspace.workspace_id, offset, limit: 10 }),
    )
    setPage((previous) => {
      if (offset === 0 || !previous) return next
      const loaded = new Set(previous.items.map((item) => item.proposal_id))
      return {
        items: [...previous.items, ...next.items.filter((item) => !loaded.has(item.proposal_id))],
        next_offset: next.next_offset,
      }
    })
    setRefreshError('')
  }

  const readSnapshot = useEffectEvent(async () => {
    const first = proposalPageSchema.parse(
      await request({ type: 'proposal_list', workspace_id: workspace.workspace_id, offset: 0, limit: 10 }),
    )
    const current = selected
      ? proposalPassageSchema.parse(
          await request({
            type: 'proposal_read',
            workspace_id: workspace.workspace_id,
            proposal_id: selected.proposal_id,
            offset: 0,
            length: 1,
          }),
        )
      : null
    return { first, current }
  })
  /** Opens a requested proposal once. Later refreshes leave the user's own choice and edits alone. */
  const openInitialProposal = useEffectEvent(() => {
    if (!initialProposalId || handledInitialProposal.current === initialProposalId) return
    handledInitialProposal.current = initialProposalId
    if (view.mode === 'creating' || localDirty || selected?.proposal_id === initialProposalId) return
    void run(() => load(initialProposalId))
  })
  const refreshKey = `${workspace.proposal_version}:${initialProposalId ?? ''}`
  /** A refresh interrupted by a user action is not observed, so it runs again when the action ends. */
  useEffect(() => {
    if (!active) {
      observedRefresh.current = null
      handledInitialProposal.current = null
      return
    }
    if (busy || observedRefresh.current === refreshKey) return
    observedRefresh.current = refreshKey
    let cancelled = false
    let settled = false
    void readSnapshot()
      .then(({ first, current }) => {
        if (cancelled) return
        settled = true
        setPage((previous) => mergeFirstPage(previous, first))
        setView((previous) =>
          current &&
          previous.mode === 'reviewing' &&
          previous.proposal.proposal_id === current.proposal_id &&
          (previous.proposal.status !== current.status ||
            previous.proposal.applied_revision_id !== current.applied_revision_id)
            ? { ...previous, changed: true }
            : previous,
        )
        setRefreshError('')
        openInitialProposal()
      })
      .catch((failure) => {
        if (cancelled) return
        settled = true
        setRefreshError(
          failure instanceof Error ? failure.message : 'Suggested edits could not be refreshed.',
        )
        openInitialProposal()
      })
    return () => {
      cancelled = true
      if (!settled) observedRefresh.current = null
    }
  }, [active, busy, refreshKey])

  async function load(proposalId: string, contentKind: 'proposed' | 'applied' = 'proposed') {
    const currentGeneration = generation.current
    let offset = 0
    let content = ''
    let proposal: Proposal
    do {
      proposal = proposalPassageSchema.parse(
        await request({
          type: 'proposal_read',
          workspace_id: workspace.workspace_id,
          proposal_id: proposalId,
          offset,
          length: 32000,
          content_kind: contentKind,
          include_evidence: true,
        }),
      )
      content += proposal.content
      if (proposal.next_offset === null) break
      if (proposal.next_offset <= offset) throw new Error('The suggested edit could not be read completely.')
      offset = proposal.next_offset
    } while (proposal.next_offset !== null)
    if (proposal.status === 'applied' && contentKind !== 'applied') {
      await load(proposalId, 'applied')
      return
    }
    let base = ''
    offset = 0
    while (true) {
      const part = revisionPassageSchema.parse(
        await request({
          type: 'revision_read',
          workspace_id: workspace.workspace_id,
          document_id: workspace.document.document_id,
          revision_id: proposal.expected_revision_id,
          offset,
          length: 32000,
        }),
      )
      if (part.revision_id !== proposal.expected_revision_id)
        throw new Error('The original version could not be read.')
      base += part.content
      if (part.next_offset === null) break
      if (part.next_offset <= offset) throw new Error('The original version could not be read completely.')
      offset = part.next_offset
    }
    if (generation.current !== currentGeneration) return
    setView({
      mode: 'reviewing',
      proposal: { ...proposal, content },
      original: base,
      reviewed: content,
      reason: '',
      changed: false,
    })
  }

  async function mutate(action: ProposalMutationAction) {
    setMutation({ mode: 'mutating', action })
    let outcome: ProposalMetadata
    try {
      outcome = proposalMetadataSchema.parse(await request(action))
    } catch (failure) {
      const rejected = failure instanceof ReviewError && failure.outcome === 'rejected'
      setMutation(rejected ? { mode: 'settled' } : { mode: 'retryPending', action })
      throw failure
    }
    setMutation({ mode: 'settled' })
    setView((previous) => settleView(previous, action, outcome))
    if (action.type === 'proposal_apply') await onApplied()
    try {
      await load(outcome.proposal_id, action.type === 'proposal_apply' ? 'applied' : 'proposed')
      await list()
    } catch (failure) {
      setRefreshError(failure instanceof Error ? failure.message : 'Suggested edits could not be refreshed.')
    }
  }

  function editCreation(edit: { summary: string } | { content: string }) {
    setView((previous) => (previous.mode === 'creating' ? { ...previous, ...edit } : previous))
  }

  function editReview(
    edit: { reviewed: string } | { reason: string } | { reviewed: string; reason: string },
  ) {
    setView((previous) => (previous.mode === 'reviewing' ? { ...previous, ...edit } : previous))
  }

  function newProposal() {
    generation.current += 1
    setView({
      mode: 'creating',
      summary: '',
      content: initialContent,
      initialContent,
      baseRevisionId: workspace.document.current_revision_id,
    })
    setError('')
  }

  /** Stops retrying an unconfirmed change. Edits stay, and a refresh reports the change if it was recorded. */
  function abandonRetry() {
    setMutation({ mode: 'settled' })
    setError('')
  }

  const stale = selected !== null && selected.expected_revision_id !== workspace.document.current_revision_id
  const editable =
    view.mode === 'reviewing' &&
    view.proposal.status === 'pending' &&
    !stale &&
    !view.changed &&
    workspace.can_update

  const hasSources =
    selected !== null &&
    (selected.evidence_status !== 'not_recorded' ||
      Boolean(selected.evidence || selected.citations?.length || selected.sources_retrieved?.length))

  return (
    <section className="mcp-proposal-review" aria-label="Review suggested edits" hidden={!active}>
      <header className="mcp-review-toolbar">
        <h2>Suggested edits</h2>
        <div className="mcp-controls">
          <button
            className="secondary-action"
            disabled={busy || localDirty || !workspace.can_update}
            onClick={newProposal}
          >
            New suggested edit
          </button>
          <button
            className="secondary-action"
            aria-label="Refresh suggested edits"
            disabled={busy}
            onClick={() => void run(() => list())}
          >
            Refresh
          </button>
          <button className="secondary-action" disabled={busy || localDirty} onClick={onClose}>
            Close review
          </button>
        </div>
      </header>
      {(error || refreshError) && (
        <StateMessage
          compact
          kind="error"
          title={error ? 'Change failed' : 'Could not refresh suggested edits'}
          description={error || refreshError}
        />
      )}
      {mutation.mode === 'retryPending' && (
        <StateMessage
          compact
          kind="error"
          title="Change not confirmed"
          description="Sangam may have saved it. Retrying cannot save it twice. Stopping does not undo it."
          action={
            <div className="mcp-controls">
              <button
                className="secondary-action"
                disabled={busy}
                onClick={() => void run(() => mutate(mutation.action))}
              >
                {retryLabels[mutation.action.type]}
              </button>
              <button className="secondary-action" disabled={busy} onClick={abandonRetry}>
                Stop retrying
              </button>
            </div>
          }
        />
      )}
      <div className="mcp-review-body">
        <nav className="mcp-review-list" aria-label="Suggested edits">
          {!page && <StateMessage compact kind="loading" title="Loading suggested edits" />}
          {page?.items.length === 0 && <StateMessage compact kind="empty" title="No suggested edits" />}
          {page?.items.map((proposal) => (
            <button
              className="secondary-action"
              key={proposal.proposal_id}
              disabled={busy || localDirty}
              aria-current={selected?.proposal_id === proposal.proposal_id ? 'true' : undefined}
              onClick={() =>
                void run(() =>
                  load(proposal.proposal_id, proposal.status === 'applied' ? 'applied' : 'proposed'),
                )
              }
            >
              <span>{proposal.summary ?? 'Suggested edit'}</span>
              {proposal.status !== 'pending' && (
                <span className="scope-badge">{readable(proposal.status)}</span>
              )}
            </button>
          ))}
          {page?.next_offset !== null && page?.next_offset !== undefined && (
            <button
              className="secondary-action"
              disabled={busy}
              onClick={() => void run(() => list(page.next_offset ?? 0))}
            >
              More suggested edits
            </button>
          )}
        </nav>
        <div className="mcp-review-content">
          {view.mode === 'creating' ? (
            <div role="form" aria-label="New suggested edit">
              <label className="mcp-review-field">
                Summary
                <input
                  value={view.summary}
                  maxLength={500}
                  required
                  disabled={busy || attempt !== null}
                  onChange={(event) => editCreation({ summary: event.target.value })}
                />
              </label>
              <label className="mcp-review-field">
                Suggested content
                <textarea
                  aria-label="Suggested content"
                  value={view.content}
                  disabled={busy || attempt !== null}
                  onChange={(event) => editCreation({ content: event.target.value })}
                />
              </label>
              <div className="mcp-controls">
                <button
                  className="primary-button"
                  disabled={busy || attempt !== null || !workspace.can_update || !view.summary.trim()}
                  type="button"
                  onClick={() =>
                    void run(() =>
                      mutate({
                        type: 'proposal_create',
                        workspace_id: workspace.workspace_id,
                        document_id: workspace.document.document_id,
                        expected_revision_id: view.baseRevisionId,
                        summary: view.summary,
                        content: view.content,
                        operation_key: crypto.randomUUID(),
                      }),
                    )
                  }
                >
                  Create suggested edit
                </button>
                <button
                  className="secondary-action"
                  disabled={busy || attempt !== null}
                  type="button"
                  onClick={() => setView({ mode: 'browsing' })}
                >
                  Discard changes
                </button>
              </div>
            </div>
          ) : view.mode === 'reviewing' ? (
            <>
              <h3>{view.proposal.summary ?? 'Suggested edit'}</h3>
              {view.changed && (
                <StateMessage
                  compact
                  kind="error"
                  title="This suggested edit changed while you were reviewing"
                  description="Your changes are kept until you reload it."
                  action={
                    <button
                      className="secondary-action"
                      disabled={busy || attempt !== null}
                      onClick={() => void run(() => load(view.proposal.proposal_id))}
                    >
                      {localDirty ? 'Discard changes and reload' : 'Reload suggested edit'}
                    </button>
                  }
                />
              )}
              {view.proposal.status === 'applied' && (
                <StateMessage compact kind="success" title="Suggested edit applied" />
              )}
              {view.proposal.status === 'dismissed' && (
                <StateMessage compact kind="empty" title="Suggested edit dismissed" />
              )}
              {view.proposal.rationale && <p>{view.proposal.rationale}</p>}
              {stale && view.proposal.status !== 'applied' && (
                <StateMessage
                  compact
                  kind="error"
                  title="Document changed"
                  description="This suggested edit was made for an older version. Create a new one for the current document."
                />
              )}
              {dirtyDocument && view.proposal.status === 'pending' && (
                <StateMessage
                  compact
                  kind="error"
                  title="This document has an unsaved draft"
                  description="Save or discard it before applying the suggested edit."
                />
              )}
              <RevisionComparison
                original={view.original}
                modified={view.reviewed}
                mode={dark ? 'dark' : 'light'}
              />
              {(view.proposal.status === 'pending' || view.reviewed !== view.proposal.content) && (
                <label className="mcp-review-field">
                  Reviewed wording
                  <textarea
                    aria-label="Reviewed wording"
                    value={view.reviewed}
                    disabled={busy || attempt !== null || !editable}
                    onChange={(event) => editReview({ reviewed: event.target.value })}
                  />
                </label>
              )}
              {hasSources && (
                <details>
                  <summary>Sources</summary>
                  {view.proposal.evidence && (
                    <blockquote>
                      {view.proposal.evidence.selected_text}
                      {view.proposal.evidence.pdf_page_number && (
                        <p>Page {view.proposal.evidence.pdf_page_number}</p>
                      )}
                    </blockquote>
                  )}
                  {view.proposal.evidence_status === 'unavailable' && <p>Some sources are unavailable.</p>}
                  {view.proposal.citations?.map((citation, index) => (
                    <blockquote key={`${citation.document_id}-${index}`}>
                      {citation.available ? citation.snippet : 'Source unavailable'}
                    </blockquote>
                  ))}
                  {view.proposal.sources_retrieved?.map((source, index) => (
                    <p key={`${source.document_id}-${index}`}>{source.title}</p>
                  ))}
                  {view.proposal.sources_retrieved_truncated && <p>Some sources are not shown.</p>}
                </details>
              )}
              {(view.proposal.status === 'pending' || view.proposal.status === 'stale') && (
                <>
                  <label className="mcp-review-field">
                    Dismissal reason
                    <input
                      value={view.reason}
                      maxLength={500}
                      disabled={busy || attempt !== null || view.changed}
                      onChange={(event) => editReview({ reason: event.target.value })}
                    />
                  </label>
                  <div className="mcp-controls">
                    <button
                      className="primary-button"
                      disabled={busy || attempt !== null || !editable || dirtyDocument}
                      onClick={() =>
                        void run(() =>
                          mutate({
                            type: 'proposal_apply',
                            workspace_id: workspace.workspace_id,
                            proposal_id: view.proposal.proposal_id,
                            expected_revision_id: view.proposal.expected_revision_id,
                            content: view.reviewed,
                            operation_key: crypto.randomUUID(),
                          }),
                        )
                      }
                    >
                      Apply suggested edit
                    </button>
                    <button
                      className="secondary-action"
                      disabled={busy || attempt !== null}
                      onClick={() =>
                        void run(() =>
                          mutate({
                            type: 'proposal_dismiss',
                            workspace_id: workspace.workspace_id,
                            proposal_id: view.proposal.proposal_id,
                            reason: view.reason,
                            operation_key: crypto.randomUUID(),
                          }),
                        )
                      }
                    >
                      Dismiss suggested edit
                    </button>
                  </div>
                </>
              )}
            </>
          ) : (
            Boolean(page?.items.length) && (
              <StateMessage compact kind="empty" title="Select a suggested edit" />
            )
          )}
          {view.mode === 'reviewing' && localDirty && !attempt && (
            <button
              className="secondary-action"
              disabled={busy}
              onClick={() => editReview({ reviewed: view.proposal.content, reason: '' })}
            >
              Discard changes
            </button>
          )}
        </div>
      </div>
    </section>
  )
}
