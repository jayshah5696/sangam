// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useEffect, useImperativeHandle, type Ref } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, type Document } from '../../api'
import type { DraftStorage } from '../../browserState/draftStorage'
import type { MarkdownEditorHandle } from '../MarkdownEditor'

const mocks = vi.hoisted(() => ({
  updateDocument: vi.fn(),
  getDocument: vi.fn(),
  moveDocument: vi.fn(),
  attachDocumentAsset: vi.fn(),
  insertText: vi.fn(),
  listDocuments: vi.fn(),
}))

vi.mock('../../api', async (original) => ({
  ...(await original<typeof import('../../api')>()),
  api: { ...mocks, documentAssetUrl: () => '' },
}))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => () => Promise.resolve(),
  useSearch: () => ({}),
}))
vi.mock('../../theme', () => ({
  useTheme: () => ({ preferences: { rightVisible: false }, updatePreferences: () => undefined }),
}))
vi.mock('../../workbench', async () => {
  const { createDefaultLayoutState, collectGroups } = await import('../../workbenchLayout')
  const actions = { updateDocumentTitle: () => undefined }
  return {
    collectGroups,
    useWorkbench: () => createDefaultLayoutState('group-1'),
    useWorkbenchActions: () => actions,
  }
})
vi.mock('./DocumentLocationControl', () => ({ DocumentLocationControl: () => null }))
vi.mock('./PublicationStatusBadge', () => ({ PublicationStatusBadge: () => null }))
vi.mock('../RevisionMergeView', () => ({ RevisionMergeView: () => null }))
vi.mock('../MarkdownPreview', () => ({ MarkdownPreview: () => null }))
vi.mock('../MarkdownEditor', () => ({
  MarkdownEditor: function Editor({
    ref,
    value,
    onChange,
    onReady,
  }: {
    ref: Ref<Pick<MarkdownEditorHandle, 'insertText'>>
    value: string
    onChange: (value: string) => void
    onReady: () => () => void
  }) {
    useImperativeHandle(ref, () => ({ insertText: mocks.insertText }), [])
    useEffect(() => onReady(), [onReady])
    return <textarea aria-label="Editor" value={value} onChange={(event) => onChange(event.target.value)} />
  },
}))

import { DocumentSessionsProvider } from '../../documentSessions'
import { DocumentWorkspace } from './DocumentWorkspace'

function documentAt(revision: string, content: string, overrides: Partial<Document> = {}): Document {
  return {
    document_id: 'doc-1',
    title: 'Draft',
    content_type: 'text/markdown',
    path: 'notes/draft.md',
    current_revision_id: revision,
    content,
    content_hash: revision,
    size_bytes: content.length,
    materialization_state: 'clean',
    file_hash: revision,
    deleted: false,
    created_by: 'human:test',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    updated_by: 'human:test',
    updated_by_name: 'Test',
    revision_summary: null,
    category: null,
    metadata_version: 1,
    trust_level: 'untrusted',
    trust_version: 0,
    tags: [],
    search_snippet: null,
    pdf_page_count: null,
    pdf_extraction_status: null,
    pdf_extraction_error: null,
    supersedes_document_id: null,
    ...overrides,
  }
}

const storage: DraftStorage = {
  get: async () => undefined,
  set: async () => undefined,
  delete: async () => undefined,
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.insertText.mockReturnValue(true)
  mocks.listDocuments.mockResolvedValue([])
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function openDocument(content = 'Original') {
  const view = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DocumentSessionsProvider storage={storage}>
        <DocumentWorkspace
          initialDocument={documentAt('rev-1', content)}
          canCloseGroup={false}
          onSplit={() => undefined}
          onCloseGroup={() => undefined}
          onDeleted={() => undefined}
        />
      </DocumentSessionsProvider>
    </QueryClientProvider>,
  )
  await screen.findByLabelText('Editor')
  return view
}

const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name)

it('keeps a renamed title when only the path is saved', async () => {
  mocks.updateDocument.mockImplementation(async (_base: Document, content: string, title: string) =>
    documentAt('rev-2', content, { title }),
  )
  mocks.moveDocument.mockImplementation(async (base: Document, path: string) => ({ ...base, path }))
  await openDocument()

  fireEvent.change(field('Document title'), { target: { value: 'Renamed' } })
  fireEvent.blur(field('Document title'))
  await waitFor(() => expect(mocks.updateDocument).toHaveBeenCalledOnce())
  await waitFor(() => expect(field('Document title').disabled).toBe(false))

  fireEvent.click(screen.getByRole('button', { name: 'Document actions' }))
  expect(field('Title').value).toBe('Renamed')
  fireEvent.change(field('Path'), { target: { value: 'notes/renamed.md' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save details' }))
  await waitFor(() => expect(mocks.moveDocument).toHaveBeenCalledOnce())
  expect(mocks.moveDocument.mock.calls[0]?.[0]).toMatchObject({
    current_revision_id: 'rev-2',
    title: 'Renamed',
  })
  expect(mocks.updateDocument).toHaveBeenCalledOnce()
})

it('keeps the conflict notice open as retrying until the retry settles', async () => {
  mocks.updateDocument.mockRejectedValueOnce(new ApiError(409, 'conflict', 'changed', {}))
  mocks.getDocument.mockResolvedValue(documentAt('rev-2', 'Remote'))
  await openDocument()
  fireEvent.change(field('Editor'), { target: { value: 'Local' } })
  const retry = await screen.findByRole('button', { name: 'Keep my version' }, { timeout: 3_000 })
  await waitFor(() => expect(retry).toHaveProperty('disabled', false))

  let finish: (document: Document) => void = () => undefined
  mocks.updateDocument.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
  fireEvent.click(retry)
  expect(screen.getByRole('button', { name: 'Saving…' })).toHaveProperty('disabled', true)
  await waitFor(() => expect(mocks.updateDocument).toHaveBeenCalledTimes(2))
  await act(async () => finish(documentAt('rev-3', 'Local')))
  expect(screen.queryByText(/changed somewhere else/)).toBeNull()
})

const chooseImages = (count: number) =>
  fireEvent.change(field('Add image'), {
    target: {
      files: Array.from({ length: count }, (_, i) => new File(['x'], `${i}.png`, { type: 'image/png' })),
    },
  })

it('does not insert or keep uploading images after the document closes', async () => {
  let finish: (asset: { markdown: string }) => void = () => undefined
  mocks.attachDocumentAsset.mockReturnValue(new Promise((resolve) => (finish = resolve)))
  const view = await openDocument()
  chooseImages(2)
  view.unmount()
  await act(async () => finish({ markdown: '![x](/attachments/x.png)' }))
  expect(mocks.insertText).not.toHaveBeenCalled()
  expect(mocks.attachDocumentAsset).toHaveBeenCalledOnce()
})

it('says so when an uploaded image could not be inserted', async () => {
  mocks.attachDocumentAsset.mockResolvedValue({ markdown: '![x](/attachments/x.png)' })
  mocks.insertText.mockReturnValue(false)
  await openDocument()
  chooseImages(1)
  expect(await screen.findByText(/editor closed before it could be inserted/)).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Image' })).toHaveProperty('disabled', false)
})

it('loads the document list and its options only while the link picker needs them', async () => {
  mocks.listDocuments.mockResolvedValue([
    documentAt('rev-1', 'Original'),
    documentAt('rev-2', '', { document_id: 'doc-2', path: 'notes/two.md' }),
    documentAt('rev-3', '', { document_id: 'doc-3', path: 'notes/three.md' }),
  ])
  await openDocument()
  const picker = screen.getByLabelText<HTMLSelectElement>('Link to a document')
  const labels = () => [...picker.options].map((option) => option.label)
  expect(mocks.listDocuments).not.toHaveBeenCalled()

  fireEvent.focus(picker)
  expect(labels()).toEqual(['Choose a document…', 'Loading documents…'])
  await waitFor(() => expect(labels()).toEqual(['Choose a document…', 'notes/two.md', 'notes/three.md']))

  fireEvent.change(picker, { target: { value: 'doc-3' } })
  fireEvent.blur(picker)
  expect(labels()).toEqual(['Choose a document…', 'notes/three.md'])
  expect(picker.value).toBe('doc-3')
  fireEvent.click(screen.getByRole('button', { name: 'Insert link' }))
  expect(mocks.insertText).toHaveBeenCalledWith(expect.stringContaining('doc-3'))
  expect(mocks.listDocuments).toHaveBeenCalledTimes(1)
})

it('starts loading the picker on pointer enter without rendering its options', async () => {
  mocks.listDocuments.mockResolvedValue([documentAt('rev-2', '', { document_id: 'doc-2' })])
  await openDocument()
  const picker = screen.getByLabelText<HTMLSelectElement>('Link to a document')
  fireEvent.pointerEnter(picker)
  await waitFor(() => expect(mocks.listDocuments).toHaveBeenCalledOnce())
  await waitFor(() => expect(picker.options.length).toBe(1))
  fireEvent.focus(picker)
  await waitFor(() => expect(picker.options.length).toBe(2))
})

it('loads the document list at once when the document cites a source, and flags a changed source', async () => {
  mocks.listDocuments.mockResolvedValue([documentAt('rev-9', '', { document_id: 'doc-2' })])
  await openDocument('A claim. [Source: Two](/documents/doc-2?revision=rev-1)')
  await screen.findByText(/changed|updated/i)
  expect(mocks.listDocuments).toHaveBeenCalledTimes(1)
})

it('reports a failed list request and lets the user retry', async () => {
  mocks.listDocuments.mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce([])
  await openDocument()
  fireEvent.focus(screen.getByLabelText('Link to a document'))
  expect((await screen.findByRole('alert')).textContent).toContain('Documents could not be loaded')
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  expect(mocks.listDocuments).toHaveBeenCalledTimes(2)
})
