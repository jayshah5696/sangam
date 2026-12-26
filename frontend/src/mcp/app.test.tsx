// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { App } from '@modelcontextprotocol/ext-apps'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Workspace } from './contracts'
import {
  type ToolReply,
  deferred,
  failure,
  fakeServer,
  makeAssistantResult,
  makeDocument,
  makeProposal,
  makeWorkspace,
  reply,
} from './testing'

vi.mock('../components/MarkdownEditor', () => ({
  MarkdownEditor: (props: {
    value: string
    readOnly: boolean
    onChange: (value: string) => void
    onViewStateChange: (value: { anchor: number; head: number; scrollTop: number }) => void
  }) => (
    <>
      <textarea
        aria-label="Document content"
        value={props.value}
        readOnly={props.readOnly}
        onChange={(event) => props.onChange(event.target.value)}
      />
      <button onClick={() => props.onViewStateChange({ anchor: 2, head: 4, scrollTop: 0 })}>
        Move cursor
      </button>
    </>
  ),
}))
vi.mock('../components/RevisionMergeView', () => ({ RevisionComparison: () => null }))
vi.mock('./PdfPane', () => ({ PdfPane: () => null }))

let unmount = () => {}
beforeEach(() => {
  vi.useFakeTimers()
  vi.resetModules()
})
afterEach(() => {
  act(() => unmount())
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const flush = (milliseconds = 0) => act(() => vi.advanceTimersByTimeAsync(milliseconds))
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const editor = () => screen.getByLabelText<HTMLTextAreaElement>('Document content')
async function click(name: string | RegExp) {
  fireEvent.click(button(name))
  await flush()
}
function edit(value: string) {
  fireEvent.change(editor(), { target: { value } })
}

/** A server that stores one shared draft, with the handlers each test overrides. */
async function setup(initial: Partial<Workspace> = {}) {
  const server = fakeServer()
  let state = makeWorkspace(initial)
  const second = makeWorkspace({ workspace_id: 'w2', document: makeDocument('d2', 'Second', 'Second text') })
  const change = (next: Partial<Workspace>) => {
    state = { ...state, version: state.version + 1, ...next }
    return state
  }
  const commitSave = () =>
    change({ draft: null, document: { ...state.document, content: state.draft ?? state.document.content } })
  server.on('refresh', () => reply(state))
  server.on('checkpoint', ({ content }) => reply(change({ draft: content })))
  server.on('save', () => reply(commitSave()))
  server.on('discard', () => reply(change({ draft: null })))
  server.on('activate', () => reply(second))
  server.on('open', () => reply(second))
  server.on('proposal_list', () => reply({ items: [], next_offset: null }))

  let onToolResult: (event: { isError?: boolean; structuredContent?: Workspace }) => void = () => {}
  vi.spyOn(App.prototype, 'callServerTool').mockImplementation(server.callServerTool)
  vi.spyOn(App.prototype, 'connect').mockResolvedValue()
  vi.spyOn(App.prototype, 'close').mockResolvedValue()
  vi.spyOn(App.prototype, 'getHostContext').mockReturnValue(undefined)
  vi.spyOn(App.prototype, 'addEventListener').mockImplementation((_, handler) => {
    // SAFETY: The App listens only for tool results.
    onToolResult = handler as typeof onToolResult
  })
  document.body.innerHTML = '<div id="root"></div>'
  await act(async () => {
    const module = await import('./app')
    unmount = () => module.appRoot.unmount()
  })
  const push = async (workspace: Workspace) => {
    onToolResult({ structuredContent: workspace })
    await flush()
  }
  await push(state)
  return { server, push, change, commitSave, second, state: () => state }
}

it('does not report a shared conflict when the host pushes an in-flight Save', async () => {
  const app = await setup()
  edit('Mine')
  await flush(400)
  const saving = deferred<ToolReply>()
  app.server.on('save', () => saving.promise)
  await click('Save')
  const saved = app.commitSave()
  edit('Mine, and more')
  await app.push(saved)
  saving.resolve(reply(saved))
  await flush(400)
  expect(screen.queryByText('Shared draft changed')).toBeNull()
  expect(app.state().draft).toBe('Mine, and more')
})

it('recognizes a committed Save whose reply was lost and clears its error', async () => {
  const app = await setup()
  edit('Mine')
  await flush(400)
  app.server.on('save', () => {
    app.commitSave()
    throw new Error('Reply lost')
  })
  await click('Save')
  expect(screen.getByText('Reply lost')).toBeTruthy()
  edit('Mine, and more')
  await app.push(app.state())
  expect(screen.queryByText('Shared draft changed')).toBeNull()
  expect(screen.queryByText('Reply lost')).toBeNull()
  await flush(400)
  expect(app.state().draft).toBe('Mine, and more')
})

it('still reports a real shared change', async () => {
  const app = await setup()
  edit('Mine')
  await app.push(app.change({ draft: 'Theirs' }))
  expect(screen.getByText('Shared draft changed')).toBeTruthy()
  expect(editor().value).toBe('Mine')
})

it('drops a push for a document the user left while the push was queued', async () => {
  const app = await setup()
  const activating = deferred<ToolReply>()
  app.server.on('activate', () => activating.promise)
  fireEvent.click(screen.getByRole('tab', { name: 'Second' }))
  await flush()
  await app.push(app.state())
  activating.resolve(reply(app.second))
  await flush()
  expect(screen.getByRole('heading', { name: 'Second' })).toBeTruthy()
})

it('keeps a failed Save and its retry through background work', async () => {
  const app = await setup()
  edit('Mine')
  await flush(400)
  app.server.on('save', () => failure('unavailable', 'Save failed.'))
  await click('Save')
  app.server.on('refresh', () => failure('unavailable', 'Refresh failed.'))
  app.server.on('view', () => failure('unavailable', 'View failed.'))
  await click('Move cursor')
  await flush(5000)
  expect(app.server.count('view')).toBe(1)
  expect(screen.getByText('Save failed.')).toBeTruthy()
  expect(screen.queryByText('Refresh failed.')).toBeNull()

  edit('Mine, and more')
  await flush(400)
  expect(app.state().draft).toBe('Mine, and more')
  expect(screen.getByText('Save failed.')).toBeTruthy()

  const saves = app.server.count('save')
  await click('Retry action')
  expect(app.server.count('save')).toBe(saves + 1)
})

it('starts a fresh Save after the server rejects a retry that later edits made stale', async () => {
  const app = await setup()
  edit('Mine')
  await flush(400)
  app.server.on('save', () => failure('unavailable', 'Save failed.'))
  await click('Save')
  edit('Mine, and more')
  await flush(400)
  app.server.on('save', ({ expected_version }) =>
    expected_version === app.state().version
      ? reply(app.commitSave())
      : failure('revision_conflict', 'Draft changed in another view.'),
  )
  await click('Retry action')
  expect(screen.getByText('Draft changed in another view.')).toBeTruthy()
  await click('Retry action')
  expect(app.state().document.content).toBe('Mine, and more')
  expect(screen.queryByText(/^Draft|^Saving/)).toBeNull()
  expect(button('Save').disabled).toBe(true)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('clears a background failure when the same background work succeeds', async () => {
  const app = await setup()
  app.server.on('refresh', () => failure('unavailable', 'Refresh failed.'))
  await flush(5000)
  expect(screen.getByText('Could not refresh')).toBeTruthy()
  app.server.on('refresh', () => reply(app.state()))
  await flush(5000)
  expect(screen.queryByText('Refresh failed.')).toBeNull()
})

it('replaces the local text when shared edits are accepted, even if typing continued', async () => {
  const app = await setup()
  edit('Mine')
  await app.push(app.change({ draft: 'Theirs' }))
  await click('Resolve shared draft')
  const refreshing = deferred<ToolReply>()
  app.server.on('refresh', () => refreshing.promise)
  await click('Discard and reload')
  edit('Mine, typed late')
  refreshing.resolve(reply(app.state()))
  await flush(400)
  expect(editor().value).toBe('Theirs')
  expect(screen.queryByText('Shared draft changed')).toBeNull()
  expect(app.state().draft).toBe('Theirs')
})

it('keeps the shared conflict when the shared draft cannot be read', async () => {
  const app = await setup()
  edit('Mine')
  await app.push(app.change({ draft: 'Theirs' }))
  await click('Resolve shared draft')
  app.server.on('refresh', () => failure('unavailable', 'Offline.'))
  await click('Discard and reload')
  expect(screen.getByText('Shared draft changed')).toBeTruthy()
  expect(editor().value).toBe('Mine')
})

it('stops with an error instead of looping when edits cannot be backed up', async () => {
  const app = await setup()
  edit('Mine')
  await app.push(app.change({ can_update: false }))
  fireEvent.click(screen.getByRole('tab', { name: 'Second' }))
  await flush()
  expect(screen.getByText(/could not be added to the draft/)).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'First' })).toBeTruthy()
  expect(screen.getByText('Mine')).toBeTruthy()

  await click('Discard draft')
  await click('Discard and reload')
  expect(screen.getByText('Saved text')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Discard draft' })).toBeNull()
})

it('keeps the assistant open when the proposal document cannot be opened', async () => {
  const app = await setup({ assistant_request_key: 'k1' })
  const proposal = { ...makeProposal('p9', { document_id: 'd2' }), summary: 'elsewhere' }
  app.server.on('assistant_get', () => reply(makeAssistantResult({ run_id: null, proposals: [proposal] })))
  app.server.on('view', () => reply(app.state()))
  await click('Ask Sangam')
  await flush(1000)
  app.server.on('open', () => failure('unavailable', 'Open failed.'))
  await click('Review elsewhere')
  expect(screen.getByText('Open failed.')).toBeTruthy()
  expect(screen.getByRole('region', { name: 'AI chat' })).toBeTruthy()
  expect(screen.queryByRole('region', { name: 'Review suggested edits' })).toBeNull()
  expect(app.server.count('proposal_read')).toBe(0)

  app.server.on('open', () => reply(app.second))
  app.server.on('proposal_read', () => reply(proposal))
  app.server.on('revision_read', ({ revision_id }) => reply({ content: '', revision_id, next_offset: null }))
  await click('Retry action')
  expect(screen.getByRole('heading', { name: 'Second' })).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'elsewhere' })).toBeTruthy()
})

it('keeps guarding a created document until it is opened', async () => {
  const app = await setup()
  const created = {
    document_id: 'd2',
    current_revision_id: 'r1',
    created_revision_id: 'r1',
    operation_key: 'operation',
    resource_uri: 'sangam://document/d2',
  }
  app.server.on('document_create', () => reply(created))
  app.server.on('open', () => failure('unavailable', 'Open failed.'))
  await click('New document')
  fireEvent.change(screen.getByLabelText('Document title'), { target: { value: 'Second' } })
  await click('Create document')
  expect(screen.getByText('Open failed.')).toBeTruthy()

  fireEvent.click(screen.getByRole('tab', { name: 'Second' }))
  await flush()
  expect(app.server.count('activate')).toBe(0)
  expect(button('Open document')).toBeTruthy()

  app.server.on('open', () => reply(app.second))
  await click('Open document')
  expect(screen.getByRole('heading', { name: 'Second' })).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: 'First' }))
  await flush()
  expect(app.server.count('activate')).toBe(1)
})

it('shows Save, draft status, and Discard together or not at all', async () => {
  await setup({ draft: 'Backed up' })
  const visible = () => ({
    save: !button('Save').disabled,
    status: screen.queryByText('Draft saved')?.hidden === false,
    discard: screen.queryByRole('button', { name: 'Discard draft' }) !== null,
    editor: screen.queryByRole('region', { name: 'Document editor' }) !== null,
  })
  expect(visible()).toEqual({ save: true, status: true, discard: true, editor: true })
  await click('Suggested edits')
  expect(visible()).toEqual({ save: true, status: true, discard: true, editor: false })
  await click('Ask Sangam')
  expect(visible()).toEqual({ save: false, status: false, discard: false, editor: false })
  await click('New document')
  expect(visible()).toEqual({ save: false, status: false, discard: false, editor: false })
  expect(screen.queryByRole('region', { name: 'AI chat' })).toBeNull()
})
