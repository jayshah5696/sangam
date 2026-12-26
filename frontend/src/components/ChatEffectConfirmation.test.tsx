// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatEffect } from '../api'
import { describeEffectReview } from '../chatEffectCopy'
import { ChatEffectConfirmation } from './ChatEffectConfirmation'

afterEach(cleanup)

const effect: ChatEffect = {
  effect_id: 'eff_project',
  thread_id: 'thread_1',
  requested_by: 'human:jay',
  capability_id: 'update_project',
  capability_version: 1,
  argument_digest: 'a'.repeat(64),
  preview: { change: { kind: 'create_project', name: 'Atlas', create_brief: false } },
  effect_class: 'write',
  risk: 'workspace',
  status: 'pending_approval',
  expires_at: '2026-08-23T12:00:00Z',
  resource_type: null,
  resource_id: null,
  result: null,
  failure: null,
  created_at: '2026-08-23T11:00:00Z',
  decided_at: null,
  completed_at: null,
}

function renderCard(props: { pending?: boolean; error?: boolean; external?: boolean } = {}) {
  const review = describeEffectReview(effect)
  if (!review) throw new Error('fixture preview must parse')
  const onApprove = vi.fn()
  const onCancel = vi.fn()
  render(
    <ChatEffectConfirmation
      effect={props.external ? { ...effect, effect_class: 'external', risk: 'external' } : effect}
      review={review}
      pending={props.pending ?? false}
      error={props.error ?? false}
      onApprove={onApprove}
      onCancel={onCancel}
    />,
  )
  return { onApprove, onCancel }
}

describe('ChatEffectConfirmation', () => {
  it('says when a change can reach publication readers', () => {
    renderCard()
    expect(screen.queryByText(/readers can see/)).toBeNull()
    cleanup()
    renderCard({ external: true })
    expect(screen.getByText('This changes what readers can see.')).toBeTruthy()
  })

  it('names the exact change and lets the reviewer approve or cancel it', () => {
    const { onApprove, onCancel } = renderCard()

    expect(screen.getByRole('alertdialog', { name: /Create project "Atlas"/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onApprove).toHaveBeenCalledOnce()
    expect(onCancel).toHaveBeenCalledOnce()
  })

  it('announces a failed decision and blocks a second one while one is in flight', () => {
    renderCard({ pending: true, error: true })

    expect(screen.getByRole('alert').textContent).toContain('could not be saved')
    expect(screen.getByRole('button', { name: 'Applying…' }).hasAttribute('disabled')).toBe(true)
  })
})
