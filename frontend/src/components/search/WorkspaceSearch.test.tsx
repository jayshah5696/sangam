// @vitest-environment jsdom

import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { activeSearch, DEFAULT_FILTERS } from '../../savedViews'
import { WorkspaceSearch } from './WorkspaceSearch'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="#result">{children}</a>,
  useNavigate: () => vi.fn(async () => undefined),
}))

type SearchRequest = { query: string; limit: number; offset: number; signal?: AbortSignal | null }

const TOTAL_RESULTS = 60
let searches: SearchRequest[] = []

function summary(index: number) {
  return {
    document_id: `doc-${index}`,
    title: `Note ${index}`,
    content_type: 'text/markdown',
    path: `notes/note-${index}.md`,
    current_revision_id: `rev-${index}`,
    content_hash: 'hash',
    size_bytes: 4,
    materialization_state: 'none',
    file_hash: null,
    deleted: false,
    created_by: 'human:test',
    created_at: '2026-12-01T12:00:00Z',
    updated_at: '2026-12-01T12:00:00Z',
    updated_by: 'human:test',
    updated_by_name: 'Test',
    revision_summary: '',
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
}

/** Serves a fixed result set; the query "slow" stays pending until it is aborted. */
function serveSearch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), 'http://localhost')
  if (!url.pathname.endsWith('/search')) return Promise.resolve(Response.json([]))
  const search = {
    query: url.searchParams.get('q') ?? '',
    limit: Number(url.searchParams.get('limit')),
    offset: Number(url.searchParams.get('offset')),
    signal: init?.signal,
  }
  searches.push(search)
  if (search.query === 'slow') {
    return new Promise((_resolve, reject) => {
      search.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    })
  }
  const count = Math.max(0, Math.min(search.limit, TOTAL_RESULTS - search.offset))
  return Promise.resolve(
    Response.json(Array.from({ length: count }, (_, index) => summary(search.offset + index))),
  )
}

function renderSearch() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <WorkspaceSearch />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  searches = []
  activeSearch.set(DEFAULT_FILTERS)
  vi.spyOn(globalThis, 'fetch').mockImplementation(serveSearch)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('loads a small first page and reaches every result through Show more', async () => {
  renderSearch()

  await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(25))
  expect(screen.getByRole('status').textContent).toBe('Showing 25 results')
  fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
  await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(50))
  expect(screen.getByRole('status').textContent).toBe('Showing 50 results')
  fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
  await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(TOTAL_RESULTS))

  expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  expect(screen.getByRole('status').textContent).toBe('Showing 60 results')
  expect(searches.map(({ limit, offset }) => ({ limit, offset }))).toEqual([
    { limit: 25, offset: 0 },
    { limit: 25, offset: 25 },
    { limit: 25, offset: 50 },
  ])
  const labels = screen.getAllByRole('article').map((article) => article.getAttribute('aria-label'))
  expect(new Set(labels).size).toBe(TOTAL_RESULTS)
})

it('aborts a superseded search without showing an error, and can run it again', async () => {
  renderSearch()
  const box = screen.getByRole('searchbox', { name: 'Search documents' })

  fireEvent.change(box, { target: { value: 'slow' } })
  await waitFor(() => expect(searches.at(-1)?.query).toBe('slow'))
  const superseded = searches.at(-1)
  fireEvent.change(box, { target: { value: 'slower' } })

  await waitFor(() => expect(superseded?.signal?.aborted).toBe(true))
  await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(25))
  expect(screen.queryByText('Search failed')).toBeNull()

  fireEvent.change(box, { target: { value: 'slow' } })
  await waitFor(() => expect(searches.filter(({ query }) => query === 'slow')).toHaveLength(2))
  expect(screen.queryByText('Search failed')).toBeNull()
})

it('keeps current results when an old response arrives after clearing or changing filters', async () => {
  let resolveOld: ((response: Response) => void) | undefined
  vi.mocked(fetch).mockImplementation((input, init) => {
    const url = new URL(String(input), 'http://localhost')
    if (url.searchParams.get('q') === 'older') {
      return new Promise((resolve) => {
        resolveOld = resolve
      })
    }
    if (url.pathname.endsWith('/search') && url.searchParams.get('content_type') === 'application/pdf') {
      return Promise.resolve(Response.json([summary(900)]))
    }
    return serveSearch(input, init)
  })
  renderSearch()
  const box = screen.getByRole('searchbox', { name: 'Search documents' })
  await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(25))

  fireEvent.change(box, { target: { value: 'older' } })
  await waitFor(() => expect(resolveOld).toBeDefined())
  fireEvent.change(box, { target: { value: '' } })
  fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'application/pdf' } })
  await waitFor(() => expect(screen.getByRole('article', { name: 'note-900.md' })).toBeTruthy())
  await act(async () => resolveOld?.(Response.json([summary(901)])))
  expect(screen.queryByRole('article', { name: 'note-901.md' })).toBeNull()
  expect(screen.getByRole('article', { name: 'note-900.md' })).toBeTruthy()
  expect(screen.getByRole('status').textContent).toBe('Showing 1 result')
})

it('reports an offline search and lets the user retry', async () => {
  let offline = true
  vi.mocked(fetch).mockImplementation((input, init) => {
    const url = new URL(String(input), 'http://localhost')
    if (offline && url.pathname.endsWith('/search')) return Promise.reject(new TypeError('Network error'))
    return serveSearch(input, init)
  })
  renderSearch()
  await screen.findByText('Search failed')
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(screen.queryByText('No matching documents.')).toBeNull()
  offline = false
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(25))
  expect(screen.queryByText('Search failed')).toBeNull()
})
