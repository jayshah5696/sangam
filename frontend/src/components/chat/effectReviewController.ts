import type { ChatEffect, JsonPayload } from '../../api'
import { reviewViewFor, type PendingReview } from './PendingReviewCard'

export type EffectReviewResult = Record<string, JsonPayload>

/**
 * What the one review card of the open thread is doing.
 *
 * `idle` to `reviewing` or `autoApproving`; `reviewing` to `deciding`; a decision the server
 * did not confirm goes through `reconciling`, and returns to `reviewing` with an error when
 * the effect still waits.
 */
export type EffectReviewState =
  | { phase: 'idle' }
  | { phase: 'autoApproving'; effectId: string }
  | { phase: 'reviewing'; review: PendingReview; failed: boolean }
  | { phase: 'deciding'; review: PendingReview }
  | { phase: 'reconciling'; review: PendingReview }

export type EffectReviewOptions = {
  getEffect: (effectId: string) => Promise<ChatEffect>
  decide: (
    effect: ChatEffect,
    verdict: 'approve' | 'deny',
    reason?: string,
  ) => Promise<{ client_result: EffectReviewResult }>
  /** Whether the permission mode lets the browser approve this effect without asking. */
  mayAutoApprove: (effect: ChatEffect) => Promise<boolean>
  /** A review card opened. */
  onPresent: (effect: ChatEffect, review: PendingReview) => void
  /** The person approved the effect and it was applied, in whichever thread it belongs to. */
  onApplied: (effect: ChatEffect, result: EffectReviewResult) => void
  /** The effect no longer waits for a decision. */
  onSettled: (effect: ChatEffect) => void
}

type Waiter = { effect: ChatEffect; resolve: (result: EffectReviewResult) => void }

const idle: EffectReviewState = { phase: 'idle' }
const cancelled = { approved: false, status: 'cancelled' } satisfies EffectReviewResult

/** The client-tool result for an effect that was decided somewhere other than this card. */
function resultOf(effect: ChatEffect) {
  return {
    ...effect.result,
    approved: effect.status === 'completed',
    status: effect.status,
    failure:
      effect.failure ??
      (effect.status === 'failed'
        ? { code: 'effect_failed', message: 'The effect could not be completed.', retry_safe: false }
        : null),
  } satisfies EffectReviewResult
}

/**
 * Decides which pending effect of a chat thread is on screen, and answers the agent about it.
 *
 * Two sources report pending effects: the agent's client tool, which waits for an answer, and
 * the thread's effect list. Both go through this class, so an effect is approved or shown once.
 * Every asynchronous step remembers the thread it started in. After a thread switch, a late
 * response still settles its own effect, but never touches the card of the new thread.
 */
export class EffectReviewController {
  private state: EffectReviewState = idle
  private thread = 0
  private readonly listeners = new Set<() => void>()
  private readonly settled = new Map<string, EffectReviewResult>()
  private readonly needsPerson = new Set<string>()
  private readonly unreadable = new Set<string>()
  private readonly waiters = new Map<string, Waiter>()
  private readonly approvals = new Map<string, Promise<EffectReviewResult | null>>()

  constructor(private readonly options: EffectReviewOptions) {}

  getState = () => this.state

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  /** Answer the agent's request to review one effect. */
  request = async (params: { effect_id?: string; argument_digest?: string }): Promise<EffectReviewResult> => {
    const { effect_id: effectId, argument_digest: digest } = params
    if (!effectId || !digest) return { approved: false, error: 'Invalid effect review request' }
    const thread = this.thread
    const effect = await this.options.getEffect(effectId)
    if (thread !== this.thread) return cancelled
    if (effect.argument_digest !== digest)
      return { approved: false, error: 'Effect review request no longer matches' }
    if (effect.status === 'completed') return { ...effect.result, approved: true }
    if (effect.status !== 'pending_approval') return { approved: false, error: `Effect is ${effect.status}` }
    const result = await this.autoApproveIfAllowed(effect)
    if (result) return result
    if (thread !== this.thread) return cancelled
    const closed = this.settled.get(effectId)
    if (closed) return closed
    if (!reviewViewFor(effect)) return { approved: false, error: `Effect is ${effect.status}` }
    return new Promise((resolve) => {
      this.waiters.get(effectId)?.resolve(cancelled)
      this.waiters.set(effectId, { effect, resolve })
      this.present(effect)
    })
  }

  /** Take the thread's effect list, and open or approve the first effect that still waits. */
  offer = async (effects: ChatEffect[]) => {
    if (this.state.phase !== 'idle') return
    const effect = effects.find(
      ({ effect_id: id, status }) =>
        status === 'pending_approval' && !this.settled.has(id) && !this.unreadable.has(id),
    )
    if (!effect) return
    const thread = this.thread
    if (await this.autoApproveIfAllowed(effect)) return
    if (thread === this.thread && this.state.phase === 'idle') this.present(effect)
  }

  /** Send the person's decision about the card on screen. */
  decide = async (verdict: 'approve' | 'deny') => {
    if (this.state.phase !== 'reviewing') return
    const { review } = this.state
    const thread = this.thread
    this.move({ phase: 'deciding', review })
    const decision = await this.options.decide(review.effect, verdict).catch(() => null)
    if (decision) {
      this.settle(thread, review.effect, decision.client_result)
      if (verdict === 'approve') this.options.onApplied(review.effect, decision.client_result)
      return
    }
    if (thread === this.thread) this.move({ phase: 'reconciling', review })
    const result = await this.reconcile(thread, review.effect)
    if (!result && thread === this.thread) this.move({ phase: 'reviewing', review, failed: true })
  }

  /**
   * Leave the thread. The agent hears that its open requests were cancelled, and `pendingIds`
   * are not offered again.
   */
  leaveThread = (pendingIds: string[] = []) => {
    this.thread += 1
    for (const id of pendingIds) this.settled.set(id, cancelled)
    const waiting = [...this.waiters.values()]
    this.waiters.clear()
    for (const { resolve } of waiting) resolve(cancelled)
    this.move(idle)
  }

  /** The approved result, or null when a person has to decide. */
  private async autoApproveIfAllowed(effect: ChatEffect): Promise<EffectReviewResult | null> {
    const id = effect.effect_id
    const thread = this.thread
    if (this.needsPerson.has(id) || this.settled.has(id)) return null
    if (!(await this.options.mayAutoApprove(effect))) return null
    if (thread !== this.thread || this.needsPerson.has(id) || this.settled.has(id)) return null
    const open = this.approvals.get(id)
    if (open) return open
    const approval = this.autoApprove(thread, effect).finally(() => this.approvals.delete(id))
    this.approvals.set(id, approval)
    return approval
  }

  /** Approve once. An effect the server did not approve waits for a person instead of another attempt. */
  private async autoApprove(thread: number, effect: ChatEffect): Promise<EffectReviewResult | null> {
    if (this.state.phase === 'idle') this.move({ phase: 'autoApproving', effectId: effect.effect_id })
    const decision = await this.options.decide(effect, 'approve', 'YOLO autonomy mode').catch(() => null)
    if (decision) {
      this.settle(thread, effect, decision.client_result)
      return decision.client_result
    }
    this.needsPerson.add(effect.effect_id)
    const result = await this.reconcile(thread, effect)
    if (!result && thread === this.thread) {
      if (this.isAbout(effect)) this.move(idle)
      this.present(effect)
      this.presentNextRequest()
    }
    return result
  }

  /** After an unconfirmed decision, ask the server. Null means the effect still waits, or is unknown. */
  private async reconcile(thread: number, effect: ChatEffect): Promise<EffectReviewResult | null> {
    const current = await this.options.getEffect(effect.effect_id).catch(() => null)
    if (!current || current.status === 'pending_approval') return null
    const result = resultOf(current)
    this.settle(thread, current, result)
    return result
  }

  /** Close an effect everywhere: its waiting request, its card, and the thread's list. */
  private settle(thread: number, effect: ChatEffect, result: EffectReviewResult) {
    this.settled.set(effect.effect_id, result)
    this.waiters.get(effect.effect_id)?.resolve(result)
    this.waiters.delete(effect.effect_id)
    this.options.onSettled(effect)
    if (thread !== this.thread || !this.isAbout(effect)) return
    this.move(idle)
    this.presentNextRequest()
  }

  private presentNextRequest() {
    const [next] = this.waiters.values()
    if (next && this.state.phase === 'idle') this.present(next.effect)
  }

  /**
   * Put an effect on the card. An open card gives way to a newer request and returns after it.
   * A decision that is being sent does not: the newer request then waits for its turn.
   */
  private present(effect: ChatEffect) {
    const { phase } = this.state
    if ((phase !== 'idle' && phase !== 'reviewing') || this.isAbout(effect)) return
    const view = reviewViewFor(effect)
    if (!view) {
      this.unreadable.add(effect.effect_id)
      return
    }
    const review = { effect, view }
    this.options.onPresent(effect, review)
    this.move({ phase: 'reviewing', review, failed: this.needsPerson.has(effect.effect_id) })
  }

  private isAbout(effect: ChatEffect) {
    if (this.state.phase === 'idle') return false
    if (this.state.phase === 'autoApproving') return this.state.effectId === effect.effect_id
    return this.state.review.effect.effect_id === effect.effect_id
  }

  private move(state: EffectReviewState) {
    if (this.state === state) return
    this.state = state
    for (const listener of this.listeners) listener()
  }
}
