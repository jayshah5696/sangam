import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { z } from 'zod'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import type { SurfaceColors, TypographyOption } from '@openai/chatkit'
import { createPortal } from 'react-dom'
import { ChatKit, useChatKit } from '@openai/chatkit-react'
import { History, Plus, Square, X } from 'lucide-react'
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
import {
  activeCustomTheme,
  baseThemeColors,
  resolveCustomThemeColors,
  themeMode,
  themes,
  uiFonts,
  useTheme,
} from '../theme'
import { StateMessage } from './ui/StateMessage'
import { useChatKitScript } from './useChatKitScript'
import { ChatEffectTray, DurableEffectStatus } from './ChatEffectTray'
import { ChatInstructions } from './ChatInstructions'
import type { ResourceNames } from '../chatEffectCopy'
import { appliedChatEffectQueryKeys, chatProposalQueryKeys } from '../chatInvalidation'
import { queryKeys } from '../queryKeys'
import { planScreenChange, type ScreenRequest, type ScreenState } from '../screenControl'

import { CompletionRow } from './chat/CompletionRow'
import { EffectReviewController, type EffectReviewResult } from './chat/effectReviewController'
import { PendingReviewCard } from './chat/PendingReviewCard'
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
  type PublishConfirmationInput,
  type PublishConfirmationRequest,
}

const SELECTION_LIMIT = 20_000
/** What a thread's approved effects produced. Kept per thread, so a late result lands in its own thread. */
type ThreadOutcome = { published?: IssuedPublication | null; createdDocument?: Document | null }
type TrayError = { title: string; retry: () => void }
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
  toolbarContainer,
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
  /** Where the page puts the chat controls. Null while the page is mounting it; omit to show them here. */
  toolbarContainer?: HTMLElement | null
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
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, ThreadOutcome>>(() => new Map())
  const recordOutcome = useCallback((outcomeThreadId: string, outcome: ThreadOutcome) => {
    setOutcomes((current) =>
      new Map(current).set(outcomeThreadId, { ...current.get(outcomeThreadId), ...outcome }),
    )
  }, [])
  const outcome = threadId ? outcomes.get(threadId) : undefined
  const published = outcome?.published
  const createdDocument = outcome?.createdDocument
  const [openedCitation, setOpenedCitation] = useState<CitationTarget | null>(null)
  const [resumingEffectId, setResumingEffectId] = useState<string | null>(null)
  const [resumeErrorIds, setResumeErrorIds] = useState<Set<string>>(() => new Set())
  const threadIdRef = useRef(threadId)
  const configQuery = useQuery({ queryKey: queryKeys.chat.config, queryFn: api.chatConfig })
  const script = useChatKitScript(configQuery.isSuccess)
  const proposalsQuery = useQuery({
    queryKey: queryKeys.chat.proposals(activeDocument?.document_id ?? null, threadId),
    queryFn: () => api.listOpenChatProposals(activeDocument?.document_id, threadId ?? undefined),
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
  const [trayError, setTrayError] = useState<TrayError | null>(null)
  const historyRequest = useRef(0)

  const [historyThreadId, setHistoryThreadId] = useState(threadId)
  if (historyThreadId !== threadId) {
    setHistoryThreadId(threadId)
    setLoadingHistory(false)
    setTrayError(null)
    setDismissingEffectId(null)
    setClearingResolved(false)
    setResumingEffectId(null)
    setHistoryEffects([])
    setHistoryCursor(undefined)
    setHasMoreHistory(false)
    setHistoryOpened(false)
  }

  const loadHistory = async (reset = false) => {
    if (!threadId) return
    historyRequest.current += 1
    const request = historyRequest.current
    const isCurrent = () => request === historyRequest.current && threadIdRef.current === threadId
    setTrayError(null)
    setLoadingHistory(true)
    try {
      const items = await api.listChatEffects(threadId, undefined, {
        view: 'history',
        limit: 20,
        cursor: reset ? undefined : historyCursor,
      })
      if (!isCurrent()) return
      setHistoryEffects((previous) => (reset ? items : [...previous, ...items]))
      const lastItem = items.at(-1)
      const mayHaveMore = items.length === 20 && lastItem !== undefined
      if (mayHaveMore) setHistoryCursor(lastItem.effect_id)
      setHasMoreHistory(mayHaveMore)
      setLoadingHistory(false)
    } catch {
      if (!isCurrent()) return
      setLoadingHistory(false)
      setTrayError({ title: 'Past changes could not be loaded', retry: () => void loadHistory(reset) })
    }
  }

  const refreshEffects = useCallback(
    (effectThreadId: string | null) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.chat.effects(effectThreadId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.chat.effectsSummary(effectThreadId) }),
      ]),
    [queryClient],
  )

  const dismissEffect = async (effect: ChatEffect) => {
    setTrayError(null)
    setDismissingEffectId(effect.effect_id)
    try {
      await api.acknowledgeChatEffects([effect.effect_id])
      await refreshEffects(threadId)
    } catch {
      if (threadIdRef.current === threadId)
        setTrayError({
          title: 'The failed change could not be dismissed',
          retry: () => void dismissEffect(effect),
        })
    } finally {
      setDismissingEffectId((current) => (current === effect.effect_id ? null : current))
    }
  }

  const clearResolvedFailures = async () => {
    const failedIds = (effectsQuery.data ?? [])
      .filter((e) => e.status === 'failed' && !e.acknowledged_at)
      .map((e) => e.effect_id)
    if (!failedIds.length) return
    const isCurrent = () => threadIdRef.current === threadId
    setTrayError(null)
    setClearingResolved(true)
    try {
      await api.acknowledgeChatEffects(failedIds)
      await refreshEffects(threadId)
    } catch {
      if (isCurrent())
        setTrayError({
          title: 'The failed changes could not be dismissed',
          retry: () => void clearResolvedFailures(),
        })
    } finally {
      if (isCurrent()) setClearingResolved(false)
    }
  }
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
  const announceApplied = useCallback(
    async (effect: ChatEffect, result: EffectReviewResult) => {
      if (effect.capability_id === 'create_document') {
        const created = documentSchema.safeParse(result)
        if (created.success) recordOutcome(effect.thread_id, { createdDocument: created.data })
        await queryClient.invalidateQueries({ queryKey: queryKeys.documents.root })
        return
      }
      if (effect.capability_id === 'publish_document' || effect.capability_id === 'update_publication') {
        const issued = issuedPublicationSchema.safeParse(result)
        if (issued.success && (effect.capability_id === 'publish_document' || issued.data.token))
          recordOutcome(effect.thread_id, { published: issued.data })
      }
      await Promise.all(
        appliedChatEffectQueryKeys().map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      )
    },
    [queryClient, recordOutcome],
  )
  const [reviews] = useState(
    () =>
      new EffectReviewController({
        getEffect: api.getChatEffect,
        decide: api.decideChatEffect,
        mayAutoApprove: (effect) => browserMayApprove(queryClient, effect),
        onPresent: (effect, { view }) => {
          if (view.kind === 'publish') recordOutcome(effect.thread_id, { published: null })
          if (view.kind === 'create') recordOutcome(effect.thread_id, { createdDocument: null })
        },
        onApplied: (effect, result) => void announceApplied(effect, result),
        onSettled: (effect) => {
          queryClient.setQueryData<ChatEffect[]>(queryKeys.chat.effects(effect.thread_id), (effects) =>
            effects?.filter(({ effect_id: id }) => id !== effect.effect_id),
          )
          void refreshEffects(effect.thread_id)
        },
      }),
  )
  const reviewState = useSyncExternalStore(reviews.subscribe, reviews.getState)
  useEffect(() => () => reviews.leaveThread(), [reviews])
  useEffect(() => {
    if (reviewState.phase === 'idle' && effectsQuery.data) void reviews.offer(effectsQuery.data)
  }, [effectsQuery.data, reviewState.phase, reviews])
  const discardThreadReviews = useCallback(
    (discardedThreadId: string | null) => {
      const queryKey = queryKeys.chat.effects(discardedThreadId)
      const effects = queryClient.getQueryData<ChatEffect[]>(queryKey) ?? []
      const pending = effects.filter((effect) => effect.status === 'pending_approval')
      reviews.leaveThread(pending.map((effect) => effect.effect_id))
      if (pending.length > 0)
        queryClient.setQueryData<ChatEffect[]>(
          queryKey,
          effects.filter((effect) => effect.status !== 'pending_approval'),
        )
    },
    [queryClient, reviews],
  )
  const resourceNames = useResourceNames(reviewState.phase !== 'idle')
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
    requestEffectReview: reviews.request,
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
      requestEffectReview: reviews.request,
      controlScreen,
      workspaceAgent: configQuery.data?.workspace_agent ?? false,
    }
  })
  const handleThreadChange = useCallback(
    ({ threadId: nextThreadId }: { threadId: string | null }) => {
      const previousThreadId = threadIdRef.current
      if (previousThreadId !== nextThreadId) {
        discardThreadReviews(previousThreadId)
        if (previousThreadId) {
          const refresh = () => refreshEffects(previousThreadId)
          void api.cancelChatRun(previousThreadId).then(refresh, refresh)
        }
      }
      threadIdRef.current = nextThreadId
      setThreadId(nextThreadId)
      if (nextThreadId) localStorage.setItem(threadStorageKey, nextThreadId)
      else localStorage.removeItem(threadStorageKey)
    },
    [discardThreadReviews, refreshEffects, threadStorageKey],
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
        description: model.connection_name,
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
  const chatSurface = useMemo(() => {
    const custom = activeCustomTheme(preferences)
    const base = themes.find((candidate) => candidate.id === preferences.theme)?.id ?? 'river'
    const colors = custom ? resolveCustomThemeColors(custom) : baseThemeColors[base]
    return {
      background: compact ? colors.surface : colors.appBg,
      foreground: compact ? colors.surfaceSoft : colors.surface,
    }
  }, [preferences, compact])
  const chatDensity = useMemo<'compact' | 'normal' | 'spacious'>(
    () =>
      preferences.uiDensity === 'compact'
        ? 'compact'
        : preferences.uiDensity === 'comfortable'
          ? 'spacious'
          : 'normal',
    [preferences.uiDensity],
  )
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
    } catch {
      setResumeErrorIds((effectIds) => new Set(effectIds).add(effect.effect_id))
    } finally {
      await refreshEffects(effect.thread_id)
      setResumingEffectId((current) => (current === effect.effect_id ? null : current))
    }
  }

  const lastDocumentIdRef = useRef(activeDocument?.document_id ?? null)
  const [switchedTo, setSwitchedTo] = useState<string | null>(null)

  useEffect(() => {
    const nextDocumentId = activeDocument?.document_id ?? null
    if (lastDocumentIdRef.current !== nextDocumentId) {
      lastDocumentIdRef.current = nextDocumentId
      setSwitchedTo(activeDocument?.title ?? null)
    }
  }, [activeDocument])

  const toolbar = (
    <div className="chat-context-toolbar">
      {!compact && activeDocument && <ChatContextBanner document={activeDocument} onClear={onClearContext} />}
      <ChatInstructions
        sourceMessageId={threadId === initialThreadId ? initialSourceMessageId : undefined}
        projectId={projectId}
        threadId={threadId}
        override={instructionsOverride}
        onOverrideChange={setInstructionsOverride}
      />
    </div>
  )

  return (
    <div className={`chat-panel ${compact ? 'chat-panel-compact' : ''}`}>
      {toolbarContainer === undefined ? toolbar : toolbarContainer && createPortal(toolbar, toolbarContainer)}
      {switchedTo && (
        <p className="chat-note" role="status">
          Now asking about {switchedTo}
        </p>
      )}
      {configQuery.isLoading ? (
        <StateMessage kind="loading" title="Loading chat" />
      ) : configQuery.isError || !configQuery.data ? (
        <StateMessage
          kind="error"
          title="Chat could not be loaded"
          action={<button onClick={() => void configQuery.refetch()}>Retry</button>}
        />
      ) : configQuery.data.transport_status !== 'ready' ? (
        <StateMessage
          kind="error"
          title="Chat needs setup on the server"
          description={configQuery.data.transport_message}
          action={<button onClick={() => void configQuery.refetch()}>Check again</button>}
        />
      ) : (
        <>
          {!configQuery.data.inference_enabled && (
            <ChatUnavailable
              config={configQuery.data}
              onOpenSettings={() => void navigate({ href: '/settings?category=models' })}
            />
          )}
          {configQuery.data.autonomy_mode === 'workspace' && (
            <p className="chat-note chat-note-warning" role="status">
              The AI can change and publish documents without asking.
            </p>
          )}
          {configQuery.data.autonomy_mode === 'private' && (
            <p className="chat-note" role="status">
              The AI can change private documents without asking. It asks before publishing.
            </p>
          )}
          {!compact && <SelectionChip selectedText={activeSelectedText} />}
          {openedCitation && (
            <CitationNavigationStatus
              target={openedCitation}
              currentDocument={activeDocument}
              onClose={() => setOpenedCitation(null)}
            />
          )}
          {reviewState.phase !== 'idle' && reviewState.phase !== 'autoApproving' && (
            <PendingReviewCard
              review={reviewState.review}
              names={resourceNames}
              deciding={reviewState.phase !== 'reviewing'}
              error={reviewState.phase === 'reviewing' && reviewState.failed}
              onApprove={() => void reviews.decide('approve')}
              onCancel={() => void reviews.decide('deny')}
            />
          )}
          {threadId && createdDocument && (
            <CreatedFromChat
              document={createdDocument}
              onDismiss={() => recordOutcome(threadId, { createdDocument: null })}
            />
          )}
          {threadId && published && (
            <PublishedFromChat
              result={published}
              onDismiss={() => recordOutcome(threadId, { published: null })}
            />
          )}
          {trayError && (
            <StateMessage
              compact
              kind="error"
              title={trayError.title}
              action={
                <button type="button" onClick={trayError.retry}>
                  Retry
                </button>
              }
            />
          )}
          <ChatEffectTray
            threadId={threadId}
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
          {script.status === 'loading' && <StateMessage kind="loading" title="Loading chat" />}
          {script.status === 'error' && (
            <StateMessage
              kind="error"
              title="Chat could not be loaded. Check your connection."
              action={<button onClick={script.retry}>Retry</button>}
            />
          )}
          {script.status === 'ready' && configQuery.data && (
            <WorkspaceChatSurface
              key={chatEpoch}
              liveRef={liveRef}
              theme={themeMode(preferences)}
              surface={chatSurface}
              typography={chatTypography}
              density={chatDensity}
              domainKey={configQuery.data.domain_key}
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
            activeDocument && <StateMessage compact kind="loading" title="Loading suggested edits" />
          ) : proposalsQuery.isError ? (
            <StateMessage
              compact
              kind="error"
              title="Suggested edits could not be loaded"
              action={<button onClick={() => void proposalsQuery.refetch()}>Retry</button>}
            />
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

/** Titles to show in place of IDs while a change waits for a decision. An ID with no title stays an ID. */
function useResourceNames(enabled: boolean): ResourceNames {
  const documents = useQuery({
    queryKey: queryKeys.documents.all,
    queryFn: () => api.listDocuments(),
    enabled,
  })
  const projects = useQuery({
    queryKey: queryKeys.projects.root,
    queryFn: () => api.listProjects(),
    enabled,
  })
  const tags = useQuery({ queryKey: queryKeys.tags.root, queryFn: () => api.listTags(), enabled })
  return useMemo(
    () =>
      new Map([
        ...(documents.data ?? []).map(({ document_id: id, title, path }): [string, string] => [
          id,
          path ? `"${title}" (${path})` : `"${title}"`,
        ]),
        ...(projects.data ?? []).map(({ project_id: id, name }): [string, string] => [id, `"${name}"`]),
        ...(tags.data ?? []).map(({ tag_id: id, name }): [string, string] => [id, name]),
      ]),
    [documents.data, projects.data, tags.data],
  )
}

/** What to fix before chat can answer. Past chats stay readable below it. */
function ChatUnavailable({
  config,
  onOpenSettings,
}: {
  config: ChatRuntimeConfig
  onOpenSettings: () => void
}) {
  const needsKey = config.status === 'missing_credential'
  const title = {
    missing_credential: 'AI chat needs an API key',
    disabled: 'AI chat is turned off',
    unreachable: 'The AI model could not be reached',
    incompatible: 'This AI model does not work with chat',
    ready: 'AI chat is turned off',
  }[config.status]
  return (
    <StateMessage
      compact
      kind={config.status === 'unreachable' || config.status === 'incompatible' ? 'error' : 'empty'}
      title={title}
      description={needsKey ? config.message : undefined}
      action={!needsKey && <button onClick={onOpenSettings}>Open AI settings</button>}
    />
  )
}

/**
 * Whether the permission mode lets the browser approve an effect without asking. A cached
 * mode that never asks is confirmed with the server before the browser approves a publication.
 */
async function browserMayApprove(queryClient: QueryClient, effect: ChatEffect) {
  const queryKey = queryKeys.chat.config
  if (queryClient.getQueryData<ChatRuntimeConfig>(queryKey)?.autonomy_mode !== 'workspace') return false
  if (effect.effect_class !== 'external') return true
  return queryClient.fetchQuery({ queryKey, queryFn: api.chatConfig, staleTime: 0 }).then(
    (latest) => latest.autonomy_mode === 'workspace',
    () => false,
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
      detail={document.title}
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
  const stale =
    currentDocument?.document_id === target.documentId &&
    target.revisionId &&
    target.revisionId !== currentDocument.current_revision_id
  if (!stale) return null
  return (
    <aside className="chat-citation-status" aria-label="Opened chat citation">
      <span>This source changed after the answer.</span>
      <button type="button" onClick={onClose}>
        Dismiss
      </button>
    </aside>
  )
}

export function ChatContextBanner({
  document,
  onClear,
}: {
  document: Pick<Document, 'title'>
  onClear?: () => void
}) {
  return (
    <div className="chat-context-banner" aria-label="Active chat context">
      <span>About {document.title}</span>
      {onClear && (
        <button
          type="button"
          className="icon-button"
          aria-label="Remove document context"
          title="Ask about the whole workspace"
          onClick={onClear}
        >
          <X size="var(--icon-control)" />
        </button>
      )}
    </div>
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
        {truncated
          ? `Using the first ${sentCount.toLocaleString()} of ${selectedText.length.toLocaleString()} selected characters`
          : `Using ${sentCount.toLocaleString()} selected characters`}
      </summary>
      <pre className="chat-selection-chip-preview">{preview}</pre>
    </details>
  )
}

type ChatFramePhase = 'connecting' | 'ready' | 'error'
/** `preparingContext` until the server accepts the turn, then `streaming` until the answer ends. */
type ChatTurnState = 'idle' | 'preparingContext' | 'streaming'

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
  surface,
  typography,
  density,
  domainKey,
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
  surface: SurfaceColors
  typography: TypographyOption
  density: 'compact' | 'normal' | 'spacious'
  domainKey: string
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
  const [turn, setTurn] = useState<ChatTurnState>('idle')
  const turnRef = useRef<ChatTurnState>('idle')
  /** The only writer of the turn state. ChatKit callbacks read the ref, and the view reads the state. */
  const moveTurn = useCallback((next: ChatTurnState) => {
    turnRef.current = next
    setTurn(next)
  }, [])
  const responseAbortRef = useRef<AbortController | null>(null)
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
      if (!chatRequestNeedsTurnContext(init?.body)) {
        headers.delete('X-Sangam-Context-ID')
        if (chatRequestReturnsClientResult(init?.body)) onClientResult()
        return fetch(input, { ...init, headers })
      }
      const controller = new AbortController()
      responseAbortRef.current = controller
      moveTurn('preparingContext')
      if (init?.signal?.aborted) controller.abort()
      else init?.signal?.addEventListener('abort', () => controller.abort(), { once: true })
      const moveOwnTurn = (next: ChatTurnState) => {
        if (responseAbortRef.current === controller) moveTurn(next)
      }
      try {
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
        const response = await fetch(input, { ...init, headers, signal: controller.signal })
        if (response.ok) liveRef.current.clearInstructionsOverride()
        moveOwnTurn(response.ok ? 'streaming' : 'idle')
        return response
      } catch (error) {
        moveOwnTurn('idle')
        throw error
      }
    },
    [liveRef, moveTurn, onClientResult],
  )
  /** Leaving a thread ends its turn here. A first message names its thread mid-turn, which ends nothing. */
  const handleThreadChange = (thread: { threadId: string | null }) => {
    if (activeThreadId && thread.threadId !== activeThreadId) {
      responseAbortRef.current = null
      moveTurn('idle')
    }
    onThreadChange(thread)
  }
  const chatkitTheme = useMemo(
    () => ({ colorScheme: theme, color: { surface }, typography, density }),
    [theme, surface, typography, density],
  )
  const chatkit = useChatKit({
    api: {
      url: '/api/v1/chatkit',
      domainKey,
      fetch: customFetch,
    },
    frameTitle: 'Chat',
    initialThread: initialThreadId ?? undefined,
    theme: chatkitTheme,
    header: compact ? { enabled: false } : { enabled: true },
    history: { enabled: true, showDelete: !compact, showRename: !compact },
    startScreen: {
      greeting: hasDocument ? 'Ask about this document' : 'Ask about this workspace',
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
      placeholder: hasDocument ? 'Ask about this document…' : 'Ask about this workspace…',
      models,
      attachments: { enabled: false },
    },
    disclaimer: compact || !editsNeedReview ? undefined : { text: 'Edits wait for your approval.' },
    threadItemActions: { retry: true, feedback: false },
    thread: { autoScroll: true },
    onReady: () => {},
    onError: () => {
      responseAbortRef.current = null
      moveTurn('idle')
      setPhase('error')
    },
    onClientTool: ({ name, params }) => {
      if (name === 'review_chat_effect') return liveRef.current.requestEffectReview(params)
      if (name === 'control_screen') return liveRef.current.controlScreen(params)
      return { error: 'Unknown client tool' }
    },
    widgets: {
      onAction: async (action) => {
        const answer = answerActionSchema.safeParse(action)
        if (answer.success && turnRef.current === 'idle') {
          await chatkit.sendUserMessage({ text: answer.data.payload.text })
        }
      },
    },
    onThreadChange: handleThreadChange,
    onResponseStart: () => moveTurn('streaming'),
    onResponseEnd: () => {
      responseAbortRef.current = null
      moveTurn('idle')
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
    if (phase !== 'connecting') return
    let observedRoot: ShadowRoot | null = null
    const observer = new MutationObserver(() => check())
    const check = () => {
      const host = chatkitHostRef.current
      if (!host) return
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
      observer.disconnect()
      window.clearInterval(interval)
    }
  }, [phase])
  return (
    <>
      {promptError && (
        <StateMessage
          compact
          kind="error"
          title="Your request could not be added to the message box"
          action={
            <button
              onClick={() => {
                setPromptError(false)
                setPromptAttempt((attempt) => attempt + 1)
              }}
            >
              Retry
            </button>
          }
        />
      )}
      {compact && (
        <CompactChatControls
          onNewChat={() => {
            handleThreadChange({ threadId: null })
            void chatkit.setThreadId(null).then(() => chatkit.focusComposer())
          }}
          onShowHistory={() => void chatkit.showHistory()}
        />
      )}
      {turn !== 'idle' && (
        <div className="chat-run-control" role="status">
          <span>The AI is working</span>
          <button
            type="button"

            onClick={() => {
              responseAbortRef.current?.abort()
              responseAbortRef.current = null
              moveTurn('idle')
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
            <StateMessage kind="loading" title="Loading chat" />
          </div>
        )}
        {phase === 'error' && (
          <div className="chatkit-state-overlay">
            <StateMessage
              kind="error"
              title="The chat connection was lost"
              action={<button onClick={onReset}>Reconnect</button>}
            />
          </div>
        )}
      </div>
    </>
  )
}
