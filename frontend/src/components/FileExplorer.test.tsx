// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DocumentSummary, Folder, OrganizationOperation } from '../api'
import { queryKeys } from '../queryKeys'
import { FileExplorerPanel } from './FileExplorer'

const state = vi.hoisted(() => ({
  activeId: 'doc-1',
  pathname: '/documents/doc-1',
  documents: Array.of<DocumentSummary>(),
  folders: Array.of<Folder>(),
  ensureDocumentOpen: vi.fn(),
  navigate: vi.fn(async () => undefined),
  listDocumentsPage: vi.fn<() => Promise<{ items: DocumentSummary[]; hasMore: boolean }>>(),
  createDocument: vi.fn(),
  duplicateDocument: vi.fn(),
  listFolders: vi.fn<() => Promise<Folder[]>>(),
  moveDocument: vi.fn(),
  renameFolder: vi.fn(),
  renameDraft: vi.fn(),
  applyOrganizationPlan:
    vi.fn<(operations: OrganizationOperation[]) => Promise<{ status: string; items: [] }>>(),
}))

vi.mock('@tanstack/react-router', () => ({
  useLocation: ({ select }: { select: (location: { pathname: string }) => boolean }) =>
    select({ pathname: state.pathname }),
  useNavigate: () => state.navigate,
}))

vi.mock('../workbench', () => ({
  findGroup: () => ({ activeTabId: state.activeId }),
  useWorkbench: () => ({
    activeGroupId: 'group-1',
    ensureDocumentOpen: state.ensureDocumentOpen,
    root: {},
    splitGroup: vi.fn(),
  }),
  useWorkbenchActions: () => ({ updateDocumentTitle: vi.fn() }),
}))

vi.mock('../splitPolicy', () => ({ preferredSplitDirection: () => 'horizontal' }))

vi.mock('../documentSessions', () => ({
  useDocumentSessions: () => ({ openForWriting: vi.fn(), rename: state.renameDraft }),
}))

vi.mock('../api', () => ({
  DOCUMENT_PAGE_SIZE: 200,
  writeFailureMessage: (_cause: Error, fallback: string) => fallback,
  api: {
    createDocument: state.createDocument,
    duplicateDocument: state.duplicateDocument,
    listDocumentsPage: state.listDocumentsPage,
    listFolders: state.listFolders,
    listTags: async () => [],
    moveDocument: state.moveDocument,
    renameFolder: state.renameFolder,
    applyOrganizationPlan: state.applyOrganizationPlan,
  },
}))

const document: DocumentSummary = {
  document_id: 'doc-1',
  title: 'Note',
  content_type: 'text/markdown',
  path: 'projects/note.md',
  current_revision_id: 'rev-1',
  content_hash: 'hash-1',
  size_bytes: 4,
  materialization_state: 'none',
  file_hash: null,
  deleted: false,
  created_by: 'human:jay',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  updated_by: 'human:jay',
  updated_by_name: 'Jay',
  revision_summary: null,
  category: null,
  metadata_version: 1,
  trust_level: 'untrusted',
  trust_version: 0,
  tags: [],
  pdf_page_count: null,
  pdf_extraction_status: null,
  pdf_extraction_error: null,
  supersedes_document_id: null,
}

const folder: Folder = {
  folder_id: 'folder-1',
  path: 'projects',
  name: 'projects',
  category: null,
  tags: [],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  document_count: 3,
  metadata_version: 1,
}

const draft: DocumentSummary = { ...document, document_id: 'draft-1', path: null, title: 'Idea' }
const paper: DocumentSummary = {
  ...document,
  document_id: 'pdf-1',
  path: 'projects/paper.pdf',
  content_type: 'application/pdf',
}

async function renderExplorer() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <FileExplorerPanel />
    </QueryClientProvider>,
  )
  await screen.findByRole('tree', { name: 'Files' })
  await waitFor(() => expect(client.isFetching()).toBe(0))
  return { ...view, client }
}

const row = (name: string) => screen.getByRole('treeitem', { name })

function renameWith(name: string, value: string, key = 'Enter') {
  act(() => row(name).focus())
  fireEvent.keyDown(row(name), { key: 'F2' })
  const input = screen.getByRole('textbox')
  fireEvent.change(input, { target: { value } })
  fireEvent.keyDown(input, { key })
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  const stored = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  })
  state.activeId = 'doc-1'
  state.pathname = '/documents/doc-1'
  state.documents = [document, paper, draft]
  state.folders = [folder]
  vi.clearAllMocks()
  state.listFolders.mockImplementation(async () => state.folders)
  state.listDocumentsPage.mockImplementation(async () => ({ items: state.documents, hasMore: false }))
  state.applyOrganizationPlan.mockResolvedValue({ status: 'completed', items: [] })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('FileExplorerPanel', () => {
  it('names rows and selects the active document', async () => {
    await renderExplorer()
    expect(row('projects').getAttribute('aria-expanded')).toBe('true')
    expect(row('Drafts')).toBeTruthy()
    expect(row('note.md').getAttribute('aria-selected')).toBe('true')
    expect(row('note.md').tabIndex).toBe(0)
  })

  it('selects nothing while no document page is open', async () => {
    state.pathname = '/settings'
    await renderExplorer()
    expect(row('note.md').getAttribute('aria-selected')).toBe('false')
  })

  it.each(['create', 'duplicate'] as const)(
    'opens a document after %s before the lists refresh, then selects it in the tree',
    async (action) => {
      const created = { ...document, document_id: 'doc-2', title: 'plan', path: 'plan.md', content: '' }
      state.createDocument.mockResolvedValue(created)
      state.duplicateDocument.mockResolvedValue(created)
      const { client } = await renderExplorer()
      let finish: () => void = () => undefined
      state.listDocumentsPage.mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = () => resolve({ items: [created, ...state.documents], hasMore: false })
          }),
      )
      state.ensureDocumentOpen.mockImplementation((id: string) => (state.activeId = id))

      if (action === 'create') {
        fireEvent.click(screen.getByRole('button', { name: 'New document in workspace' }))
        const input = screen.getByRole('textbox', { name: 'New document path' })
        fireEvent.change(input, { target: { value: 'plan.md' } })
        fireEvent.submit(input.closest('form')!)
      } else act(() => void globalThis.dispatchEvent(new Event('sangam:explorer-duplicate-selection')))

      await waitFor(() =>
        expect(state.navigate).toHaveBeenCalledExactlyOnceWith({
          to: '/documents/$documentId',
          params: { documentId: 'doc-2' },
        }),
      )
      expect(client.getQueryState(queryKeys.documents.tree)?.fetchStatus).toBe('fetching')
      await act(async () => finish())
      expect((await screen.findByRole('treeitem', { name: 'plan.md' })).getAttribute('aria-selected')).toBe(
        'true',
      )
    },
  )

  it('submits a new file only once while creation is pending', async () => {
    state.createDocument.mockReturnValue(new Promise(() => undefined))
    await renderExplorer()
    fireEvent.click(screen.getByRole('button', { name: 'New document in workspace' }))
    const input = screen.getByRole('textbox', { name: 'New document path' })
    fireEvent.change(input, { target: { value: 'once.md' } })
    const form = input.closest('form')!
    act(() => {
      fireEvent.submit(form)
      fireEvent.submit(form)
    })
    await waitFor(() => expect(state.createDocument).toHaveBeenCalledTimes(1))
  })

  it('allows a retry after file creation fails', async () => {
    state.createDocument.mockRejectedValueOnce(new Error('offline'))
    await renderExplorer()
    fireEvent.click(screen.getByRole('button', { name: 'New document in workspace' }))
    const input = screen.getByRole('textbox', { name: 'New document path' })
    fireEvent.change(input, { target: { value: 'retry.md' } })
    fireEvent.submit(input.closest('form')!)
    expect((await screen.findByRole('alert')).textContent).toContain('The item could not be created.')
    state.createDocument.mockReturnValue(new Promise(() => undefined))
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => expect(state.createDocument).toHaveBeenCalledTimes(2))
  })

  it('keeps a folder collapsed after a refetch and after a reload', async () => {
    const { client, unmount } = await renderExplorer()
    fireEvent.click(row('projects'))
    expect(screen.queryByRole('treeitem', { name: 'note.md' })).toBeNull()
    state.documents = [...state.documents, { ...draft, document_id: 'draft-2', title: 'Another' }]
    await act(() => client.invalidateQueries())
    await screen.findByRole('treeitem', { name: 'Another' })
    expect(row('projects').getAttribute('aria-expanded')).toBe('false')
    unmount()
    await renderExplorer()
    expect(row('projects').getAttribute('aria-expanded')).toBe('false')
  })

  it('shows a new document name at once and keeps focus on the same document', async () => {
    let save: (document: DocumentSummary) => void = () => undefined
    state.moveDocument.mockReturnValue(new Promise<DocumentSummary>((resolve) => (save = resolve)))
    await renderExplorer()
    renameWith('note.md', 'plan')
    await screen.findByRole('treeitem', { name: 'plan.md' })
    expect(state.moveDocument).toHaveBeenCalledExactlyOnceWith(document, 'projects/plan.md')
    const renamed = { ...document, path: 'projects/plan.md' }
    state.documents = [renamed, paper, draft]
    await act(async () => save(renamed))
    await waitFor(() => expect(globalThis.document.activeElement).toBe(row('plan.md')))
    expect(row('plan.md').dataset.id).toBe('doc-1')
  })

  it('never shows a renamed folder twice while documents and folders reload separately', async () => {
    const { client } = await renderExplorer()
    const renamed = { ...folder, path: 'plans', name: 'plans' }
    let finishFolders: (folders: Folder[]) => void = () => undefined
    state.listFolders.mockReturnValueOnce(new Promise<Folder[]>((resolve) => (finishFolders = resolve)))
    state.documents = [{ ...document, path: 'plans/note.md' }]
    act(() => void client.invalidateQueries())
    await waitFor(() => expect(client.isFetching()).toBe(1))
    expect(screen.getAllByRole('treeitem', { name: /^(plans|projects)/ })).toHaveLength(1)
    await act(async () => finishFolders([renamed]))
    await screen.findByRole('treeitem', { name: 'plans' })
    expect(screen.getAllByRole('treeitem', { name: /^(plans|projects)/ })).toHaveLength(1)
  })

  it('waits for documents when the folders are already cached', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(queryKeys.folders.root, [folder])
    render(
      <QueryClientProvider client={client}>
        <FileExplorerPanel />
      </QueryClientProvider>,
    )
    expect(screen.getByRole('status').textContent).toContain('Loading documents')
    expect(screen.queryByRole('treeitem')).toBeNull()
    await screen.findByRole('treeitem', { name: 'note.md' })
  })

  it('reports folders that could not be loaded', async () => {
    state.listFolders.mockRejectedValue(new Error('offline'))
    await renderExplorer()
    expect(screen.getByRole('alert').textContent).toContain('Folders could not be loaded')
    expect(row('note.md')).toBeTruthy()
  })

  it('restores the old name and reports the failure when a rename fails', async () => {
    state.moveDocument.mockRejectedValue(new Error('conflict'))
    await renderExplorer()
    renameWith('note.md', 'paper.md')
    expect((await screen.findByRole('alert')).textContent).toContain('could not be renamed')
    await screen.findByRole('treeitem', { name: 'note.md' })
  })

  it.each([
    ['note.md', 'paper.md'],
    ['projects', 'plans'],
  ])('restores %s while the lists still reload after a failed rename', async (name, rejected) => {
    state.moveDocument.mockRejectedValue(new Error('conflict'))
    state.renameFolder.mockRejectedValue(new Error('conflict'))
    await renderExplorer()
    let finishFolders: (folders: Folder[]) => void = () => undefined
    state.listFolders.mockReturnValueOnce(new Promise<Folder[]>((resolve) => (finishFolders = resolve)))
    renameWith(name, rejected)
    await screen.findByRole('alert')
    await screen.findByRole('treeitem', { name })
    await act(async () => finishFolders([folder]))
  })

  it('cancels with Escape, rejects a slash in a file name, and allows one in a draft title', async () => {
    state.renameDraft.mockResolvedValue({ ...draft, title: 'Ideas/2026' })
    await renderExplorer()
    renameWith('note.md', 'discarded.md', 'Escape')
    renameWith('note.md', 'other/note.md')
    expect(screen.getByRole('alert').textContent).toContain('cannot contain')
    expect(state.moveDocument).not.toHaveBeenCalled()
    renameWith('Idea', 'Ideas/2026')
    await waitFor(() => expect(state.renameDraft).toHaveBeenCalledWith('draft-1', 'Ideas/2026'))
  })

  it('offers no rename or menu on the virtual Drafts folder', async () => {
    await renderExplorer()
    fireEvent.keyDown(row('Drafts'), { key: 'F2' })
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Options for Drafts' })).toBeNull()
    fireEvent.contextMenu(row('Drafts'))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('opens the ancestors of a hidden document before it is renamed from the command palette', async () => {
    await renderExplorer()
    fireEvent.keyDown(row('projects'), { key: 'ArrowLeft' })
    expect(screen.queryByRole('treeitem', { name: 'note.md' })).toBeNull()
    act(() => void globalThis.dispatchEvent(new Event('sangam:explorer-rename-selection')))
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('note.md')
  })

  it('moves focus to a neighbour when the focused row disappears', async () => {
    const { client } = await renderExplorer()
    act(() => row('paper.pdf').focus())
    state.documents = [document, draft]
    await act(() => client.invalidateQueries())
    await waitFor(() => expect(screen.queryByRole('treeitem', { name: 'paper.pdf' })).toBeNull())
    expect(globalThis.document.activeElement?.getAttribute('role')).toBe('treeitem')
  })

  it('moves a folder once when its contents are selected too', async () => {
    state.folders = [folder, { ...folder, folder_id: 'folder-2', path: 'archive', name: 'archive' }]
    await renderExplorer()
    fireEvent.click(row('projects'))
    fireEvent.click(row('projects'))
    fireEvent.click(row('note.md'), { ctrlKey: true })
    fireEvent.click(screen.getByRole('button', { name: 'Move selected items' }))
    fireEvent.click(screen.getByRole('option', { name: 'archive', hidden: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Move here', hidden: true }))
    await waitFor(() => expect(state.applyOrganizationPlan).toHaveBeenCalledOnce())
    expect(state.applyOrganizationPlan.mock.calls[0]?.[0]).toMatchObject([
      { kind: 'move_folder', folder_id: 'folder-1', destination_path: 'archive/projects' },
    ])
  })
})
