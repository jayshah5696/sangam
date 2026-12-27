// @vitest-environment jsdom

import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { queryKeys } from '../queryKeys'
import { CommandPalette } from './CommandPalette'

const state = vi.hoisted(() => ({
  createDocument: vi.fn(),
  findDocumentsByName: vi.fn().mockResolvedValue([]),
  navigate: vi.fn(async () => undefined),
  openForWriting: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => state.navigate }))
vi.mock('../workbench', () => ({
  findGroup: () => undefined,
  useWorkbench: () => ({ activeGroupId: 'group-1', root: {}, ensureDocumentOpen: vi.fn() }),
}))
vi.mock('../documentSessions', () => ({
  useDocumentSessions: () => ({ openForWriting: state.openForWriting }),
}))
vi.mock('../api', async (original) => ({
  ...(await original<object>()),
  api: { createDocument: state.createDocument, findDocumentsByName: state.findDocumentsByName },
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it.each(['pending', 'failed'] as const)(
  'opens a new document when the list refresh is %s',
  async (refresh) => {
    const created = { document_id: 'new', title: 'Untitled document', path: null, content: '' }
    state.createDocument.mockResolvedValue(created)
    let fail: (cause: Error) => void = () => undefined
    const listDocuments = vi.fn().mockResolvedValueOnce([])
    if (refresh === 'pending') {
      listDocuments.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)))
    } else {
      listDocuments.mockRejectedValueOnce(new Error('offline'))
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const unsubscribe = new QueryObserver(client, {
      queryKey: queryKeys.documents.all,
      queryFn: listDocuments,
    }).subscribe(() => undefined)
    await waitFor(() => expect(client.isFetching()).toBe(0))
    render(
      <QueryClientProvider client={client}>
        <CommandPalette onFiles={() => undefined} onSearch={() => undefined} />
      </QueryClientProvider>,
    )

    if (refresh === 'pending') {
      fireEvent.keyDown(window, { key: 'n', ctrlKey: true })
    } else {
      HTMLDialogElement.prototype.showModal = function showModal() {
        this.setAttribute('open', '')
      }
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
      await waitFor(() => expect(state.findDocumentsByName).toHaveBeenCalled())
      fireEvent.click(screen.getByRole('option', { name: /New document/ }))
    }

    await waitFor(() =>
      expect(state.navigate).toHaveBeenCalledExactlyOnceWith({
        to: '/documents/$documentId',
        params: { documentId: 'new' },
      }),
    )
    expect(state.openForWriting).toHaveBeenCalledExactlyOnceWith(created)
    expect(client.getQueryData(queryKeys.document.detail('new'))).toEqual(created)
    expect(listDocuments).toHaveBeenCalledTimes(2)
    if (refresh === 'pending') {
      expect(client.getQueryState(queryKeys.documents.all)?.fetchStatus).toBe('fetching')
      await act(async () => fail(new Error('offline')))
    }
    await waitFor(() => expect(client.getQueryState(queryKeys.documents.all)?.status).toBe('error'))
    expect(state.navigate).toHaveBeenCalledTimes(1)
    unsubscribe()
  },
)
