// @vitest-environment jsdom

import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { queryKeys } from '../queryKeys'
import { CommandPalette } from './CommandPalette'

const state = vi.hoisted(() => ({
  createDocument: vi.fn(),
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
vi.mock('../api', () => ({ api: { createDocument: state.createDocument } }))

afterEach(cleanup)

it('opens a new document while the document list refreshes, even when the refresh fails', async () => {
  const created = { document_id: 'new', title: 'Untitled document', path: null, content: '' }
  state.createDocument.mockResolvedValue(created)
  let fail: (cause: Error) => void = () => undefined
  const listDocuments = vi
    .fn()
    .mockResolvedValueOnce([])
    .mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)))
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

  fireEvent.keyDown(window, { key: 'n', ctrlKey: true })

  await waitFor(() =>
    expect(state.navigate).toHaveBeenCalledExactlyOnceWith({
      to: '/documents/$documentId',
      params: { documentId: 'new' },
    }),
  )
  expect(state.openForWriting).toHaveBeenCalledExactlyOnceWith(created)
  expect(client.getQueryData(queryKeys.document.detail('new'))).toEqual(created)
  expect(listDocuments).toHaveBeenCalledTimes(2)
  expect(client.isFetching()).toBe(1)
  await act(async () => fail(new Error('offline')))
  await waitFor(() => expect(client.getQueryState(queryKeys.documents.all)?.status).toBe('error'))
  unsubscribe()
})
