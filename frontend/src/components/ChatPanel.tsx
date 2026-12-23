import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import type { TypographyOption } from '@openai/chatkit'
import { ChatKit, useChatKit } from '@openai/chatkit-react'
import { FileText, History, Plus, Square, X } from 'lucide-react'
import {
  api,
  documentSchema,
  issuedPublicationSchema,
  type ChatEffect,
  type ChatRuntimeConfig,
  type Document,
  type IssuedPublication,
  type JsonPayload,
} from '../api'
import {
  announceCitationNavigation,
  citationHref,
  citationTargetFromData,
  historyCitationTargetFromData,
  linkedDocumentId,
  type CitationDataPayload,
  type CitationTarget,
} from '../citationNavigation'
import { themeMode, uiFonts, useTheme } from '../theme'
import { StateMessage } from './ui/StateMessage'
import { useChatKitScript } from './useChatKitScript'
import { ChatEffectTray, DurableEffectStatus } from './ChatEffectTray'
import { ChatInstructions } from './ChatInstructions'
import { shortId } from '../chatEffectCopy'
import { appliedChatEffectQueryKeys, chatProposalQueryKeys } from '../chatInvalidation'
import { queryKeys } from '../queryKeys'
import { planScreenChange, type ScreenRequest, type ScreenState } from '../screenControl'

import { CompletionRow } from './chat/CompletionRow'
import { PendingReviewCard, reviewViewFor, type PendingReview } from './chat/PendingReviewCard'
import { ProposalReviewList } from './chat/ProposalReview'
import { PublishedFromChat } from './chat/PublishedFromChat'
import {
  parsePublishConfirmation,
  PublishConfirmationCard,
  type PublishConfirmationInput,
  type PublishConfirmationRequest,
} from './chat/PublishConfirmation'

export {
  CompletionRow,
  DurableEffectStatus,
  parsePublishConfirmation,
  PublishConfirmationCard,
  shortId,
  type PublishConfirmationInput,
  type PublishConfirmationRequest,
}

const SELECTION_LIMIT = 20_000
const THREAD_STORAGE_KEY = 'sangam.chat-thread.workspace'

export function ChatPanel({
  document,
  selectedText,
  onDocumentUpdated,
  onClearContext,
  pdfPageNumber,
  annotationId,
  compact = false,
  initialPrompt,
  initialThreadId,
  initialSourceMessageId,
  projectId,
}: {
  document?: Document | null
  selectedText?: string
  onDocumentUpdated?: (document: Document, replaceContent?: boolean) => void
  onClearContext?: () => void
  pdfPageNumber?: number | null
  annotationId?: string | null
  compact?: boolean
  initialPrompt?: string
  initialThreadId?: string
  initialSourceMessageId?: string
  projectId?: string
}) {
  const activeDocument = document ?? null
  const activeSelectedText = selectedText ?? ''
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { preferences, updatePreferences } = useTheme()
  const threadStorageKey = THREAD_STORAGE_KEY
  const [threadId, setThreadId] = useState<string | null>(
    () => initialThreadId ?? localStorage.getItem(threadStorageKey),
  )
  const [chatEpoch, setChatEpoch] = useState(0)
  const [instructionsOverride, setInstructionsOverride] = useState('')
  const [review, setReview] = useState<PendingReview | null>(null)
  const [decisionError, setDecisionError] = useState(false)
  const [deciding, setDeciding] = useState(false)
  const [published, setPublished] = useState<IssuedPublication | null>(null)
  const [createdDocument, setCreatedDocument] = useState<Document | null>(null)
  const pendingEffect = review?.effect ?? null
  const [openedCitation, setOpenedCitation] = useState<CitationTarget | null>(null)
  const [resumingEffectId, setResumingEffectId] = useState<string | null>(null)
  const [resumeErrorIds, setResumeErrorIds] = useState<Set<string>>(() => new Set())
  const reviewResolver = useRef<((result: Record<string, JsonPayload>) => void) | null>(null)
  const [settledEffectIds, setSettledEffectIds] = useState<Set<string>>(() => new Set())
  const threadIdRef = useRef(threadId)
  const configQuery = useQuery({ queryKey: queryKeys.chat.config, queryFn: api.chatConfig })
  const autonomyModeRef = useRef(configQuery.data?.autonomy_mode ?? 'review')
  useEffect(() => {
    autonomyModeRef.current = configQuery.data?.autonomy_mode ?? 'review'
  }, [configQuery.data?.autonomy_mode])
  const script = useChatKitScript(configQuery.isSuccess)
  const proposalsQuery = useQuery({
    queryKey: queryKeys.chat.proposals(activeDocument?.document_id ?? null, threadId),
    queryFn: () => api.listChatProposals(activeDocument?.document_id, threadId ?? undefined),
    enabled: configQuery.isSuccess,
  })
  const effectsQuery = useQuery({
    queryKey: queryKeys.chat.effects(threadId),
    queryFn: () =>
      api.listChatEffects(threadId ?? undefined, [
        'pending_approval',
        'approved',
        'executing',
        'completed',
        'failed',
      ]),
    enabled: configQuery.isSuccess && Boolean(threadId),
  })
  const summaryQuery = useQuery({
    queryKey: queryKeys.chat.effectsSummary(threadId),
    queryFn: async () => {
      try {
        return await api.getChatEffectsSummary(threadId!)
      } catch {
        return undefined
      }
    },
    enabled: configQuery.isSuccess && Boolean(threadId),
  })
  const [historyCursor, setHistoryCursor] = useState<string | undefined>(undefined)
  const [historyEffects, setHistoryEffects] = useState<ChatEffect[]>([])
  const [hasMoreHistory, setHasMoreHistory] = useState(false)
  const [loadingHistory, setLoadingHistory] = useState(false)
  const [historyOpened, setHistoryOpened] = useState(false)
  const [dismissingEffectId, setDismissingEffectId] = useState<string | null>(null)
  const [clearingResolved, setClearingResolved] = useState(false)

  const [historyThreadId, setHistoryThreadId] = useState(threadId)
  if (historyThreadId !== threadId) {
    setHistoryThreadId(threadId)
    setHistoryEffects([])
    setHistoryCursor(undefined)
    setHasMoreHistory(false)
    setHistoryOpened(false)
  }

  const loadHistory = useCallback(
    async (reset = false) => {
      if (!threadId) return
      try {
        setLoadingHistory(true)
        const cursor = reset ? undefined : historyCursor
        const items = await api.listChatEffects(threadId, undefined, {
          view: 'history',
          limit: 20,
          cursor,
        })
        if (reset) {
          setHistoryEffects(items)
        } else {
          setHistoryEffects((prev) => [...prev, ...items])
        }
        const lastItem = items[items.length - 1]
        if (items.length === 20 && lastItem) {
          setHistoryCursor(lastItem.effect_id)
          setHasMoreHistory(true)
        } else {
          setHasMoreHistory(false)
        }
      } finally {
        setLoadingHistory(false)
      }
    },
    [threadId, historyCursor],
  )

  const dismissEffect = useCallback(
    async (effect: ChatEffect) => {
      try {
        setDismissingEffectId(effect.effect_id)
        await api.acknowledgeChatEffects([effect.effect_id])
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.chat.effects(threadId) }),
          queryClient.invalidateQueries({ queryKey: queryKeys.chat.effectsSummary(threadId) }),
        ])
      } finally {
        setDismissingEffectId(null)
      }
    },
    [queryClient, threadId],
  )

  const clearResolvedFailures = useCallback(async () => {
    const failedIds = (effectsQuery.data ?? [])
      .filter((e) => e.status === 'failed' && !e.acknowledged_at)
      .map((e) => e.effect_id)
    if (!failedIds.length) return
    try {
      setClearingResolved(true)
      await api.acknowledgeChatEffects(failedIds)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.chat.effects(threadId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.chat.effectsSummary(threadId) }),
      ])
    } finally {
      setClearingResolved(false)
    }
  }, [effectsQuery.data, queryClient, threadId])
  const removeEffectFromPendingCache = useCallback(
    (effectId: string) => {
      queryClient.setQueryData<ChatEffect[]>(queryKeys.chat.effects(threadId), (effects) =>
        effects?.filter((effect) => effect.effect_id !== effectId),
      )
    },
    [queryClient, threadId],
  )
  const refreshProposals = useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.chat.profileRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.chat.memoryRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.chat.task(threadId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.chat.profileApplied(threadId) }),
        ...chatProposalQueryKeys(activeDocument?.document_id ?? null, threadId).map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      ]),
    [activeDocument?.document_id, queryClient, threadId],
  )
  const showPendingEffect = useCallback((effect: ChatEffect) => {
    if (effect.status !== 'pending_approval') return false
    const view = reviewViewFor(effect)
    if (!view) return false
    if (view.kind === 'publish') setPublished(null)
    if (view.kind === 'create') setCreatedDocument(null)
    setDecisionError(false)
    setReview({ effect, view })
    return true
  }, [])
  const clearPendingReview = useCallback(
    (result: Record<string, JsonPayload> = { approved: false, status: 'cancelled' }) => {
      reviewResolver.current?.(result)
      reviewResolver.current = null
      setReview(null)
      setDecisionError(false)
      setDeciding(false)
    },
    [],
  )
  const discardThreadReviews = useCallback(
    (discardedThreadId: string | null) => {
      if (discardedThreadId) {
        const queryKey = queryKeys.chat.effects(discardedThreadId)
        const effects = queryClient.getQueryData<ChatEffect[]>(queryKey) ?? []
        const discardedIds = effects
          .filter((effect) => effect.status === 'pending_approval')
          .map((effect) => effect.effect_id)
        if (discardedIds.length > 0) {
          setSettledEffectIds((effectIds) => new Set([...effectIds, ...discardedIds]))
          queryClient.setQueryData<ChatEffect[]>(
            queryKey,
            effects.filter((effect) => effect.status !== 'pending_approval'),
          )
        }
      }
      clearPendingReview()
    },
    [clearPendingReview, queryClient],
  )
  /** A cached YOLO mode is confirmed with the server before the browser approves a publication. */
  const browserMayApprove = useCallback(
    async (effect: ChatEffect) => {
      if (autonomyModeRef.current !== 'workspace') return false
      if (effect.effect_class !== 'external') return true
      return queryClient
        .fetchQuery({ queryKey: queryKeys.chat.config, queryFn: api.chatConfig, staleTime: 0 })
        .then(
          (latest) => latest.autonomy_mode === 'workspace',
          () => false,
        )
    },
    [queryClient],
  )
  const requestEffectReview = useCallback(
    async (params: { effect_id?: string; argument_digest?: string }) => {
      const effectId = params.effect_id ?? ''
      const digest = params.argument_digest ?? ''
      if (!effectId || !digest) return { approved: false, error: 'Invalid effect review request' }
      const effect = await api.getChatEffect(effectId)
      if (effect.argument_digest !== digest) {
        return { approved: false, error: 'Effect review request no longer matches' }
      }
      if (effect.status === 'completed') return { ...effect.result, approved: true }
      if (effect.status === 'pending_approval' && (await browserMayApprove(effect))) {
        const decision = await api.decideChatEffect(effect, 'approve', 'YOLO autonomy mode')
        return decision.client_result
      }
      if (!showPendingEffect(effect)) return { approved: false, error: `Effect is ${effect.status}` }
      return new Promise<Record<string, JsonPayload>>((resolve) => {
        reviewResolver.current = resolve
      })
    },
    [browserMayApprove, showPendingEffect],
  )
  useEffect(
    () => () => {
      reviewResolver.current = null
    },
    [],
  )
  const pendingPageRef = useRef<{ path: string; answering: boolean } | null>(null)
  /** Appearance changes at once. A page opens after the answer, because it may close this chat. */
  const controlScreen = useCallback(
    (request: ScreenRequest) => {
      const page = `${window.location.pathname}${window.location.search}`
      const { change, result } = planScreenChange(request, preferences, page)
      if (change) updatePreferences(change.preferences)
      if (change?.openPath) pendingPageRef.current = { path: change.openPath, answering: false }
      return result
    },
    [preferences, updatePreferences],
  )
  const liveRef = useRef({
    documentId: activeDocument?.document_id ?? null,
    revisionId: activeDocument?.current_revision_id ?? null,
    pdfPageNumber: pdfPageNumber ?? null,
    annotationId: annotationId ?? null,
    projectId: projectId ?? null,
    instructionsOverride,
    clearInstructionsOverride: () => setInstructionsOverride(''),
    selectedText: activeSelectedText,
    refreshProposals,
    navigate,
    requestEffectReview,
    controlScreen,
    workspaceAgent: false,
  })
  useEffect(() => {
    liveRef.current = {
      documentId: activeDocument?.document_id ?? null,
      revisionId: activeDocument?.current_revision_id ?? null,
      pdfPageNumber: pdfPageNumber ?? null,
      annotationId: annotationId ?? null,
      projectId: projectId ?? null,
      instructionsOverride,
      clearInstructionsOverride: () => setInstructionsOverride(''),
      selectedText: activeSelectedText,
      refreshProposals,
      navigate,
      requestEffectReview,
      controlScreen,
      workspaceAgent: configQuery.data?.workspace_agent ?? false,
    }
  })
  useEffect(() => {
    const pending = effectsQuery.data?.find(
      (effect) => effect.status === 'pending_approval' && !settledEffectIds.has(effect.effect_id),
    )
    if (pendingEffect || !pending) return
    let active = true
    void browserMayApprove(pending).then(async (approve) => {
      if (!active) return
      if (!approve) {
        if (!settledEffectIds.has(pending.effect_id)) showPendingEffect(pending)
        return
      }
      await api.decideChatEffect(pending, 'approve', 'YOLO autonomy mode').catch(() => undefined)
      await queryClient.invalidateQueries({ queryKey: queryKeys.chat.effects(threadId) })
    })
    return () => {
      active = false
    }
  }, [
    browserMayApprove,
    effectsQuery.data,
    pendingEffect,
    queryClient,
    settledEffectIds,
    showPendingEffect,
    threadId,
  ])
  const handleThreadChange = useCallback(
    ({ threadId: nextThreadId }: { threadId: string | null }) => {
      const previousThreadId = threadIdRef.current
      if (previousThreadId !== nextThreadId) {
        discardThreadReviews(previousThreadId)
        if (previousThreadId) {
          void api
            .cancelChatRun(previousThreadId)
            .finally(() =>
              queryClient.invalidateQueries({ queryKey: queryKeys.chat.effects(previousThreadId) }),
            )
        }
      }
      threadIdRef.current = nextThreadId
      setThreadId(nextThreadId)
      if (nextThreadId) localStorage.setItem(threadStorageKey, nextThreadId)
      else localStorage.removeItem(threadStorageKey)
    },
    [discardThreadReviews, queryClient, threadStorageKey],
  )
  const handleResponseEnd = useCallback(() => {
    const { workspaceAgent, navigate: go, refreshProposals: refresh } = liveRef.current
    if (workspaceAgent) void queryClient.invalidateQueries()
    else void refresh()
    const page = pendingPageRef.current
    if (!page?.answering) return
    pendingPageRef.current = null
    void go({ href: page.path })
  }, [queryClient])
  const handleScreenResult = useCallback(() => {
    if (pendingPageRef.current) pendingPageRef.current.answering = true
  }, [])
  const handleCitationDeeplink = useCallback(
    ({ name, data }: { name: string; data?: CitationDataPayload }) => {
      if (name === 'conversation') {
        const source = historyCitationTargetFromData(data)
        if (source) {
          const params = new URLSearchParams({ thread: source.threadId, message: source.itemId })
          void liveRef.current.navigate({ href: `/chat?${params}` })
        }
        return
      }
      if (name !== 'document') return
      const target = citationTargetFromData(data)
      if (!target) return
      const open = (citation: CitationTarget) => {
        setOpenedCitation(citation)
        void liveRef.current.navigate({ href: citationHref(citation) }).then(() => {
          announceCitationNavigation(citation)
        })
      }
      if (!liveRef.current.workspaceAgent) return open(target)
      void queryClient
        .fetchQuery({ queryKey: queryKeys.documents.all, queryFn: api.listDocuments, staleTime: 60_000 })
        .then(
          (documents) => open({ ...target, documentId: linkedDocumentId(target.documentId, documents) }),
          () => open(target),
        )
    },
    [queryClient],
  )
  const resetChatSurface = useCallback(() => {
    const currentThreadId = threadIdRef.current
    if (currentThreadId) void api.cancelChatRun(currentThreadId)
    discardThreadReviews(currentThreadId)
    if (!initialThreadId) localStorage.removeItem(threadStorageKey)
    const recoveredThreadId = initialThreadId ?? null
    threadIdRef.current = recoveredThreadId
    setThreadId(recoveredThreadId)
    setChatEpoch((epoch) => epoch + 1)
  }, [discardThreadReviews, threadStorageKey, initialThreadId])
  const models = useMemo(
    () =>
      (configQuery.data?.available_models ?? []).map((model) => ({
        id: model.id,
        label: model.name,
        description: `${model.connection_name} · ${model.protocol === 'openai_responses' ? 'Responses' : 'Chat Completions'} · ${model.compatibility}`,
        default: model.id === configQuery.data?.default_model,
      })),
    [configQuery.data],
  )
  const chatTypography = useMemo(
    () => ({
      fontFamily: uiFonts.find((font) => font.id === preferences.uiFont)?.stack,
      baseSize: 14 as const,
    }),
    [preferences.uiFont],
  )
  const chatDensity = useMemo<'compact' | 'normal' | 'spacious'>(
    () =>
      preferences.uiDensity === 'compact'
        ? 'compact'
        : preferences.uiDensity === 'comfortable'
          ? 'spacious'
          : 'normal',
    [preferences.uiDensity],
  )
  const reconcileEffectAfterDecisionFailure = useCallback(
    async (effect: ChatEffect) => {
      try {
        const current = await api.getChatEffect(effect.effect_id)
        if (current.status === 'pending_approval') return false
        setSettledEffectIds((effectIds) => new Set(effectIds).add(effect.effect_id))
        const payload = {
          ...current.result,
          approved: current.status === 'completed',
          status: current.status,
          failure:
            current.failure ??
            (current.status === 'failed'
              ? {
                  code: 'effect_failed',
                  message: 'The effect could not be completed.',
                  retry_safe: false,
                }
              : null),
        } satisfies Record<string, JsonPayload>
        clearPendingReview(payload)
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.chat.effects(current.thread_id) }),
          queryClient.invalidateQueries({ queryKey: queryKeys.chat.effectsSummary(current.thread_id) }),
        ])
        return true
      } catch {
        return false
      }
    },
    [clearPendingReview, queryClient],
  )
  const announceApplied = useCallback(
    async (effect: ChatEffect, result: Record<string, JsonPayload>) => {
      if (effect.capability_id === 'create_document') {
        setCreatedDocument(documentSchema.parse(result))
        await queryClient.invalidateQueries({ queryKey: queryKeys.documents.root })
        return
      }
      if (effect.capability_id === 'publish_document') {
        setPublished(issuedPublicationSchema.parse(result))
      } else if (effect.capability_id === 'update_publication') {
        const issued = issuedPublicationSchema.safeParse(result)
        if (issued.success && issued.data.token) setPublished(issued.data)
      }
      await Promise.all(
        appliedChatEffectQueryKeys().map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      )
    },
    [queryClient],
  )
  const decide = async (verdict: 'approve' | 'deny') => {
    if (!review || deciding) return
    const { effect } = review
    setDeciding(true)
    setDecisionError(false)
    try {
      const decision = await api.decideChatEffect(effect, verdict)
      setSettledEffectIds((effectIds) => new Set(effectIds).add(effect.effect_id))
      if (verdict === 'approve') await announceApplied(effect, decision.client_result)
      reviewResolver.current?.(decision.client_result)
      reviewResolver.current = null
      removeEffectFromPendingCache(effect.effect_id)
      setReview(null)
      await queryClient.invalidateQueries({ queryKey: queryKeys.chat.effects(threadId) })
    } catch {
      if (!(await reconcileEffectAfterDecisionFailure(effect))) setDecisionError(true)
    } finally {
      setDeciding(false)
    }
  }
  const resumeEffect = async (effect: ChatEffect) => {
    if (resumingEffectId) return
    setResumingEffectId(effect.effect_id)
    setResumeErrorIds((effectIds) => {
      const next = new Set(effectIds)
      next.delete(effect.effect_id)
      return next
    })
    try {
      const decision = await api.decideChatEffect(effect, 'approve')
      await announceApplied(effect, decision.client_result)
      removeEffectFromPendingCache(effect.effect_id)
    } catch {
      setResumeErrorIds((effectIds) => new Set(effectIds).add(effect.effect_id))
    } finally {
      await queryClient.invalidateQueries({ queryKey: queryKeys.chat.effects(threadId) })
      setResumingEffectId(null)
    }
  }

  const lastDocumentIdRef = useRef(activeDocument?.document_id ?? null)
  const [contextSwitchEvent, setContextSwitchEvent] = useState<{
    documentTitle: string
    revisionId: string
  } | null>(null)

  useEffect(() => {
    const nextDocumentId = activeDocument?.document_id ?? null
    if (lastDocumentIdRef.current !== nextDocumentId) {
      lastDocumentIdRef.current = nextDocumentId
      setContextSwitchEvent(
        activeDocument
          ? { documentTitle: activeDocument.title, revisionId: activeDocument.current_revision_id }
          : null,
      )
    }
  }, [activeDocument])

  return (
    <div className={`chat-panel ${compact ? 'chat-panel-compact' : ''}`}>
      <div className="chat-context-toolbar">
        {!compact && (
          <ChatContextBanner
            document={activeDocument}
            selectedText={activeSelectedText}
            onClear={onClearContext}
          />
        )}
        <ChatInstructions
          sourceMessageId={threadId === initialThreadId ? initialSourceMessageId : undefined}
          projectId={projectId}
          threadId={threadId}
          override={instructionsOverride}
          onOverrideChange={setInstructionsOverride}
        />
      </div>
      {initialPrompt && (
        <StateMessage
          compact
          kind="empty"
          title="Message draft"
          description="Review the prepared message in the composer, then choose Send."
        />
      )}
      {contextSwitchEvent && (
        <div className="chat-context-switch-event" role="status" aria-live="polite">
          <FileText size="var(--icon-inline)" />
          <span>
            Context switched to <strong>{contextSwitchEvent.documentTitle}</strong> (
            <code>rev {shortId(contextSwitchEvent.revisionId)}</code>)
          </span>
        </div>
      )}
      {configQuery.isLoading ? (
        <StateMessage kind="loading" title="Preparing workspace chat" />
      ) : configQuery.isError || !configQuery.data ? (
        <StateMessage
          kind="error"
          title="Chat configuration could not be loaded"
          description="Check the Sangam server, then retry."
          action={
            <button className="secondary-action" onClick={() => void configQuery.refetch()}>
              Retry
            </button>
          }
        />
      ) : configQuery.data.transport_status !== 'ready' ? (
        <StateMessage
          kind="error"
          title="ChatKit browser transport needs setup"
          description={configQuery.data.transport_message}
          action={
            <button className="secondary-action" onClick={() => void configQuery.refetch()}>
              Check again
            </button>
          }
        />
      ) : (
        <>
          {compact && (
            <ChatCompactContext
              document={activeDocument}
              selectedText={activeSelectedText}
              autonomyMode={configQuery.data.autonomy_mode}
            />
          )}
          {!configQuery.data.inference_enabled && (
            <div className={`chat-runtime-status status-${configQuery.data.status}`} role="status">
              <strong>{configQuery.data.status.replace('_', ' ')}</strong>
              <span>{configQuery.data.message}</span>
            </div>
          )}
          {configQuery.data.autonomy_mode === 'workspace' && (
            <div className="chat-autonomy-banner" role="status">
              <strong>YOLO · no approval prompts</strong>
              <span>Every authorized effect runs immediately, including publication.</span>
            </div>
          )}
          {configQuery.data.autonomy_mode === 'private' && (
            <div className="chat-autonomy-banner private" role="status">
              <strong>Private · asks before publishing</strong>
              <span>Private changes run immediately. Anything readers would see waits for you.</span>
            </div>
          )}
          {!compact && <SelectionChip selectedText={activeSelectedText} />}
          {openedCitation && (
            <CitationNavigationStatus
              target={openedCitation}
              currentDocument={activeDocument}
              onClose={() => setOpenedCitation(null)}
            />
          )}
          {review && !settledEffectIds.has(review.effect.effect_id) && (
            <PendingReviewCard
              review={review}
              deciding={deciding}
              error={decisionError}
              onApprove={() => void decide('approve')}
              onCancel={() => void decide('deny')}
            />
          )}
          {createdDocument && (
            <CreatedFromChat document={createdDocument} onDismiss={() => setCreatedDocument(null)} />
          )}
          {published && <PublishedFromChat result={published} onDismiss={() => setPublished(null)} />}
          <ChatEffectTray
            attentionEffects={(effectsQuery.data ?? []).filter(
              (effect) =>
                effect.status !== 'pending_approval' &&
                effect.resource_id !== createdDocument?.document_id &&
                effect.resource_id !== published?.publication_id,
            )}
            summary={summaryQuery.data}
            resumingEffectId={resumingEffectId}
            resumeErrorIds={resumeErrorIds}
            dismissingEffectId={dismissingEffectId}
            onResume={(effect) => void resumeEffect(effect)}
            onDismiss={(effect) => void dismissEffect(effect)}
            onClearResolved={() => void clearResolvedFailures()}
            clearingResolved={clearingResolved}
            historyEffects={historyEffects}
            hasMoreHistory={hasMoreHistory}
            loadingHistory={loadingHistory}
            onLoadMoreHistory={() => void loadHistory(false)}
            onOpenHistory={() => {
              if (!historyOpened) {
                setHistoryOpened(true)
                void loadHistory(true)
              }
            }}
          />
          {script.status === 'loading' && <StateMessage kind="loading" title="Loading chat interface" />}
          {script.status === 'error' && (
            <StateMessage
              kind="error"
              title="The ChatKit interface could not be loaded"
              description="The browser could not load ChatKit's script. Check the connection, then retry."
              action={
                <button className="secondary-action" onClick={script.retry}>
                  Retry ChatKit
                </button>
              }
            />
          )}
          {script.status === 'ready' && configQuery.data && (
            <WorkspaceChatSurface
              key={chatEpoch}
              liveRef={liveRef}
              theme={themeMode(preferences)}
              typography={chatTypography}
              density={chatDensity}
              domainKey={configQuery.data.domain_key}
              inferenceEnabled={configQuery.data.inference_enabled}
              editsNeedReview={configQuery.data.autonomy_mode === 'review'}
              models={models}
              initialThreadId={threadId}
              initialPrompt={initialPrompt}
              activeThreadId={threadId}
              onThreadChange={handleThreadChange}
              onResponseEnd={handleResponseEnd}
              onClientResult={handleScreenResult}
              hasDocument={Boolean(activeDocument)}
              hasSelection={Boolean(activeSelectedText)}
              onCitationDeeplink={handleCitationDeeplink}
              onReset={resetChatSurface}
              compact={compact}
            />
          )}
          {proposalsQuery.isLoading ? (
            activeDocument && <StateMessage compact kind="loading" title="Loading edit proposals" />
          ) : proposalsQuery.isError ? (
            <div className="chat-proposals-error" role="alert">
              <span>Proposals could not be loaded.</span>
              <button className="secondary-action" onClick={() => void proposalsQuery.refetch()}>
                Retry
              </button>
            </div>
          ) : (
            activeDocument &&
            onDocumentUpdated && (
              <ProposalReviewList
                proposals={proposalsQuery.data ?? []}
                document={activeDocument}
                onDocumentUpdated={onDocumentUpdated}
                onChanged={() => void refreshProposals()}
              />
            )
          )}
        </>
      )}
    </div>
  )
}

export function CreatedFromChat({
  document,
  onDismiss,
}: {
  document: Pick<Document, 'document_id' | 'title'>
  onDismiss: () => void
}) {
  const navigate = useNavigate()
  return (
    <CompletionRow
      label="Document created"
      detail={
        <>
          “{document.title}” · <code>{shortId(document.document_id)}</code>
        </>
      }
      openLabel="Open document"
      onOpen={() => void navigate({ href: `/documents/${document.document_id}` })}
      onDismiss={onDismiss}
    />
  )
}

export function CitationNavigationStatus({
  target,
  currentDocument,
  onClose,
}: {
  target: CitationTarget
  currentDocument: (Pick<Document, 'document_id'> & Partial<Pick<Document, 'current_revision_id'>>) | null
  onClose: () => void
}) {
  const atDocument = currentDocument?.document_id === target.documentId
  const stale = Boolean(
    atDocument && target.revisionId && target.revisionId !== currentDocument?.current_revision_id,
  )
  return (
    <aside className={`chat-citation-status ${stale ? 'stale' : ''}`} aria-label="Opened chat citation">
      <div>
        <strong>
          {stale
            ? 'Source changed since the answer'
            : atDocument
              ? 'Opened cited evidence'
              : 'Opening cited evidence…'}
        </strong>
        <small>
          {target.revisionId ? `Revision ${shortId(target.revisionId)}` : 'Current revision'}
          {target.pageNumber ? ` · PDF page ${target.pageNumber}` : ''}
          {target.annotationId ? ` · annotation ${shortId(target.annotationId)}` : ''}
        </small>
      </div>
      <button type="button" className="secondary-action" onClick={onClose}>
        Dismiss
      </button>
    </aside>
  )
}

export function ChatContextBanner({
  document,
  selectedText,
  onClear,
}: {
  document: Document | null
  selectedText: string
  onClear?: () => void
}) {
  return (
    <div className="chat-context-banner" aria-label="Active chat context">
      <div className="chat-context-main">
        <span className="chat-context-title">{document?.title ?? 'Whole workspace'}</span>
        <span className="chat-context-meta">
          {document ? <code>rev {shortId(document.current_revision_id)}</code> : 'No document pinned'}
          {selectedText.length > 0 && <span> · {selectedText.length.toLocaleString()} chars selected</span>}
        </span>
      </div>
      {document && onClear && (
        <button type="button" className="icon-button" aria-label="Remove document context" onClick={onClear}>
          <X size="var(--icon-control)" />
        </button>
      )}
    </div>
  )
}

export function ChatCompactContext({
  document,
  selectedText,
  autonomyMode,
}: {
  document: Document | null
  selectedText: string
  autonomyMode: ChatRuntimeConfig['autonomy_mode']
}) {
  const contextMeta = document ? `rev ${shortId(document.current_revision_id)}` : 'Whole workspace'
  const selectionMeta = selectedText ? `${selectedText.length.toLocaleString()} selected` : null
  const permission = {
    review: { label: 'Edits require approval', title: 'Review mode: agent edits require approval' },
    private: {
      label: 'Publishing asks first',
      title: 'Private mode: private changes run immediately, publishing asks first',
    },
    workspace: { label: 'Authorized effects run immediately', title: 'YOLO mode: effects run immediately' },
  }[autonomyMode]
  return (
    <section className="chat-compact-context" aria-label="Document chat context">
      <div>
        <strong>{document?.title ?? 'Whole workspace'}</strong>
        <span>
          <code>{contextMeta}</code>
          {selectionMeta && ` · ${selectionMeta}`}
        </span>
      </div>
      <span
        className={`scope-badge ${autonomyMode === 'workspace' ? 'workspace' : ''}`}
        title={permission.title}
      >
        {permission.label}
      </span>
    </section>
  )
}

export function SelectionChip({ selectedText }: { selectedText: string }) {
  if (selectedText.length === 0) return null
  const truncated = selectedText.length > SELECTION_LIMIT
  const sentCount = Math.min(selectedText.length, SELECTION_LIMIT)
  const preview = selectedText.slice(0, SELECTION_LIMIT)
  return (
    <details className="chat-selection-chip">
      <summary>
        <span className="chat-selection-chip-label">
          {truncated
            ? `Using selection: ${sentCount.toLocaleString()} of ${selectedText.length.toLocaleString()} chars (truncated)`
            : `Using selection: ${sentCount.toLocaleString()} chars`}
        </span>
      </summary>
      <pre className="chat-selection-chip-preview">{preview}</pre>
      {truncated && (
        <p className="chat-selection-chip-note">
          Only the first {SELECTION_LIMIT.toLocaleString()} characters are sent to the assistant. Narrow your
          selection to send a specific passage.
        </p>
      )}
    </details>
  )
}

type ChatFramePhase = 'connecting' | 'ready' | 'error'

const CHAT_FRAME_TIMEOUT_MS = 15_000

type LiveChatContext = {
  documentId: string | null
  revisionId: string | null
  pdfPageNumber: number | null
  annotationId: string | null
  projectId: string | null
  instructionsOverride: string
  clearInstructionsOverride: () => void
  selectedText: string
  refreshProposals: () => void
  navigate: ReturnType<typeof useNavigate>
  requestEffectReview: (params: {
    effect_id?: string
    argument_digest?: string
  }) => Promise<Record<string, JsonPayload>>
  controlScreen: (request: ScreenRequest) => ScreenState
}

/** Tell the server what the person is looking at: a document, or the workspace, and a project. */
export function applyChatContextHeaders(
  headers: Headers,
  live: { documentId: string | null; revisionId: string | null; projectId: string | null },
) {
  if (live.documentId) {
    headers.set('X-Sangam-Document-ID', live.documentId)
    if (live.revisionId) headers.set('X-Sangam-Revision-ID', live.revisionId)
    else headers.delete('X-Sangam-Revision-ID')
    headers.delete('X-Sangam-Workspace-Context')
  } else {
    headers.delete('X-Sangam-Document-ID')
    headers.delete('X-Sangam-Revision-ID')
    headers.set('X-Sangam-Workspace-Context', '1')
  }
  headers.set('X-Sangam-Chat-Entry', live.documentId ? 'document' : 'workspace')
  if (live.projectId) headers.set('X-Sangam-Project-ID', live.projectId)
  else headers.delete('X-Sangam-Project-ID')
}

const chatTurnRequestSchema = z.object({
  type: z.enum(['threads.create', 'threads.add_user_message']),
})

function chatRequestMatches(body: BodyInit | null | undefined, schema: z.ZodType): boolean {
  if (!body || Object.prototype.toString.call(body) !== '[object String]') return false
  try {
    // SAFETY: body string representation verified via Object.prototype.toString
    return schema.safeParse(JSON.parse(body as string)).success
  } catch {
    return false
  }
}

export function chatRequestNeedsTurnContext(body: BodyInit | null | undefined): boolean {
  return chatRequestMatches(body, chatTurnRequestSchema)
}

const clientResultRequestSchema = z.object({ type: z.literal('threads.add_client_tool_output') })

/** The request that returns a client tool's result, after which the answer continues. */
function chatRequestReturnsClientResult(body: BodyInit | null | undefined): boolean {
  return chatRequestMatches(body, clientResultRequestSchema)
}

const answerActionSchema = z.object({
  type: z.literal('sangam.answer'),
  payload: z.object({ text: z.string().min(1) }),
})

export function CompactChatControls({
  onNewChat,
  onShowHistory,
}: {
  onNewChat: () => void
  onShowHistory: () => void
}) {
  return (
    <div className="chat-compact-controls" aria-label="Document chat controls">
      <button
        type="button"
        className="icon-button"
        aria-label="New chat"
        title="New chat"
        onClick={onNewChat}
      >
        <Plus size="var(--icon-control)" />
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label="Chat history"
        title="Chat history"
        onClick={onShowHistory}
      >
        <History size="var(--icon-control)" />
      </button>
    </div>
  )
}

export function hasMountedChatInterface(host: HTMLElement) {
  const root = host.shadowRoot
  if (!root) return false
  return Boolean(root.querySelector('iframe, .ck-wrapper, [contenteditable="true"], textarea'))
}

function WorkspaceChatSurface({
  liveRef,
  theme,
  typography,
  density,
  domainKey,
  inferenceEnabled,
  editsNeedReview,
  models,
  initialThreadId,
  activeThreadId,
  onThreadChange,
  onResponseEnd,
  onClientResult,
  hasDocument,
  hasSelection,
  onCitationDeeplink,
  onReset,
  compact,
  initialPrompt,
}: {
  liveRef: React.MutableRefObject<LiveChatContext>
  theme: 'dark' | 'light'
  typography: TypographyOption
  density: 'compact' | 'normal' | 'spacious'
  domainKey: string
  inferenceEnabled: boolean
  editsNeedReview: boolean
  models: Array<{ id: string; label: string; description: string; default?: boolean }>
  initialThreadId: string | null
  activeThreadId: string | null
  onThreadChange: (thread: { threadId: string | null }) => void
  onResponseEnd: () => void
  onClientResult: () => void
  hasDocument: boolean
  hasSelection: boolean
  onCitationDeeplink: (event: { name: string; data?: CitationDataPayload }) => void
  onReset: () => void
  compact: boolean
  initialPrompt?: string
}) {
  const [phase, setPhase] = useState<ChatFramePhase>('connecting')
  const [isResponding, setIsResponding] = useState(false)
  const responseAbortRef = useRef<AbortController | null>(null)
  const respondingRef = useRef(false)
  const hydratedPrompt = useRef<string | null>(null)
  const [promptError, setPromptError] = useState(false)
  const [promptAttempt, setPromptAttempt] = useState(0)
  useEffect(() => {
    const timeout = window.setTimeout(
      () => setPhase((current) => (current === 'connecting' ? 'error' : current)),
      CHAT_FRAME_TIMEOUT_MS,
    )
    return () => window.clearTimeout(timeout)
  }, [])
  const customFetch = useCallback(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      applyChatContextHeaders(headers, liveRef.current)
      const startsTurn = chatRequestNeedsTurnContext(init?.body)
      if (startsTurn) {
        const snapshot = await api.createChatTurnContext({
          entry_point: liveRef.current.documentId ? 'document' : 'workspace',
          document_id: liveRef.current.documentId,
          revision_id: liveRef.current.revisionId,
          pdf_page_number: liveRef.current.pdfPageNumber,
          annotation_id: liveRef.current.annotationId,
          selected_text: liveRef.current.selectedText.slice(0, SELECTION_LIMIT),
          project_id: liveRef.current.projectId,
          instructions_override: liveRef.current.instructionsOverride,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        })
        headers.set('X-Sangam-Context-ID', snapshot.context_id)
      } else {
        headers.delete('X-Sangam-Context-ID')
        if (chatRequestReturnsClientResult(init?.body)) onClientResult()
      }
      const controller = startsTurn ? new AbortController() : null
      if (controller) {
        responseAbortRef.current = controller
        setIsResponding(true)
        if (init?.signal?.aborted) controller.abort()
        else init?.signal?.addEventListener('abort', () => controller.abort(), { once: true })
      }
      const response = await fetch(input, { ...init, headers, signal: controller?.signal ?? init?.signal })
      if (startsTurn && response.ok) liveRef.current.clearInstructionsOverride()
      return response
    },
    [liveRef, onClientResult],
  )
  const chatkitTheme = useMemo(
    () => ({ colorScheme: theme, typography, density }),
    [theme, typography, density],
  )
  const chatkit = useChatKit({
    api: {
      url: '/api/v1/chatkit',
      domainKey,
      fetch: customFetch,
    },
    frameTitle: 'Workspace chat',
    initialThread: initialThreadId ?? undefined,
    theme: chatkitTheme,
    header: compact ? { enabled: false } : { enabled: true },
    history: { enabled: true, showDelete: !compact, showRename: !compact },
    startScreen: {
      greeting: compact ? 'Ask about this document' : 'Ask about this workspace',
      prompts: [
        {
          label: hasDocument ? 'Summarize this document' : 'Find related work',
          prompt: hasDocument
            ? 'Summarize the current document with citations.'
            : 'Find related documents in this workspace and summarize their connection with citations.',
        },
        {
          label: hasSelection
            ? 'Review selected text'
            : hasDocument
              ? 'Find related documents'
              : 'Search the workspace',
          prompt: hasSelection
            ? 'Review the selected text and suggest improvements.'
            : hasDocument
              ? 'Find documents related to the current document and explain the connection with citations.'
              : 'Search the workspace for the most important recent material and cite the sources.',
        },
      ],
    },
    composer: {
      placeholder: inferenceEnabled
        ? compact
          ? 'Ask about this document…'
          : 'Ask about this workspace…'
        : 'Inference unavailable · history remains readable',
      models,
      attachments: { enabled: false },
    },
    disclaimer:
      compact || !editsNeedReview
        ? undefined
        : { text: 'Edits stay as proposals until you review and apply the diff.' },
    threadItemActions: { retry: true, feedback: false },
    thread: { autoScroll: true },
    onReady: () => {},
    onError: () => setPhase('error'),
    onClientTool: ({ name, params }) => {
      if (name === 'review_chat_effect') return liveRef.current.requestEffectReview(params)
      if (name === 'control_screen') return liveRef.current.controlScreen(params)
      return { error: 'Unknown client tool' }
    },
    widgets: {
      onAction: async (action) => {
        const answer = answerActionSchema.safeParse(action)
        if (answer.success && !respondingRef.current) {
          await chatkit.sendUserMessage({ text: answer.data.payload.text })
        }
      },
    },
    onThreadChange,
    onResponseStart: () => {
      respondingRef.current = true
    },
    onResponseEnd: () => {
      respondingRef.current = false
      responseAbortRef.current = null
      setIsResponding(false)
      onResponseEnd()
    },
    onDeeplink: onCitationDeeplink,
  })
  const chatkitHostRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (phase !== 'ready' || !initialPrompt || hydratedPrompt.current === initialPrompt) return
    hydratedPrompt.current = initialPrompt
    void chatkit
      .setComposerValue({ text: initialPrompt })
      .then(() => {
        setPromptError(false)
        return chatkit.focusComposer()
      })
      .catch(() => {
        hydratedPrompt.current = null
        setPromptError(true)
      })
  }, [phase, initialPrompt, chatkit, promptAttempt])
  useEffect(() => {
    let stopped = false
    let observedRoot: ShadowRoot | null = null
    const observer = new MutationObserver(() => check())
    const check = () => {
      const host = chatkitHostRef.current
      if (!host || stopped) return
      if (host.shadowRoot && host.shadowRoot !== observedRoot) {
        observer.disconnect()
        observedRoot = host.shadowRoot
        observer.observe(observedRoot, { childList: true, subtree: true })
      }
      if (hasMountedChatInterface(host)) {
        setPhase((current) => (current === 'connecting' ? 'ready' : current))
      }
    }
    check()
    const interval = window.setInterval(check, 250)
    return () => {
      stopped = true
      observer.disconnect()
      window.clearInterval(interval)
    }
  }, [])
  return (
    <>
      {promptError && (
        <StateMessage
          compact
          kind="error"
          title="The revision draft could not be placed in the composer"
          description="Your feedback is still available. Retry when chat is connected."
          action={
            <button
              className="secondary-action"
              onClick={() => {
                setPromptError(false)
                setPromptAttempt((attempt) => attempt + 1)
              }}
            >
              Retry draft handoff
            </button>
          }
        />
      )}
      {compact && (
        <CompactChatControls
          onNewChat={() => {
            onThreadChange({ threadId: null })
            void chatkit.setThreadId(null).then(() => chatkit.focusComposer())
          }}
          onShowHistory={() => void chatkit.showHistory()}
        />
      )}
      {isResponding && (
        <div className="chat-run-control" role="status">
          <span>Agent is working</span>
          <button
            type="button"
            className="secondary-action"
            onClick={() => {
              responseAbortRef.current?.abort()
              responseAbortRef.current = null
              respondingRef.current = false
              setIsResponding(false)
              if (activeThreadId) void api.cancelChatRun(activeThreadId)
            }}
          >
            <Square size="var(--icon-inline)" /> Stop
          </button>
        </div>
      )}
      <div className={`chatkit-shell phase-${phase}`}>
        <ChatKit
          ref={(host) => {
            chatkitHostRef.current = host
          }}
          control={chatkit.control}
          className="chatkit-frame"
        />
        {phase === 'connecting' && (
          <div className="chatkit-state-overlay">
            <StateMessage kind="loading" title="Connecting to workspace chat" />
          </div>
        )}
        {phase === 'error' && (
          <div className="chatkit-state-overlay">
            <StateMessage
              kind="error"
              title="Workspace chat connection failed"
              description="ChatKit could not establish or maintain its connection. Retry to reconnect."
              action={
                <button className="secondary-action" onClick={onReset}>
                  Retry workspace chat
                </button>
              }
            />
          </div>
        )}
      </div>
    </>
  )
}
