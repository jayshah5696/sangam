// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Workspace } from './contracts'
import { ProposalReview } from './ProposalReview'
import {
  type ToolReply,
  appFor,
  deferred,
  failure,
  fakeServer,
  makeProposal,
  makeWorkspace,
  reply,
} from './testing'

vi.mock('../components/RevisionMergeView', () => ({ RevisionComparison: () => null }))

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function setup(initialProposalId: string | null = null) {
  const server = fakeServer()
  const app = appFor(server)
  const proposals = new Map(['p1', 'p2', 'p3'].map((id) => [id, makeProposal(id)]))
  const onClose = vi.fn()
  const onApplied = vi.fn(async () => {})
  const onUnsavedChange = vi.fn()
  server.on('proposal_list', ({ offset }) =>
    reply(
      offset === 0
        ? { items: [proposals.get('p1'), proposals.get('p2')], next_offset: 2 }
        : { items: [proposals.get('p3')], next_offset: null },
    ),
  )
  server.on('proposal_read', ({ proposal_id }) => reply(proposals.get(proposal_id)))
  server.on('revision_read', ({ revision_id }) =>
    reply({ content: 'Saved text', revision_id, next_offset: null }),
  )
  let props = {
    workspace: makeWorkspace(),
    active: true,
    initialContent: 'Saved text',
    initialProposalId,
  }
  const element = () => (
    <ProposalReview
      app={app}
      dirtyDocument={false}
      onApplied={onApplied}
      onClose={onClose}
      onUnsavedChange={onUnsavedChange}
      {...props}
    />
  )
  const view = render(element())
  function update(next: Partial<typeof props>) {
    props = { ...props, ...next }
    view.rerender(element())
  }
  return {
    server,
    proposals,
    onClose,
    onApplied,
    onUnsavedChange,
    update,
    async refreshTo(proposalVersion: string, workspace: Partial<Workspace> = {}) {
      update({ workspace: makeWorkspace({ proposal_version: proposalVersion, ...workspace }) })
      await flush()
    },
  }
}

const flush = () => act(() => vi.advanceTimersByTimeAsync(0))
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const heading = (name: string) => screen.queryByRole('heading', { name })
const wording = () => screen.getByLabelText<HTMLTextAreaElement>('Reviewed wording')
async function click(name: string | RegExp) {
  fireEvent.click(button(name))
  await flush()
}
function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

it('lets the user leave after abandoning an unconfirmed apply, keeping the review edits', async () => {
  const review = setup()
  await flush()
  await click(/Proposal p1/)
  type('Reviewed wording', 'Better wording')
  review.server.on('proposal_apply', () => failure('unavailable', 'Connection lost.', 'unknown'))
  await click('Apply suggested edit')
  expect(button('Retry apply').disabled).toBe(false)
  expect(button('Close review').disabled).toBe(true)

  await click('Stop retrying')
  expect(screen.queryByText('Change not confirmed')).toBeNull()
  expect(wording().value).toBe('Better wording')
  await click('Discard changes')
  expect(wording().value).toBe('Wording p1')
  await click('Close review')
  expect(review.onClose).toHaveBeenCalledOnce()
})

it('retries an unconfirmed apply with identical arguments', async () => {
  const review = setup()
  await flush()
  await click(/Proposal p1/)
  review.server.on('proposal_apply', () => failure('unavailable', 'Connection lost.', 'unknown'))
  await click('Apply suggested edit')
  await click('Retry apply')
  const attempts = review.server.actions.filter((action) => action.type === 'proposal_apply')
  expect(attempts).toHaveLength(2)
  expect(attempts[1]).toEqual(attempts[0])
})

it('does not offer a retry when an applied proposal cannot be read back', async () => {
  const review = setup()
  await flush()
  await click(/Proposal p1/)
  const applied = makeProposal('p1', { status: 'applied', applied_revision_id: 'r2' })
  review.server.on('proposal_apply', () => {
    review.server.on('proposal_read', () => failure('unavailable', 'Read failed.'))
    return reply(applied)
  })
  await click('Apply suggested edit')
  expect(screen.getByText('Suggested edit applied')).toBeTruthy()
  expect(screen.getByText('Could not refresh suggested edits')).toBeTruthy()
  expect(screen.queryByText('Change failed')).toBeNull()
  expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull()
  expect(review.onApplied).toHaveBeenCalledOnce()
  expect(button('Close review').disabled).toBe(false)
})

it('cannot create a proposal twice when the created proposal cannot be read back', async () => {
  const review = setup()
  await flush()
  await click('New suggested edit')
  type('Summary', 'Clarify')
  review.server.on('proposal_create', () => {
    review.server.on('proposal_read', () => failure('unavailable', 'Read failed.'))
    return reply(makeProposal('p4'))
  })
  await click('Create suggested edit')
  expect(screen.queryByRole('button', { name: 'Create suggested edit' })).toBeNull()
  expect(review.onUnsavedChange).toHaveBeenLastCalledWith(false)
})

it('opens a requested proposal once and never pulls the user back to it', async () => {
  const review = setup('p1')
  await flush()
  expect(heading('Proposal p1')).toBeTruthy()

  await click(/Proposal p2/)
  await review.refreshTo('1:2')
  expect(heading('Proposal p2')).toBeTruthy()

  await click('New suggested edit')
  type('Summary', 'Mine')
  await review.refreshTo('1:3')
  expect(screen.getByLabelText<HTMLInputElement>('Summary').value).toBe('Mine')
})

it('opens the same proposal again when it is requested after the review was closed', async () => {
  const review = setup('p1')
  await flush()
  await click(/Proposal p2/)
  review.update({ active: false, initialProposalId: null })
  await flush()
  review.update({ active: true, initialProposalId: 'p1' })
  await flush()
  expect(heading('Proposal p1')).toBeTruthy()
})

it('opens a proposal that was requested while another action was running', async () => {
  const review = setup()
  await flush()
  const slow = deferred<ToolReply>()
  review.server.on('proposal_list', () => slow.promise)
  await click('Refresh suggested edits')
  review.update({ initialProposalId: 'p2' })
  await flush()
  expect(heading('Proposal p2')).toBeNull()
  slow.resolve(reply({ items: [review.proposals.get('p1')], next_offset: null }))
  await flush()
  expect(heading('Proposal p2')).toBeTruthy()
})

it('keeps loaded pages when a background refresh finishes late or runs again', async () => {
  const review = setup()
  await flush()
  const stale = deferred<ToolReply>()
  const first = () =>
    reply({ items: [review.proposals.get('p1'), review.proposals.get('p2')], next_offset: 2 })
  review.server.on('proposal_list', ({ offset }) =>
    offset === 0 ? stale.promise : reply({ items: [review.proposals.get('p3')], next_offset: null }),
  )
  await review.refreshTo('1:2')
  await click('More suggested edits')
  stale.resolve(first())
  await flush()
  expect(button(/Proposal p3/)).toBeTruthy()

  review.server.on('proposal_list', first)
  await review.refreshTo('1:3')
  expect(button(/Proposal p3/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'More suggested edits' })).toBeNull()
})

it('does not mark an untouched new proposal as edited when the document changes', async () => {
  const review = setup()
  await flush()
  await click('New suggested edit')
  review.update({ initialContent: 'Text from another view' })
  await flush()
  expect(review.onUnsavedChange).toHaveBeenLastCalledWith(false)
  expect(button('Close review').disabled).toBe(false)
  type('Suggested content', 'Changed')
  expect(review.onUnsavedChange).toHaveBeenLastCalledWith(true)
})

it('reports a proposal that changed elsewhere without replacing the review edits', async () => {
  const review = setup()
  await flush()
  await click(/Proposal p1/)
  type('Reviewed wording', 'Mine')
  review.proposals.set('p1', makeProposal('p1', { status: 'dismissed' }))
  await review.refreshTo('1:2')
  expect(screen.getByText('This suggested edit changed while you were reviewing')).toBeTruthy()
  expect(wording().value).toBe('Mine')
})
