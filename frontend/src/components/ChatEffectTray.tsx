import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import { AlertTriangle, ChevronDown, ChevronUp, ExternalLink } from 'lucide-react'
import type { ChatEffect, ChatEffectsSummary } from '../api'
import { shortId } from '../chatEffectCopy'

export { shortId }

export function formatAttentionSummary(summary: {
  recovering_active: number
  retryable_failures: number
  terminal_failures: number
}): string {
  const parts: string[] = []
  if (summary.recovering_active > 0) {
    parts.push(
      `${summary.recovering_active} active recovery${summary.recovering_active === 1 ? '' : ' items'}`,
    )
  }
  if (summary.retryable_failures > 0) {
    parts.push(`${summary.retryable_failures} retry available`)
  }
  if (summary.terminal_failures > 0) {
    parts.push(`${summary.terminal_failures} failed plan${summary.terminal_failures === 1 ? '' : 's'}`)
  }
  return parts.join(', ') || 'Pending attention'
}

type EffectCopy = {
  /** Names the effect in "<noun> completed" and "<noun> failed". */
  noun: string
  /** Counts completed effects in the history summary. */
  history: (count: number) => string
  /** What to tell someone when the effect failed for good. */
  failed: string
  /** What to tell someone when it completed. */
  completed: string
}

const plural = (count: number, one: string, many = `${one}s`) => (count === 1 ? one : many)

const EFFECT_COPY = {
  create_document: {
    noun: 'Document creation',
    history: (n) => `${n} ${plural(n, 'document')} created`,
    failed: 'The document could not be created at that path. Check for collisions or invalid extensions.',
    completed: 'The document was created and is open in the workspace.',
  },
  publish_document: {
    noun: 'Publication',
    history: (n) => `${n} ${plural(n, 'publication')} completed`,
    failed: 'The document could not be published at that slug. Check permissions and slug availability.',
    completed: 'The document is published.',
  },
  apply_workspace_organization_plan: {
    noun: 'Organization plan',
    history: (n) => `${n} organization ${plural(n, 'plan')} applied`,
    failed: 'The workspace changed or the plan was invalid. Inspect current state and prepare a new request.',
    completed: 'The organization plan was applied successfully.',
  },
  update_project: {
    noun: 'Project change',
    history: (n) => `${n} project ${plural(n, 'change')} made`,
    failed: 'The project or document may have changed. Inspect the project and prepare a new request.',
    completed: 'The project was updated.',
  },
  update_chat_profile: {
    noun: 'Instruction change',
    history: (n) => `${n} instruction ${plural(n, 'change')} saved`,
    failed: 'The instructions may have changed. Inspect the saved version and prepare a new request.',
    completed: 'The instructions were saved for future turns.',
  },
  update_chat_memory: {
    noun: 'Memory change',
    history: (n) => `${n} memory ${plural(n, 'change')} completed`,
    failed: 'The memory may have changed. Inspect the current version and prepare a new request.',
    completed: 'The requested memory change was completed.',
  },
  correct_task_state: {
    noun: 'Task correction',
    history: (n) => `${n} task ${plural(n, 'correction')} saved`,
    failed: 'The task summary changed. Inspect the current version and prepare a new correction.',
    completed: 'The task summary was corrected.',
  },
  update_publication: {
    noun: 'Publication change',
    history: (n) => `${n} publication ${plural(n, 'change')} made`,
    failed: 'The publication may have changed. Read the document again and prepare a new request.',
    completed: 'The publication was updated.',
  },
  annotate_pdf: {
    noun: 'PDF annotation',
    history: (n) => `${n} PDF ${plural(n, 'annotation change')} made`,
    failed: 'The annotation may have changed. Read the page again and prepare a new request.',
    completed: 'The PDF annotation was saved.',
  },
} satisfies Record<ChatEffect['capability_id'], EffectCopy>

const EFFECT_ORDER = [
  'create_document',
  'publish_document',
  'apply_workspace_organization_plan',
  'update_project',
  'update_chat_profile',
  'update_chat_memory',
  'correct_task_state',
  'update_publication',
  'annotate_pdf',
] as const satisfies readonly ChatEffect['capability_id'][]

export function formatHistorySummary(
  completed: Partial<Record<ChatEffect['capability_id'], number>>,
): string {
  const parts = EFFECT_ORDER.filter((id) => completed[id]).map((id) =>
    EFFECT_COPY[id].history(completed[id] ?? 0),
  )
  return parts.join(' · ') || 'Recorded history'
}

export function DurableEffectStatus({
  effect,
  resuming,
  resumeFailed,
  dismissing = false,
  onResume,
  onDismiss,
}: {
  effect: ChatEffect
  resuming: boolean
  resumeFailed: boolean
  dismissing?: boolean
  onResume: () => void
  onDismiss?: () => void
}) {
  const effectResultSchema = z.object({ url: z.string().optional() })
  const failed = effect.status === 'failed'
  const retrySafe = effect.failure?.retry_safe === true
  const interrupted = effect.status === 'approved' || effect.status === 'executing'
  const canResume = interrupted || (failed && retrySafe)
  const copy = EFFECT_COPY[effect.capability_id]
  const noun = copy.noun
  const href =
    effectResultSchema.safeParse(effect.result).data?.url ??
    (effect.capability_id === 'create_document' && effect.resource_id
      ? `/documents/${effect.resource_id}`
      : undefined)

  let failureDetail = ''
  if (failed) {
    const rawMessage = String(effect.failure?.message ?? 'The effect could not be completed.')
    failureDetail = retrySafe
      ? `${rawMessage} This transient failure is safe to retry with the same approved parameters.`
      : `${rawMessage} ${copy.failed} A new review is required.`
  }

  const recorded = `Recorded effect ${shortId(effect.effect_id)}`
  const completedDetail = effect.status === 'completed' ? `${copy.completed} ${recorded}` : recorded

  return (
    <div
      className={`chat-effect-complete ${failed || interrupted ? 'is-failed' : ''}`}
      role={failed || resumeFailed ? 'alert' : 'status'}
      data-effect-id={effect.effect_id}
    >
      <div className="chat-effect-complete-copy">
        <strong>
          {interrupted ? 'Approved effect ready to resume' : failed ? `${noun} failed` : `${noun} completed`}
        </strong>
        <span>
          {resumeFailed
            ? 'Resume failed. The stored operation key makes another attempt safe.'
            : interrupted
              ? 'An interrupted effect must be resumed or retried before continuing. The exact approval is stored. Resume with the original operation key.'
              : failed
                ? failureDetail
                : completedDetail}
        </span>
      </div>
      <div className="chat-effect-complete-actions">
        {canResume && (
          <button type="button" className="secondary-action" disabled={resuming} onClick={onResume}>
            {resuming ? 'Resuming…' : failed ? 'Retry safely' : 'Resume safely'}
          </button>
        )}
        {failed && onDismiss && (
          <button type="button" className="secondary-action" disabled={dismissing} onClick={onDismiss}>
            {dismissing ? 'Dismissing…' : 'Dismiss'}
          </button>
        )}
        {href && (
          <a className="secondary-action" href={href}>
            <ExternalLink size="var(--icon-inline)" />
            Open result
          </a>
        )}
      </div>
    </div>
  )
}

export interface ChatEffectTrayProps {
  /** Opening the history belongs to one thread, so another thread starts with it closed. */
  threadId?: string | null
  attentionEffects: ChatEffect[]
  summary?: ChatEffectsSummary
  resumingEffectId: string | null
  resumeErrorIds: Set<string>
  dismissingEffectId: string | null
  onResume: (effect: ChatEffect) => void
  onDismiss: (effect: ChatEffect) => void
  onClearResolved?: () => void
  clearingResolved?: boolean
  historyEffects?: ChatEffect[]
  hasMoreHistory?: boolean
  loadingHistory?: boolean
  onLoadMoreHistory?: () => void
  onOpenHistory?: () => void
}

export function ChatEffectTray({
  threadId = null,
  attentionEffects,
  summary,
  resumingEffectId,
  resumeErrorIds,
  dismissingEffectId,
  onResume,
  onDismiss,
  onClearResolved,
  clearingResolved = false,
  historyEffects = [],
  hasMoreHistory = false,
  loadingHistory = false,
  onLoadMoreHistory,
  onOpenHistory,
}: ChatEffectTrayProps) {
  const [isOpen, setIsOpen] = useState(false)
  const disclosureRef = useRef<HTMLButtonElement | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const focusTimerRef = useRef<number | undefined>(undefined)
  const announcedFailureIdsRef = useRef<Set<string>>(new Set())
  const [announcement, setAnnouncement] = useState<string>('')
  const headingId = useId()

  /** Move focus after the dismissed row leaves the tray. */
  const focusSoon = useCallback((focus: () => void) => {
    window.clearTimeout(focusTimerRef.current)
    focusTimerRef.current = window.setTimeout(focus, 50)
  }, [])
  useEffect(() => () => window.clearTimeout(focusTimerRef.current), [])

  useEffect(() => {
    const unannounced = attentionEffects.filter(
      (effect) => effect.status === 'failed' && !announcedFailureIdsRef.current.has(effect.effect_id),
    )
    if (unannounced.length > 0) {
      unannounced.forEach((effect) => announcedFailureIdsRef.current.add(effect.effect_id))
      setAnnouncement(
        `${unannounced.length} new failed effect${unannounced.length === 1 ? '' : 's'} require attention`,
      )
    }
  }, [attentionEffects])

  const attentionItems = useMemo(() => {
    return attentionEffects.filter((e) => e.status !== 'completed' && !e.acknowledged_at)
  }, [attentionEffects])

  const historyItems = useMemo(() => {
    const fromAttention = attentionEffects.filter(
      (e) => e.status === 'completed' || Boolean(e.acknowledged_at),
    )
    const existingIds = new Set(fromAttention.map((e) => e.effect_id))
    const additional = historyEffects.filter((h) => !existingIds.has(h.effect_id))
    return [...fromAttention, ...additional]
  }, [attentionEffects, historyEffects])

  const totalAttention = summary?.total_attention ?? attentionItems.length
  const totalHistory = summary?.total_history ?? historyItems.length

  const sortedAttention = useMemo(() => {
    return [...attentionItems].sort((a, b) => {
      const score = (effect: ChatEffect) => {
        if (effect.status === 'approved' || effect.status === 'executing') return 1
        if (effect.status === 'failed' && effect.failure?.retry_safe) return 2
        if (effect.status === 'failed') return 3
        return 4
      }
      return score(a) - score(b)
    })
  }, [attentionItems])

  const eligibleForClear = useMemo(() => {
    return sortedAttention.filter((effect) => effect.status === 'failed')
  }, [sortedAttention])

  const attentionSummaryText = useMemo(() => {
    if (summary) {
      return formatAttentionSummary(summary)
    }
    const recovering = sortedAttention.filter(
      (e) => e.status === 'approved' || e.status === 'executing',
    ).length
    const retryable = sortedAttention.filter((e) => e.status === 'failed' && e.failure?.retry_safe).length
    const terminal = sortedAttention.filter((e) => e.status === 'failed' && !e.failure?.retry_safe).length
    return formatAttentionSummary({
      recovering_active: recovering,
      retryable_failures: retryable,
      terminal_failures: terminal,
    })
  }, [summary, sortedAttention])

  const historySummaryText = useMemo(() => {
    const completed: Partial<Record<ChatEffect['capability_id'], number>> = {}
    for (const effect of historyItems) {
      if (effect.status === 'completed') {
        completed[effect.capability_id] = (completed[effect.capability_id] ?? 0) + 1
      }
    }
    return formatHistorySummary(completed)
  }, [historyItems])

  const handleDismiss = useCallback(
    (effect: ChatEffect) => {
      const currentIndex = sortedAttention.findIndex((e) => e.effect_id === effect.effect_id)
      const nextEffect = sortedAttention[currentIndex + 1] ?? sortedAttention[currentIndex - 1]
      onDismiss(effect)
      focusSoon(() => {
        if (nextEffect) {
          const nextElement = containerRef.current?.querySelector<HTMLButtonElement>(
            `[data-effect-id="${nextEffect.effect_id}"] button`,
          )
          if (nextElement) {
            nextElement.focus()
            return
          }
        }
        disclosureRef.current?.focus()
      })
    },
    [focusSoon, sortedAttention, onDismiss],
  )

  const handleClearResolved = useCallback(() => {
    if (onClearResolved) {
      onClearResolved()
      focusSoon(() => disclosureRef.current?.focus())
    }
  }, [focusSoon, onClearResolved])

  if (totalAttention === 0 && totalHistory === 0) {
    return null
  }

  return (
    <div className="chat-effect-history" ref={containerRef}>
      {announcement && (
        <div className="chat-effect-live-announcer" role="status" aria-live="polite">
          {announcement}
        </div>
      )}
      {totalAttention > 0 && (
        <section
          className={`chat-effect-tray ${isOpen ? 'is-expanded' : 'is-collapsed'}`}
          aria-labelledby={headingId}
        >
          <div className="chat-effect-tray-header">
            <button
              ref={disclosureRef}
              type="button"
              id={headingId}
              className="chat-effect-tray-disclosure"
              aria-expanded={isOpen}
              aria-label={`Attention required: ${attentionSummaryText}. ${isOpen ? 'Collapse' : 'Expand'} tray`}
              onClick={() => setIsOpen((prev) => !prev)}
            >
              <AlertTriangle size="var(--icon-inline)" aria-hidden="true" />
              <span>{attentionSummaryText}</span>
              {isOpen ? (
                <ChevronUp size="var(--icon-inline)" aria-hidden="true" />
              ) : (
                <ChevronDown size="var(--icon-inline)" aria-hidden="true" />
              )}
            </button>
            {isOpen && eligibleForClear.length >= 2 && onClearResolved && (
              <button
                type="button"
                className="secondary-action chat-effect-clear-btn"
                onClick={handleClearResolved}
                disabled={clearingResolved}
              >
                {clearingResolved ? 'Clearing…' : 'Clear resolved failures'}
              </button>
            )}
          </div>
          {isOpen && (
            <div className="chat-effect-tray-scroll" role="region" aria-label="Attention effects list">
              {sortedAttention.map((effect) => (
                <DurableEffectStatus
                  key={effect.effect_id}
                  effect={effect}
                  resuming={resumingEffectId === effect.effect_id}
                  resumeFailed={resumeErrorIds.has(effect.effect_id)}
                  dismissing={dismissingEffectId === effect.effect_id}
                  onResume={() => onResume(effect)}
                  onDismiss={() => handleDismiss(effect)}
                />
              ))}
            </div>
          )}
        </section>
      )}
      {totalHistory > 0 && (
        <details
          key={threadId ?? 'new-thread'}
          className="chat-effect-stack chat-effect-history-section"
          onToggle={(e) => {
            // SAFETY: target is the HTMLDetailsElement onToggle event
            const details = e.currentTarget as HTMLDetailsElement
            if (details.open && onOpenHistory) {
              onOpenHistory()
            }
          }}
        >
          <summary>
            <span>
              <strong>{historySummaryText}</strong>
              <small>Completed effects are collapsed to keep the conversation visible.</small>
            </span>
            <ChevronDown size="var(--icon-inline)" aria-hidden="true" />
          </summary>
          <div>
            {historyItems.map((effect) => (
              <DurableEffectStatus
                key={effect.effect_id}
                effect={effect}
                resuming={resumingEffectId === effect.effect_id}
                resumeFailed={resumeErrorIds.has(effect.effect_id)}
                onResume={() => onResume(effect)}
              />
            ))}
            {hasMoreHistory && onLoadMoreHistory && (
              <button
                type="button"
                className="secondary-action load-more-history-btn"
                onClick={onLoadMoreHistory}
                disabled={loadingHistory}
              >
                {loadingHistory ? 'Loading…' : 'Load older history'}
              </button>
            )}
          </div>
        </details>
      )}
    </div>
  )
}
