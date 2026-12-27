// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api'
import { queryKeys } from '../queryKeys'
import { CommandPalette } from './CommandPalette'

const mocks = vi.hoisted(() => ({ findDocumentsByName: vi.fn(), listDocuments: vi.fn() }))

vi.mock('../api', async (original) => ({ ...(await original<object>()), api: mocks }))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('../documentSessions', () => ({ useDocumentSessions: () => ({}) }))
vi.mock('../workbench', () => ({
  findGroup: () => undefined,
  useWorkbench: () => ({ root: {}, activeGroupId: 'group' }),
}))

const document = (title: string) => ({ document_id: title, title, path: null })

function openPalette(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  render(
    <QueryClientProvider client={client}>
      <CommandPalette onFiles={vi.fn()} onSearch={vi.fn()} />
    </QueryClientProvider>,
  )
  fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
  return screen.getByRole('textbox', { name: 'Search workspace and actions' })
}

const type = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } })

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '')
  }
  mocks.findDocumentsByName.mockResolvedValue([])
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('CommandPalette documents', () => {
  it('finds a document with one request for the final text and never loads the full list', async () => {
    const input = openPalette()
    await waitFor(() => expect(mocks.findDocumentsByName).toHaveBeenCalledTimes(1))
    mocks.findDocumentsByName.mockResolvedValue([document('Étude notes')])
    for (const value of ['é', 'ét', 'ÉTUDE']) type(input, value)

    expect(await screen.findByText('Étude notes')).toBeTruthy()
    expect(mocks.findDocumentsByName.mock.calls.map(([name, limit]) => [name, limit])).toEqual([
      ['', 8],
      ['étude', 8],
    ])
    expect(mocks.listDocuments).not.toHaveBeenCalled()
  })

  it('aborts a request when the text changes', async () => {
    const input = openPalette()
    mocks.findDocumentsByName.mockReturnValue(new Promise(() => undefined))
    type(input, 'first')
    await waitFor(() => expect(mocks.findDocumentsByName.mock.lastCall?.[0]).toBe('first'))
    const signal: AbortSignal = mocks.findDocumentsByName.mock.lastCall?.[2]
    expect(signal.aborted).toBe(false)
    type(input, 'second')
    await waitFor(() => expect(signal.aborted).toBe(true))
  })

  it('keeps the latest results when an older response arrives later', async () => {
    let finishFirst: (value: ReturnType<typeof document>[]) => void = () => undefined
    mocks.findDocumentsByName.mockImplementation((name: string) => {
      if (name === 'first') return new Promise((resolve) => (finishFirst = resolve))
      if (name === 'second') return Promise.resolve([document('Second note')])
      return Promise.resolve([])
    })
    const input = openPalette()
    type(input, 'first')
    await waitFor(() => expect(mocks.findDocumentsByName.mock.lastCall?.[0]).toBe('first'))
    type(input, 'second')
    expect(await screen.findByText('Second note')).toBeTruthy()
    await act(async () => finishFirst([document('First note')]))
    expect(screen.getByText('Second note')).toBeTruthy()
    expect(screen.queryByText('First note')).toBeNull()
  })

  it('shows the server ordered documents on an empty query', async () => {
    mocks.findDocumentsByName.mockResolvedValue([document('Recent note'), document('Older note')])
    openPalette()
    await screen.findByText('Recent note')
    const labels = screen.getAllByRole('option').map((option) => option.textContent)
    expect(labels.findIndex((label) => label?.includes('Recent note'))).toBeLessThan(
      labels.findIndex((label) => label?.includes('Older note')),
    )
  })

  it.each([
    [new ApiError(0, 'offline', 'Sangam could not be reached.', {}), /could not be reached/],
    [new ApiError(500, 'server', 'Failed', {}), /could not be searched/],
  ])('reports a failed request instead of no matches', async (error, message) => {
    mocks.findDocumentsByName.mockRejectedValue(error)
    type(openPalette(), 'zzzz')
    expect(await screen.findByText(message)).toBeTruthy()
    expect(screen.queryByText('No matches.')).toBeNull()
  })

  it('says no matches only after the search answers', async () => {
    const input = openPalette()
    type(input, 'zzzz')
    expect(screen.queryByText('No matches.')).toBeNull()
    expect(screen.getByText('Searching documents')).toBeTruthy()
    expect(await screen.findByText('No matches.')).toBeTruthy()
  })

  it('uses a list that is already loaded while the request runs', () => {
    const client = new QueryClient()
    client.setQueryData(queryKeys.documents.all, [document('Loaded note'), document('Other')])
    mocks.findDocumentsByName.mockReturnValue(new Promise(() => undefined))
    type(openPalette(client), 'loaded')
    expect(screen.getByText('Loaded note')).toBeTruthy()
    expect(screen.queryByText('Other')).toBeNull()
  })
})
