// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AssistantResult, AssistantSelection, ConversationPage, Workspace } from './contracts'
import { AssistantPane } from './AssistantPane'
import {
  type ToolReply,
  appFor,
  deferred,
  failure,
  fakeServer,
  makeAssistantResult,
  makeWorkspace,
  reply,
} from './testing'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const passage: AssistantSelection = { text: 'Saved', pdf_page_number: null, revision_id: 'r1' }

function setup(initial: Partial<Workspace> = {}) {
  const server = fakeServer()
  const app = appFor(server)
  const onUnsavedChange = vi.fn()
  const onClose = vi.fn()
  let props = { workspace: makeWorkspace(initial), dirtyDocument: false, selection: passage }
  const element = () => (
    <AssistantPane
      app={app}
      active
      onAccepted={async () => {}}
      onReview={async () => {}}
      onClose={onClose}
      onUnsavedChange={onUnsavedChange}
      {...props}
    />
  )
  const view = render(element())
  return {
    server,
    onUnsavedChange,
    onClose,
    update(next: Partial<typeof props>) {
      props = { ...props, ...next }
      view.rerender(element())
    },
  }
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const contextSelect = () => screen.getByLabelText<HTMLSelectElement>('Assistant context')
const flush = (milliseconds = 0) => act(() => vi.advanceTimersByTimeAsync(milliseconds))
async function click(name: string) {
  fireEvent.click(button(name))
  await flush()
}

function messages(ids: string[], nextCursor: string | null = null): ConversationPage {
  return {
    conversation_id: 'c1',
    items: ids.map((id) => ({ item_id: id, role: 'user', text: `text ${id}`, offset: 0, next_offset: null })),
    next_cursor: nextCursor,
  }
}

async function failSubmission({ server }: ReturnType<typeof setup>, outcome: 'rejected' | 'unknown') {
  server.on('assistant_submit', () => failure('unavailable', 'Connection lost.', outcome))
  fireEvent.change(screen.getByLabelText('Message to Sangam'), { target: { value: 'Explain this' } })
  await click('Send message')
}

it('releases the pane after an unconfirmed submission is discarded, keeping the message', async () => {
  const pane = setup()
  await failSubmission(pane, 'unknown')
  expect(screen.getByText('Submission not confirmed')).toBeTruthy()
  expect(button('Close assistant').disabled).toBe(true)

  await click('Discard unconfirmed submission')
  expect(screen.queryByText('Submission not confirmed')).toBeNull()
  expect(screen.getByLabelText<HTMLTextAreaElement>('Message to Sangam').value).toBe('Explain this')

  await click('Discard message')
  expect(pane.onUnsavedChange).toHaveBeenLastCalledWith(false)
  await click('Close assistant')
  expect(pane.onClose).toHaveBeenCalledOnce()
})

it('retries an unconfirmed submission with the same key only after checking for acceptance', async () => {
  const pane = setup()
  await failSubmission(pane, 'unknown')
  pane.server.on('assistant_get', () => failure('not_found', 'Unknown request.'))
  await click('Retry submission')
  const submissions = pane.server.actions.filter((action) => action.type === 'assistant_submit')
  expect(pane.server.count('assistant_get')).toBe(1)
  expect(submissions).toHaveLength(2)
  expect(submissions[1]).toEqual(submissions[0])
})

it('returns to drafting without a retry when the server rejects the submission', async () => {
  await failSubmission(setup(), 'rejected')
  expect(screen.queryByRole('button', { name: 'Retry submission' })).toBeNull()
  expect(button('Send message').disabled).toBe(false)
})

it('falls back to the active document when the selected passage becomes unavailable', async () => {
  const pane = setup()
  fireEvent.change(contextSelect(), { target: { value: 'selection' } })
  expect(contextSelect().value).toBe('selection')
  pane.update({ dirtyDocument: true })
  expect(contextSelect().value).toBe('active')

  pane.server.on('assistant_submit', () => reply(makeAssistantResult({ run_id: null })))
  fireEvent.change(screen.getByLabelText('Message to Sangam'), { target: { value: 'Explain' } })
  await click('Send message')
  expect(pane.server.actions).toContainEqual(expect.objectContaining({ selection_text: '' }))
})

it('ignores a refresh failure that started before a user action', async () => {
  const stale = deferred<ToolReply>()
  const older = deferred<ToolReply>()
  const pane = setup()
  pane.server.on('assistant_get', () => reply(makeAssistantResult({ status: 'running' })))
  pane.server.on('assistant_messages', (action) =>
    action.cursor ? older.promise : reply(messages(['b'], 'older')),
  )
  pane.update({ workspace: makeWorkspace({ assistant_request_key: 'k1' }) })
  await flush(1000)
  pane.server.on('assistant_get', () => stale.promise)
  await flush(1000)
  fireEvent.click(button('Older messages'))
  stale.reject(new Error('Stale poll failure'))
  await flush()
  expect(screen.queryByText('Stale poll failure')).toBeNull()
  older.resolve(reply(messages(['a'])))
  await flush()
  expect(screen.getByText('text a')).toBeTruthy()
})

it('keeps older messages loaded while the assistant is still running', async () => {
  const stale = deferred<ToolReply>()
  const running = () => reply(makeAssistantResult({ status: 'running' }))
  const pane = setup({ assistant_request_key: 'k1' })
  pane.server.on('assistant_get', running)
  pane.server.on('assistant_messages', (action) =>
    reply(action.cursor ? messages(['a']) : messages(['b'], 'older')),
  )
  await flush(1000)
  pane.server.on('assistant_get', () => stale.promise)
  await flush(1000)
  await click('Older messages')
  stale.resolve(running())
  await flush()
  expect(screen.getByText('text a')).toBeTruthy()
  pane.server.on('assistant_get', running)
  await flush(3000)
  expect(screen.getByText('text a')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Older messages' })).toBeNull()
})

it('applies a status change that arrives while another read is in flight', async () => {
  const slow = deferred<ToolReply>()
  const answer = (status: AssistantResult['status']) => reply(makeAssistantResult({ status, run_id: null }))
  const pane = setup()
  pane.server.on('assistant_get', () => answer('needs_review'))
  pane.update({ workspace: makeWorkspace({ assistant_request_key: 'k1', assistant_status: 'needs_review' }) })
  await flush()
  expect(screen.getByText('Review required')).toBeTruthy()

  pane.server.on('assistant_get', () => slow.promise)
  pane.update({ workspace: makeWorkspace({ assistant_request_key: 'k1', assistant_status: 'running' }) })
  await flush()
  pane.server.on('assistant_get', () => answer('completed'))
  pane.update({ workspace: makeWorkspace({ assistant_request_key: 'k1', assistant_status: 'completed' }) })
  await flush()
  slow.resolve(answer('needs_review'))
  await flush(1000)
  expect(screen.getByText('Assistant turn completed')).toBeTruthy()
})

it('applies a read that finishes after the workspace announces the same completion', async () => {
  const completing = deferred<ToolReply>()
  const pane = setup()
  pane.server.on('assistant_get', () => completing.promise)
  pane.update({ workspace: makeWorkspace({ assistant_request_key: 'k1', assistant_status: 'running' }) })
  await flush()
  pane.server.on('assistant_get', () => deferred<ToolReply>().promise)
  pane.update({ workspace: makeWorkspace({ assistant_request_key: 'k1', assistant_status: 'completed' }) })
  completing.resolve(reply(makeAssistantResult({ run_id: null })))
  await flush()
  expect(screen.getByText('Assistant turn completed')).toBeTruthy()
})

it('drops a read for a request that a newer request replaced', async () => {
  const slow = deferred<ToolReply>()
  const pane = setup({ assistant_request_key: 'k1' })
  pane.server.on('assistant_get', () => slow.promise)
  await flush(1000)
  pane.server.on('assistant_get', () => reply(makeAssistantResult({ request_key: 'k2', run_id: null })))
  pane.update({ workspace: makeWorkspace({ assistant_request_key: 'k2' }) })
  slow.resolve(reply(makeAssistantResult({ status: 'failed', run_id: null })))
  await flush()
  expect(screen.queryByText('Assistant request failed')).toBeNull()
  await flush(1000)
  expect(screen.getByText('Assistant turn completed')).toBeTruthy()
})
