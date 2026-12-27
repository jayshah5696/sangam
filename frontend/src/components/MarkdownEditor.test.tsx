// @vitest-environment jsdom

import { acceptCompletion, currentCompletions } from '@codemirror/autocomplete'
import { EditorView } from '@codemirror/view'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, type DocumentSummary } from '../api'
import { MarkdownEditor } from './MarkdownEditor'

const mocks = vi.hoisted(() => ({ findDocumentsByName: vi.fn() }))
vi.mock('../api', async (original) => ({ ...(await original<object>()), api: mocks }))

const firstDocument: DocumentSummary = {
  document_id: 'doc-1',
  title: 'First Document',
  content_type: 'text/markdown',
  path: 'notes/first.md',
  current_revision_id: 'rev-1',
  content_hash: 'h1',
  size_bytes: 10,
  materialization_state: 'clean',
  file_hash: null,
  deleted: false,
  created_by: 'u1',
  created_at: '2026-09-30T00:00:00Z',
  updated_at: '2026-09-30T00:00:00Z',
  updated_by: 'u1',
  updated_by_name: 'User 1',
  revision_summary: null,
  category: null,
  metadata_version: 1,
  trust_level: 'untrusted',
  trust_version: 1,
  tags: [],
  search_snippet: null,
  pdf_page_count: null,
  pdf_extraction_status: null,
  pdf_extraction_error: null,
  supersedes_document_id: null,
}
const secondDocument = { ...firstDocument, document_id: 'doc-2', title: 'Second', path: 'private/unique.md' }

function openEditor(props: Partial<React.ComponentProps<typeof MarkdownEditor>> = {}) {
  const result = render(<MarkdownEditor value="" onChange={() => undefined} {...props} />)
  const view = EditorView.findFromDOM(result.container.querySelector<HTMLElement>('.cm-editor')!)!
  view.focus()
  return { ...result, view }
}
function type(view: EditorView, text: string) {
  const pos = view.state.selection.main.head
  view.dispatch({
    changes: { from: pos, insert: text },
    selection: { anchor: pos + text.length },
    userEvent: 'input.type',
  })
}
const labels = (view: EditorView) => currentCompletions(view.state).map((option) => option.label)

beforeEach(() => mocks.findDocumentsByName.mockResolvedValue([]))
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('MarkdownEditor link completion', () => {
  it('requests recent documents at [[, excludes the current document, and inserts the selected link', async () => {
    mocks.findDocumentsByName.mockResolvedValue([firstDocument, secondDocument])
    const { view } = openEditor({ currentDocumentId: firstDocument.document_id })
    type(view, '[[')
    await waitFor(() => expect(labels(view)).toEqual(['Second']))
    expect(mocks.findDocumentsByName).toHaveBeenCalledWith('', 25, expect.any(AbortSignal))
    await waitFor(() => expect(acceptCompletion(view)).toBe(true))
    expect(view.state.doc.toString()).toContain('sangam://document/doc-2')
  })

  it('matches paths from the full list cache without searching the server', async () => {
    const { view } = openEditor({
      availableDocuments: [firstDocument, secondDocument],
      currentDocumentId: 'doc-1',
    })
    type(view, '[[unique')
    await waitFor(() => expect(labels(view)).toEqual(['Second']))
    expect(mocks.findDocumentsByName).not.toHaveBeenCalled()
  })

  it('cancels the typing pause for intermediate queries', async () => {
    mocks.findDocumentsByName.mockResolvedValue([firstDocument])
    const { view } = openEditor()
    type(view, '[[f')
    type(view, 'i')
    type(view, 'r')
    await waitFor(() => expect(labels(view)).toEqual(['First Document']))
    expect(mocks.findDocumentsByName.mock.calls.map(([name]) => name)).toEqual(['fir'])
  })

  it('switches to a newly cached full list while a name search is pending', async () => {
    mocks.findDocumentsByName.mockImplementation(
      (_name: string, _limit: number, signal: AbortSignal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))),
        ),
    )
    const onChange = vi.fn()
    const { view, rerender } = openEditor({ onChange })
    type(view, '[[fir')
    await waitFor(() => expect(mocks.findDocumentsByName).toHaveBeenCalled())
    const signal: AbortSignal = mocks.findDocumentsByName.mock.lastCall?.[2]
    expect(view.hasFocus).toBe(true)
    rerender(<MarkdownEditor value="[[fir" onChange={onChange} availableDocuments={[firstDocument]} />)
    expect(signal.aborted).toBe(true)
    await waitFor(() => expect(labels(view)).toEqual(['First Document']))
  })

  it('cancels old searches and ignores an older response that arrives late', async () => {
    let finishFirst: (documents: DocumentSummary[]) => void = () => undefined
    mocks.findDocumentsByName.mockImplementation((name: string) => {
      if (name === 'first')
        return new Promise((resolve) => {
          finishFirst = resolve
        })
      if (name === 'second') return Promise.resolve([secondDocument])
      return Promise.resolve([])
    })
    const { view } = openEditor()
    type(view, '[[first')
    await waitFor(() => expect(mocks.findDocumentsByName.mock.lastCall?.[0]).toBe('first'))
    const signal: AbortSignal = mocks.findDocumentsByName.mock.lastCall?.[2]
    view.dispatch({
      changes: { from: 2, to: 7, insert: 'second' },
      selection: { anchor: 8 },
      userEvent: 'input.type',
    })
    await waitFor(() => expect(signal.aborted).toBe(true))
    await waitFor(() => expect(labels(view)).toEqual(['Second']))
    await act(async () => finishFirst([firstDocument]))
    expect(labels(view)).toEqual(['Second'])
  })

  it.each([
    [new ApiError(0, 'offline', 'Offline', {}), 'offline'],
    [new ApiError(500, 'server', 'Failed', {}), 'error'],
  ])('reports loading and a failed name search', async (error, state) => {
    const onLinkCompletionStateChange = vi.fn()
    mocks.findDocumentsByName.mockRejectedValue(error)
    const { view } = openEditor({ onLinkCompletionStateChange })
    type(view, '[[missing')
    await waitFor(() => expect(onLinkCompletionStateChange).toHaveBeenCalledWith('loading'))
    await waitFor(() => expect(onLinkCompletionStateChange).toHaveBeenLastCalledWith(state))
  })

  it('aborts completion when Escape is pressed before the request finishes', async () => {
    const onLinkCompletionStateChange = vi.fn()
    mocks.findDocumentsByName.mockReturnValue(new Promise(() => undefined))
    const { view } = openEditor({ onLinkCompletionStateChange })
    type(view, '[[')
    await waitFor(() => expect(mocks.findDocumentsByName).toHaveBeenCalled())
    const signal: AbortSignal = mocks.findDocumentsByName.mock.lastCall?.[2]
    fireEvent.keyDown(view.contentDOM, { key: 'Escape' })
    expect(signal.aborted).toBe(true)
    expect(onLinkCompletionStateChange).toHaveBeenLastCalledWith('idle')
  })

  it('aborts completion and clears its state when the editor closes', async () => {
    const onLinkCompletionStateChange = vi.fn()
    mocks.findDocumentsByName.mockReturnValue(new Promise(() => undefined))
    const { view, unmount } = openEditor({ onLinkCompletionStateChange })
    type(view, '[[')
    await waitFor(() => expect(mocks.findDocumentsByName).toHaveBeenCalled())
    const signal: AbortSignal = mocks.findDocumentsByName.mock.lastCall?.[2]
    unmount()
    expect(signal.aborted).toBe(true)
    expect(onLinkCompletionStateChange).toHaveBeenLastCalledWith('idle')
  })

  it.each(['cursor', 'blur'])('aborts completion on %s', async (event) => {
    const onLinkCompletionStateChange = vi.fn()
    mocks.findDocumentsByName.mockReturnValue(new Promise(() => undefined))
    const { view } = openEditor({ onLinkCompletionStateChange })
    type(view, '[[')
    await waitFor(() => expect(mocks.findDocumentsByName).toHaveBeenCalled())
    const signal: AbortSignal = mocks.findDocumentsByName.mock.lastCall?.[2]
    if (event === 'cursor') view.dispatch({ selection: { anchor: 0 } })
    else fireEvent.blur(view.contentDOM)
    expect(signal.aborted).toBe(true)
    expect(onLinkCompletionStateChange).toHaveBeenLastCalledWith('idle')
  })
})
