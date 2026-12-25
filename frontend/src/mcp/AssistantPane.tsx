import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { App } from '@modelcontextprotocol/ext-apps'
import { StateMessage } from '../components/ui/StateMessage'
import {
  assistantResultSchema,
  conversationPageSchema,
  type AssistantResult,
  type AssistantSelection,
  type AssistantSubmitAction,
  type ConversationPage,
  type Workspace,
} from './contracts'
import { mergeLatestMessages } from './conversation-history'
import { AppActionError, callAppTool } from './tool-client'

const statuses = {
  running: 'Assistant is working',
  completed: 'Assistant turn completed',
  needs_review: 'Review required',
  failed: 'Assistant request failed',
  cancelled: 'Assistant request cancelled',
  interrupted: 'Assistant request interrupted',
  result_expired: 'Assistant answer expired',
} as const

/** A submission keeps its exact arguments until the server confirms or rejects it, or the user abandons it. */
type Submission =
  | { phase: 'drafting' }
  | { phase: 'submitting'; action: AssistantSubmitAction }
  | { phase: 'unconfirmedAttempt'; action: AssistantSubmitAction }
type AssistantPhase = 'idle' | 'loading' | 'submitting' | 'unconfirmedAttempt' | 'running' | 'terminal'

function assistantPhase(
  submission: Submission,
  result: AssistantResult | null,
  knownKey: string | null,
): AssistantPhase {
  if (submission.phase !== 'drafting') return submission.phase
  if (knownKey !== null && result?.request_key !== knownKey) return 'loading'
  if (result === null) return 'idle'
  return result.status === 'running' ? 'running' : 'terminal'
}

export function AssistantPane({
  app,
  workspace,
  active,
  selection,
  dirtyDocument,
  onAccepted,
  onReview,
  onClose,
  onUnsavedChange,
}: {
  app: App
  workspace: Workspace
  active: boolean
  selection: AssistantSelection
  dirtyDocument: boolean
  onAccepted: () => Promise<void>
  onReview: (proposal: AssistantResult['proposals'][number]) => Promise<void>
  onClose: () => void
  onUnsavedChange: (dirty: boolean) => void
}) {
  const [message, setMessage] = useState('')
  const [context, setContext] = useState<'active' | 'selection' | 'tabs'>('active')
  const [submission, setSubmission] = useState<Submission>({ phase: 'drafting' })
  const [requestKey, setRequestKey] = useState<string | null>(null)
  const [result, setResult] = useState<AssistantResult | null>(null)
  const [history, setHistory] = useState<ConversationPage | null>(null)
  const [newConversation, setNewConversation] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [refreshError, setRefreshError] = useState('')
  const generation = useRef(0)
  const reading = useRef(false)
  const pendingRefresh = useRef(false)
  const composer = useRef<HTMLTextAreaElement>(null)
  const attempt = submission.phase === 'drafting' ? null : submission.action
  const knownKey = requestKey ?? (newConversation ? null : workspace.assistant_request_key)
  const phase = assistantPhase(submission, result, knownKey)
  const selectionUnavailable =
    dirtyDocument || !selection.text || !selection.revision_id || selection.text.length > 20_000
  if (context === 'selection' && selectionUnavailable && !attempt) setContext('active')
  const localDirty = message !== '' || attempt !== null
  useEffect(() => {
    onUnsavedChange(localDirty)
  }, [localDirty, onUnsavedChange])
  useEffect(() => {
    if (active) composer.current?.focus()
  }, [active])

  const readSnapshot = useEffectEvent(async () => {
    const forced = pendingRefresh.current
    if (!active || busy || reading.current || !knownKey) return null
    if (!forced && result?.request_key === knownKey && result.status !== 'running') return null
    reading.current = true
    pendingRefresh.current = false
    try {
      const next = assistantResultSchema.parse(
        await callAppTool(app, {
          type: 'assistant_get',
          workspace_id: workspace.workspace_id,
          request_key: knownKey,
          length: 4000,
        }),
      )
      return { result: next, messages: next.run_id === null ? null : await latestMessages(next) }
    } finally {
      reading.current = false
    }
  })
  const observedRequest = useEffectEvent(() => knownKey)
  useEffect(() => {
    /**
     * A read is dropped only when a user action or another request supersedes it. A forced refresh
     * stays pending until a read that started after it has been applied.
     */
    const refresh = () => {
      const observed = generation.current
      const key = observedRequest()
      const forced = pendingRefresh.current
      const superseded = () => {
        const stale = observed !== generation.current || key !== observedRequest()
        if (stale && forced) pendingRefresh.current = true
        return stale
      }
      void readSnapshot()
        .then((next) => {
          if (!next || superseded()) return
          setResult(next.result)
          const messages = next.messages
          if (messages) setHistory((previous) => mergeLatestMessages(previous, messages))
          setRefreshError('')
        })
        .catch((failure) => {
          if (superseded()) return
          if (forced) pendingRefresh.current = true
          if (
            failure instanceof AppActionError &&
            ['forbidden', 'authentication_required', 'not_found'].includes(failure.code)
          ) {
            setResult(null)
            setHistory(null)
          }
          setRefreshError(failure instanceof Error ? failure.message : 'Assistant refresh failed.')
        })
    }
    pendingRefresh.current = true
    refresh()
    const timer = window.setInterval(refresh, 1000)
    return () => window.clearInterval(timer)
  }, [active, knownKey, workspace.assistant_status])

  async function latestMessages(accepted: AssistantResult) {
    const page = conversationPageSchema.parse(
      await callAppTool(app, {
        type: 'assistant_messages',
        workspace_id: workspace.workspace_id,
        conversation_id: accepted.conversation_id,
        order: 'desc',
        limit: 10,
      }),
    )
    return { ...page, items: [...page.items].reverse() }
  }

  /** Runs a user action. A new generation keeps background reads that started earlier from overwriting it. */
  async function run(action: () => Promise<void>) {
    generation.current += 1
    setBusy(true)
    setError('')
    setRefreshError('')
    try {
      await action()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Assistant action failed.')
    } finally {
      setBusy(false)
    }
  }

  async function submit() {
    const action =
      attempt ??
      ({
        type: 'assistant_submit',
        workspace_id: workspace.workspace_id,
        request_key: crypto.randomUUID(),
        message: message.trim(),
        document_id: workspace.document.document_id,
        revision_id:
          context === 'selection' && selection.revision_id
            ? selection.revision_id
            : workspace.document.current_revision_id,
        conversation_id: newConversation ? null : (result?.conversation_id ?? null),
        selection_text: context === 'selection' ? selection.text : '',
        pdf_page_number:
          context === 'selection'
            ? selection.pdf_page_number
            : workspace.location.kind === 'pdf'
              ? workspace.location.page_number
              : null,
        context_documents:
          context === 'tabs'
            ? workspace.layout.tabs
                .filter((tab) => tab.document_id !== workspace.document.document_id)
                .map((tab) => ({ document_id: tab.document_id, revision_id: tab.current_revision_id }))
            : [],
        wait_seconds: 0,
      } satisfies AssistantSubmitAction)
    setSubmission({ phase: 'submitting', action })
    let accepted: AssistantResult
    try {
      accepted = attempt ? await recoverSubmission(action) : await sendSubmission(action)
    } catch (failure) {
      const rejected = failure instanceof AppActionError && failure.outcome === 'rejected'
      setSubmission(rejected ? { phase: 'drafting' } : { phase: 'unconfirmedAttempt', action })
      throw failure
    }
    setRequestKey(accepted.request_key)
    setResult(accepted)
    setNewConversation(false)
    setMessage('')
    setSubmission({ phase: 'drafting' })
    onUnsavedChange(false)
    if (accepted.run_id !== null) {
      const messages = await latestMessages(accepted)
      setHistory((previous) => mergeLatestMessages(previous, messages))
    }
    await onAccepted()
  }

  async function sendSubmission(action: AssistantSubmitAction) {
    return assistantResultSchema.parse(await callAppTool(app, action))
  }

  async function recoverSubmission(action: AssistantSubmitAction) {
    try {
      return assistantResultSchema.parse(
        await callAppTool(app, {
          type: 'assistant_get',
          workspace_id: workspace.workspace_id,
          request_key: action.request_key,
        }),
      )
    } catch (failure) {
      if (!(failure instanceof AppActionError) || failure.code !== 'not_found') throw failure
      return sendSubmission(action)
    }
  }

  /** Stops retrying without claiming the request was cancelled. The message stays available to edit. */
  function abandonSubmission() {
    generation.current += 1
    setSubmission({ phase: 'drafting' })
    if (!newConversation) setRequestKey(null)
    setError('')
  }

  async function olderMessages() {
    if (!history?.next_cursor) return
    const older = conversationPageSchema.parse(
      await callAppTool(app, {
        type: 'assistant_messages',
        workspace_id: workspace.workspace_id,
        conversation_id: history.conversation_id,
        order: 'desc',
        cursor: history.next_cursor,
        limit: 10,
      }),
    )
    setHistory({ ...older, items: [...older.items].reverse().concat(history.items) })
  }

  async function continueMessage(item: ConversationPage['items'][number]) {
    if (!history || item.next_offset === null) return
    const page = conversationPageSchema.parse(
      await callAppTool(app, {
        type: 'assistant_messages',
        workspace_id: workspace.workspace_id,
        conversation_id: history.conversation_id,
        item_id: item.item_id,
        offset: item.next_offset,
      }),
    )
    const part = page.items[0]
    if (!part || part.offset !== item.next_offset)
      throw new Error('The message passage did not match its continuation.')
    setHistory({
      ...history,
      items: history.items.map((current) =>
        current.item_id === item.item_id
          ? { ...current, text: current.text + part.text, next_offset: part.next_offset }
          : current,
      ),
    })
  }

  const includedRevision =
    attempt?.revision_id ??
    (context === 'selection' && selection.revision_id
      ? selection.revision_id
      : workspace.document.current_revision_id)
  const includedSources =
    attempt?.context_documents ??
    (context === 'tabs'
      ? workspace.layout.tabs
          .filter((tab) => tab.document_id !== workspace.document.document_id)
          .map((tab) => ({ document_id: tab.document_id, revision_id: tab.current_revision_id }))
      : [])
  const canSend =
    workspace.can_infer && (phase === 'idle' || phase === 'terminal') && !busy && message.trim() !== ''

  return (
    <section className="mcp-assistant" aria-label="Sangam assistant" hidden={!active}>
      <header className="mcp-review-toolbar">
        <h2>Sangam assistant</h2>
        <div className="mcp-controls">
          <button
            className="secondary-action"
            disabled={busy || localDirty || (phase !== 'idle' && phase !== 'terminal')}
            onClick={() => {
              generation.current += 1
              setNewConversation(true)
              setRequestKey(null)
              setResult(null)
              setHistory(null)
              setError('')
              setRefreshError('')
            }}
          >
            New conversation
          </button>
          <button className="secondary-action" disabled={busy || localDirty} onClick={onClose}>
            Close assistant
          </button>
        </div>
      </header>
      <div className="mcp-action-content">
        {(error || refreshError) && (
          <StateMessage
            compact
            kind="error"
            title={error ? 'Assistant action failed' : 'Assistant refresh failed'}
            description={error || refreshError}
          />
        )}
        {workspace.assistant_unavailable && (
          <StateMessage
            compact
            kind="error"
            title="Previous assistant context is unavailable"
            description="Current permissions do not cover every source in that conversation."
          />
        )}
        {phase === 'submitting' && <StateMessage compact kind="loading" title="Submitting request" />}
        {phase === 'unconfirmedAttempt' && (
          <StateMessage
            compact
            kind="error"
            title="Submission not confirmed"
            description="Sangam may already have accepted this request. Retry checks first, so it cannot be sent twice. Discarding stops the retry but does not cancel an accepted request."
          />
        )}
        {result && !attempt && (
          <div
            className="mcp-turn-status"
            data-status={result.status}
            role={
              phase === 'running' || result.status === 'completed' || result.status === 'needs_review'
                ? 'status'
                : 'alert'
            }
          >
            <span className="mcp-turn-dot" aria-hidden="true" />
            <div className="mcp-turn-copy">
              <strong>{statuses[result.status]}</strong>
              {result.error && <p>{result.error}</p>}
            </div>
            {phase === 'running' && (
              <button
                className="secondary-action"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    if (!result) return
                    const cancelled = assistantResultSchema.parse(
                      await callAppTool(app, {
                        type: 'assistant_cancel',
                        workspace_id: workspace.workspace_id,
                        request_key: result.request_key,
                      }),
                    )
                    setResult(cancelled)
                    await onAccepted()
                  })
                }
              >
                Cancel request
              </button>
            )}
          </div>
        )}
        {history && (
          <div className="mcp-assistant-messages" aria-label="Conversation messages">
            {history.next_cursor && (
              <button className="secondary-action" disabled={busy} onClick={() => void run(olderMessages)}>
                Older messages
              </button>
            )}
            {history.items.map((item) => (
              <article
                className="mcp-assistant-message"
                key={item.item_id}
                aria-label={item.role === 'user' ? 'Your message' : 'Sangam response'}
              >
                <strong>{item.role === 'user' ? 'You' : 'Sangam'}</strong>
                <div className="mcp-message-text">{item.text}</div>
                {item.next_offset !== null && (
                  <button
                    className="secondary-action"
                    disabled={busy}
                    onClick={() => void run(() => continueMessage(item))}
                  >
                    Read more of this message
                  </button>
                )}
              </article>
            ))}
          </div>
        )}
        {result?.proposals.map((proposal) => (
          <div className="mcp-assistant-artifact" key={proposal.proposal_id}>
            <span className="scope-badge">{proposal.status}</span>
            <button
              className="secondary-action"
              disabled={busy || localDirty}
              onClick={() => void run(() => onReview(proposal))}
            >
              Review {proposal.summary ?? `proposal ${proposal.proposal_id}`}
            </button>
          </div>
        ))}
        {result?.effects.map((effect) => (
          <div className="mcp-assistant-artifact" key={effect.effect_id}>
            <span>{effect.capability_id}</span>
            <span className="scope-badge">{effect.status}</span>
            <span className="mcp-review-reference">
              {effect.revision_id ?? effect.resource_id ?? effect.effect_id}
            </span>
          </div>
        ))}
        {result?.artifacts_truncated && (
          <StateMessage compact kind="empty" title="More artifacts are available in Sangam" />
        )}
        <div className="mcp-assistant-composer" role="form" aria-label="Ask Sangam">
          <label className="mcp-review-field">
            Assistant context
            <select
              aria-label="Assistant context"
              value={context}
              disabled={busy || attempt !== null}
              onChange={(event) => {
                const value = event.target.value
                if (value === 'active' || value === 'selection' || value === 'tabs') setContext(value)
              }}
            >
              <option value="active">Saved active document</option>
              <option value="selection" disabled={selectionUnavailable}>
                Selected saved passage
              </option>
              <option value="tabs">Saved revisions of open tabs</option>
            </select>
          </label>
          <div className="mcp-assistant-context" role="region" aria-label="Included context">
            <span>{workspace.document.title}</span>
            <span className="mcp-review-reference">{includedRevision}</span>
            {includedSources.map((source) => (
              <div key={source.document_id}>
                {workspace.layout.tabs.find((tab) => tab.document_id === source.document_id)?.title ??
                  source.document_id}
                <span className="mcp-review-reference"> {source.revision_id}</span>
              </div>
            ))}
            {context === 'selection' && <blockquote>{attempt?.selection_text ?? selection.text}</blockquote>}
            {attempt?.pdf_page_number ? (
              <span>Page {attempt.pdf_page_number}</span>
            ) : (
              workspace.location.kind === 'pdf' && <span>Page {workspace.location.page_number}</span>
            )}
          </div>
          {dirtyDocument && <p>Unsaved document edits are not included.</p>}
          {!workspace.can_infer && (
            <StateMessage
              compact
              kind="empty"
              title="Sending requires inference permission"
              description="Existing results remain readable with their source permissions."
            />
          )}
          <label className="mcp-review-field">
            Message to Sangam
            <textarea
              aria-label="Message to Sangam"
              ref={composer}
              value={message}
              maxLength={16000}
              disabled={busy || attempt !== null}
              onChange={(event) => setMessage(event.target.value)}
            />
          </label>
          <div className="mcp-controls">
            {attempt ? (
              <>
                <button className="primary-button" disabled={busy} onClick={() => void run(submit)}>
                  Retry submission
                </button>
                <button className="secondary-action" disabled={busy} onClick={abandonSubmission}>
                  Discard unconfirmed submission
                </button>
              </>
            ) : (
              <button className="primary-button" disabled={!canSend} onClick={() => void run(submit)}>
                Send message
              </button>
            )}
            {message && !attempt && (
              <button className="secondary-action" disabled={busy} onClick={() => setMessage('')}>
                Discard message
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
