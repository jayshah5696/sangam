// @vitest-environment jsdom

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DocumentSummary, Folder } from '../api'
import { FileExplorerPanel } from './FileExplorer'

type MockFileTreeOptions = {
  unsafeCSS?: string
  dragAndDrop?: {
    canDrag: (paths: readonly string[]) => boolean
  }
  renaming?: {
    canRename: (item: { isFolder: boolean; path: string }) => boolean
    onRename?: (event: { sourcePath: string; destinationPath: string }) => void
  }
}

const state = vi.hoisted(() => {
  const item = {
    deselect: vi.fn(),
    focus: vi.fn(),
    isSelected: vi.fn(() => false),
    select: vi.fn(),
  }
  const documents: DocumentSummary[] = []
  const folders: Folder[] = []
  const mutationOptions: Array<{ onSuccess?: (value: DocumentSummary) => Promise<void> }> = []
  const useFileTreeOptions: MockFileTreeOptions[] = []
  return {
    pathname: '/documents/draft-1',
    documents,
    folders,
    mutationOptions,
    useFileTreeOptions,
    item,
    model: {
      getFileTreeContainer: vi.fn(() => undefined),
      getFocusedPath: vi.fn((): string | null => null),
      getItem: vi.fn(() => item),
      getSelectedPaths: vi.fn((): string[] => []),
      resetPaths: vi.fn(),
      scrollToPath: vi.fn(),
      startRenaming: vi.fn(),
      subscribe: vi.fn(() => () => undefined),
    },
  }
})

vi.mock('@tanstack/react-query', () => ({
  useMutation: (options: { onSuccess?: (value: DocumentSummary) => Promise<void> }) => {
    state.mutationOptions.push(options)
    return { isPending: false, mutate: vi.fn() }
  },
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data: queryKey[0] === 'documents' ? state.documents : state.folders,
    isError: false,
    isLoading: false,
  }),
  useInfiniteQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data: queryKey[0] === 'documents' ? { pages: [{ items: state.documents, hasMore: false }] } : undefined,
    isError: false,
    isLoading: false,
    isFetchingNextPage: false,
    hasNextPage: false,
    fetchNextPage: vi.fn(),
  }),
  useQueryClient: () => ({
    cancelQueries: vi.fn(),
    getQueryData: vi.fn(),
    invalidateQueries: vi.fn(async () => undefined),
    setQueryData: vi.fn(),
  }),
}))

vi.mock('@tanstack/react-router', () => ({
  useLocation: ({ select }: { select: (location: { pathname: string }) => boolean }) =>
    select({ pathname: state.pathname }),
  useNavigate: () => vi.fn(async () => undefined),
}))

vi.mock('@pierre/trees/react', () => ({
  FileTree: (props: { onKeyDown?: (e: React.KeyboardEvent) => void }) => (
    <div data-testid="pierre-tree" onKeyDown={props.onKeyDown} />
  ),
  useFileTree: (options: MockFileTreeOptions) => {
    state.useFileTreeOptions.push(options)
    return { model: state.model }
  },
}))

vi.mock('../workbench', () => ({
  findGroup: () => ({ activeTabId: 'draft-1' }),
  useWorkbench: () => ({
    activeGroupId: 'group-1',
    ensureDocumentOpen: vi.fn(),
    root: {},
    splitGroup: vi.fn(),
  }),
  useWorkbenchActions: () => ({
    updateDocumentTitle: vi.fn(),
  }),
}))

vi.mock('../splitPolicy', () => ({ preferredSplitDirection: () => 'horizontal' }))

vi.mock('../documentSessions', () => ({
  useDocumentSessions: () => ({ openForWriting: vi.fn() }),
}))

vi.mock('../api', () => ({
  DOCUMENT_PAGE_SIZE: 200,
  api: {
    createDocument: vi.fn(),
    createFolder: vi.fn(),
    deleteDocument: vi.fn(),
    duplicateDocument: vi.fn(),
    getDocument: vi.fn(),
    listDocuments: vi.fn(),
    listDocumentsPage: vi.fn(),
    listFolders: vi.fn(),
    moveDocument: vi.fn(),
    updateDocument: vi.fn(),
  },
}))

const document: DocumentSummary = {
  document_id: 'draft-1',
  title: 'Old title',
  content_type: 'text/markdown',
  path: null,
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

beforeEach(() => {
  state.documents = []
  state.folders = []
  state.mutationOptions = []
  state.useFileTreeOptions = []
  vi.clearAllMocks()
})

afterEach(cleanup)

describe('FileExplorerPanel', () => {
  it('restores selection and keyboard focus by document ID after a draft rename', async () => {
    state.documents = [document]
    const view = render(<FileExplorerPanel />)
    const rename = state.mutationOptions[1]

    await act(async () => {
      await rename?.onSuccess?.({ ...document, title: 'New title' })
    })
    state.documents = [{ ...document, title: 'New title' }]
    vi.clearAllMocks()

    view.rerender(<FileExplorerPanel />)

    expect(state.model.getItem).toHaveBeenCalledWith('Drafts/New title')
    expect(state.item.select).toHaveBeenCalled()
    expect(state.item.focus).toHaveBeenCalled()
    expect(state.model.scrollToPath).toHaveBeenCalledWith('Drafts/New title', {
      focus: false,
      offset: 'nearest',
    })
  })

  it('triggers startRenaming when F2 is pressed on a focused tree item', () => {
    state.model.getFocusedPath = vi.fn(() => 'projects/note.md')
    const { container } = render(<FileExplorerPanel />)
    const tree = container.querySelector('[data-testid="pierre-tree"]') ?? container.firstElementChild!

    const event = new KeyboardEvent('keydown', { key: 'F2', bubbles: true })
    tree.dispatchEvent(event)

    expect(state.model.startRenaming).toHaveBeenCalledWith('projects/note.md')
  })

  it('handles rename validation and mutation for documents and folders', () => {
    state.documents = [
      { ...document, document_id: 'doc-draft', path: null },
      { ...document, path: 'projects/note.md' },
      { ...document, document_id: 'doc-pdf', path: 'projects/paper.pdf', content_type: 'application/pdf' },
    ]
    state.folders = [folder]

    render(<FileExplorerPanel />)

    const options = state.useFileTreeOptions[0]
    expect(options?.renaming?.canRename({ isFolder: true, path: 'projects' })).toBe(true)
    expect(options?.renaming?.canRename({ isFolder: true, path: 'Drafts' })).toBe(false)
    expect(options?.renaming?.canRename({ isFolder: false, path: 'projects/note.md' })).toBe(true)
    expect(options?.renaming?.canRename({ isFolder: false, path: 'projects/paper.pdf' })).toBe(true)
    expect(options?.dragAndDrop?.canDrag(['projects/paper.pdf'])).toBe(true)
  })

  it('selects the open document only while a document page is showing', () => {
    state.documents = [document]
    const view = render(<FileExplorerPanel />)
    expect(state.item.select).toHaveBeenCalled()

    state.model.getSelectedPaths.mockReturnValue(['Drafts/Old title'])
    state.item.select.mockClear()
    state.item.deselect.mockClear()
    state.pathname = '/trash'
    try {
      view.rerender(<FileExplorerPanel />)
      expect(state.item.deselect).toHaveBeenCalledOnce()
      expect(state.item.select).not.toHaveBeenCalled()
    } finally {
      state.pathname = '/documents/draft-1'
      state.model.getSelectedPaths.mockReturnValue([])
    }
  })

  it('applies sort via prepareFileTreeInput on resetPaths, not on useFileTree options', () => {
    state.documents = [document]
    render(<FileExplorerPanel />)

    const options = state.useFileTreeOptions[0]
    expect(options && 'sort' in options).toBe(false)
  })
})
