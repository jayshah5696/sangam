// @vitest-environment jsdom

import { currentCompletions } from '@codemirror/autocomplete'
import { EditorView } from '@codemirror/view'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DocumentSummary } from '../api'
import { MarkdownEditor } from './MarkdownEditor'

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

afterEach(cleanup)

describe('MarkdownEditor', () => {
  it('renders markdown editor without error', () => {
    const onChange = vi.fn()
    const { container } = render(
      <MarkdownEditor value="# Test" onChange={onChange} availableDocuments={[firstDocument]} />,
    )

    expect(container.querySelector('.cm-editor')).not.toBeNull()
  })

  it('asks for documents at [[ and suggests them once the list arrives', async () => {
    const onLinkCompletionChange = vi.fn()
    const editor = (documents?: DocumentSummary[]) => (
      <MarkdownEditor
        value=""
        onChange={() => undefined}
        availableDocuments={documents}
        onLinkCompletionChange={onLinkCompletionChange}
      />
    )
    const { container, rerender } = render(editor())
    const view = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!
    const type = (text: string) =>
      view.dispatch({
        changes: { from: view.state.doc.length, insert: text },
        selection: { anchor: view.state.doc.length + text.length },
        userEvent: 'input.type',
      })
    view.focus()
    type('[[fir')
    await waitFor(() => expect(onLinkCompletionChange).toHaveBeenLastCalledWith(true))
    expect(currentCompletions(view.state)).toEqual([])

    rerender(editor([firstDocument]))
    await waitFor(() =>
      expect(currentCompletions(view.state).map((option) => option.label)).toEqual(['First Document']),
    )

    type(']] done')
    await waitFor(() => expect(onLinkCompletionChange).toHaveBeenLastCalledWith(false))
  })

  it('stops needing the list when completion is dismissed before it arrives', async () => {
    const onLinkCompletionChange = vi.fn()
    const editor = (documents?: DocumentSummary[]) => (
      <MarkdownEditor
        value=""
        onChange={() => undefined}
        availableDocuments={documents}
        onLinkCompletionChange={onLinkCompletionChange}
      />
    )
    const { container, rerender } = render(editor())
    const view = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!
    view.focus()
    view.dispatch({ changes: { from: 0, insert: '[[' }, selection: { anchor: 2 }, userEvent: 'input.type' })
    await waitFor(() => expect(onLinkCompletionChange).toHaveBeenLastCalledWith(true))

    fireEvent.keyDown(view.contentDOM, { key: 'Escape' })
    expect(onLinkCompletionChange).toHaveBeenLastCalledWith(false)
    rerender(editor([firstDocument]))
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(currentCompletions(view.state)).toEqual([])
  })

  it('stops needing the list when the cursor leaves the link', async () => {
    const onLinkCompletionChange = vi.fn()
    const { container } = render(
      <MarkdownEditor value="" onChange={() => undefined} onLinkCompletionChange={onLinkCompletionChange} />,
    )
    const view = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!
    view.focus()
    view.dispatch({ changes: { from: 0, insert: '[[' }, selection: { anchor: 2 }, userEvent: 'input.type' })
    await waitFor(() => expect(onLinkCompletionChange).toHaveBeenLastCalledWith(true))
    view.dispatch({ selection: { anchor: 0 } })
    expect(onLinkCompletionChange).toHaveBeenLastCalledWith(false)
  })

  it('stops needing the list when the editor loses focus', async () => {
    const onLinkCompletionChange = vi.fn()
    const { container } = render(
      <MarkdownEditor value="" onChange={() => undefined} onLinkCompletionChange={onLinkCompletionChange} />,
    )
    const view = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!
    view.focus()
    view.dispatch({ changes: { from: 0, insert: '[[' }, selection: { anchor: 2 }, userEvent: 'input.type' })
    await waitFor(() => expect(onLinkCompletionChange).toHaveBeenLastCalledWith(true))
    fireEvent.blur(view.contentDOM)
    expect(onLinkCompletionChange).toHaveBeenLastCalledWith(false)
  })
})
