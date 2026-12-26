import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatEffect } from '../../api'
import { EffectReviewController, type EffectReviewResult } from './effectReviewController'

function effect(id: string, overrides: Partial<ChatEffect> = {}): ChatEffect {
  return {
    effect_id: id,
    thread_id: 'thread_1',
    requested_by: 'human:test',
    capability_id: 'create_document',
    capability_version: 1,
    argument_digest: `digest-${id}`,
    preview: { title: id, content: 'Body', content_type: 'text/markdown' },
    effect_class: 'write',
    risk: 'workspace',
    status: 'pending_approval',
    expires_at: '2030-01-01T00:00:00Z',
    resource_type: null,
    resource_id: null,
    result: null,
    failure: null,
    created_at: '2026-01-01T00:00:00Z',
    decided_at: null,
    completed_at: null,
    ...overrides,
  }
}

const requestOf = (id: string) => ({ effect_id: id, argument_digest: `digest-${id}` })

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: Error) => void = () => undefined
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

type Decision = { client_result: EffectReviewResult }

const getEffect = vi.fn<(id: string) => Promise<ChatEffect>>()
const decide = vi.fn<(effect: ChatEffect, verdict: 'approve' | 'deny') => Promise<Decision>>()
const mayAutoApprove = vi.fn<(effect: ChatEffect) => Promise<boolean>>()
const onPresent = vi.fn()
const onApplied = vi.fn()
const onSettled = vi.fn()
let reviews: EffectReviewController

beforeEach(() => {
  vi.resetAllMocks()
  getEffect.mockImplementation(async (id) => effect(id))
  decide.mockResolvedValue({ client_result: { approved: true } })
  mayAutoApprove.mockResolvedValue(false)
  reviews = new EffectReviewController({
    getEffect,
    decide,
    mayAutoApprove,
    onPresent,
    onApplied,
    onSettled,
  })
})

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function shownEffect() {
  const state = reviews.getState()
  return 'review' in state ? state.review.effect.effect_id : null
}

describe('review requests', () => {
  it('shows an effect once when the list and the agent report it together', async () => {
    const answer = reviews.request(requestOf('eff_1'))
    void reviews.offer([effect('eff_1')])
    await flush()
    expect(onPresent).toHaveBeenCalledOnce()
    await reviews.decide('approve')
    await expect(answer).resolves.toEqual({ approved: true })
    expect(onApplied).toHaveBeenCalledOnce()
    expect(reviews.getState()).toEqual({ phase: 'idle' })
  })

  it('answers a request for an effect that was already decided instead of waiting forever', async () => {
    await reviews.offer([effect('eff_1')])
    await reviews.decide('approve')
    await expect(reviews.request(requestOf('eff_1'))).resolves.toEqual({ approved: true })
    expect(reviews.getState()).toEqual({ phase: 'idle' })
  })

  it('answers the older of two requests for the same effect', async () => {
    const first = reviews.request(requestOf('eff_1'))
    await flush()
    const second = reviews.request(requestOf('eff_1'))
    await expect(first).resolves.toMatchObject({ status: 'cancelled' })
    await reviews.decide('approve')
    await expect(second).resolves.toEqual({ approved: true })
  })

  it('returns to an open request after a newer one is decided', async () => {
    const first = reviews.request(requestOf('eff_1'))
    await flush()
    const second = reviews.request(requestOf('eff_2'))
    await flush()
    expect(shownEffect()).toBe('eff_2')
    await reviews.decide('approve')
    await expect(second).resolves.toEqual({ approved: true })
    expect(shownEffect()).toBe('eff_1')
    await reviews.decide('approve')
    await expect(first).resolves.toEqual({ approved: true })
  })

  it('does not replace a card whose decision is being sent', async () => {
    const decision = deferred<Decision>()
    decide.mockReturnValueOnce(decision.promise)
    const first = reviews.request(requestOf('eff_1'))
    await flush()
    void reviews.decide('approve')
    void reviews.request(requestOf('eff_2'))
    await flush()
    expect(reviews.getState()).toMatchObject({ phase: 'deciding' })
    expect(shownEffect()).toBe('eff_1')
    decision.resolve({ client_result: { approved: true } })
    await expect(first).resolves.toEqual({ approved: true })
    expect(shownEffect()).toBe('eff_2')
  })

  it('does not let an unreadable effect hide the next one', async () => {
    const effects = [effect('eff_1', { preview: {} }), effect('eff_2')]
    await reviews.offer(effects)
    expect(reviews.getState()).toEqual({ phase: 'idle' })
    await reviews.offer(effects)
    expect(shownEffect()).toBe('eff_2')
  })
})

describe('automatic approval', () => {
  beforeEach(() => mayAutoApprove.mockResolvedValue(true))

  it('approves once when the list and the agent report the effect together', async () => {
    const [answer] = await Promise.all([
      reviews.request(requestOf('eff_1')),
      reviews.offer([effect('eff_1')]),
    ])
    expect(answer).toEqual({ approved: true })
    expect(decide).toHaveBeenCalledOnce()
  })

  it('asks the person after a failure instead of approving again and again', async () => {
    decide.mockRejectedValue(new Error('unavailable'))
    await reviews.offer([effect('eff_1')])
    expect(reviews.getState()).toMatchObject({ phase: 'reviewing', failed: true })
    await reviews.offer([effect('eff_1')])
    reviews.leaveThread()
    await reviews.offer([effect('eff_1')])
    expect(decide).toHaveBeenCalledOnce()
    expect(shownEffect()).toBe('eff_1')
  })

  it('reports what the server did when only the response was lost', async () => {
    decide.mockRejectedValue(new Error('connection reset'))
    getEffect
      .mockResolvedValueOnce(effect('eff_1'))
      .mockResolvedValueOnce(effect('eff_1', { status: 'completed', result: { title: 'Made' } }))
    await expect(reviews.request(requestOf('eff_1'))).resolves.toMatchObject({
      approved: true,
      title: 'Made',
    })
    expect(reviews.getState()).toEqual({ phase: 'idle' })
  })
})

describe('unconfirmed decisions', () => {
  it('returns to the card with an error while the effect still waits', async () => {
    decide.mockRejectedValueOnce(new Error('unavailable'))
    await reviews.offer([effect('eff_1')])
    const phases: string[] = []
    reviews.subscribe(() => phases.push(reviews.getState().phase))
    await reviews.decide('approve')
    expect(phases).toEqual(['deciding', 'reconciling', 'reviewing'])
    expect(reviews.getState()).toMatchObject({ phase: 'reviewing', failed: true })
  })

  it('sends one decision for a double click', async () => {
    await reviews.offer([effect('eff_1')])
    await Promise.all([reviews.decide('approve'), reviews.decide('approve')])
    expect(decide).toHaveBeenCalledOnce()
  })
})

describe('leaving a thread', () => {
  it('answers open requests as cancelled and does not offer their effects again', async () => {
    const answer = reviews.request(requestOf('eff_1'))
    await flush()
    reviews.leaveThread(['eff_1'])
    await expect(answer).resolves.toEqual({ approved: false, status: 'cancelled' })
    await reviews.offer([effect('eff_1')])
    expect(reviews.getState()).toEqual({ phase: 'idle' })
  })

  it.each([
    ['confirmed', () => Promise.resolve({ client_result: { approved: true } })],
    ['lost', () => Promise.reject(new Error('unavailable'))],
  ])('keeps the new thread’s card when an old decision is %s late', async (_name, settle) => {
    const old = deferred<Decision>()
    decide.mockReturnValueOnce(old.promise)
    await reviews.offer([effect('eff_1')])
    const deciding = reviews.decide('approve')
    reviews.leaveThread(['eff_1'])
    await reviews.offer([effect('eff_2', { thread_id: 'thread_2' })])
    settle().then(old.resolve, old.reject)
    await deciding
    expect(reviews.getState()).toMatchObject({ phase: 'reviewing', failed: false })
    expect(shownEffect()).toBe('eff_2')
  })

  it('cancels a request that was still loading its effect', async () => {
    const loading = deferred<ChatEffect>()
    getEffect.mockReturnValueOnce(loading.promise)
    const answer = reviews.request(requestOf('eff_1'))
    reviews.leaveThread()
    loading.resolve(effect('eff_1'))
    await expect(answer).resolves.toMatchObject({ status: 'cancelled' })
    expect(onPresent).not.toHaveBeenCalled()
  })
})
