// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Suspense } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

interface PageLocation {
  slug: string
  hash: string
  revision?: string
}

const page = vi.hoisted(() => {
  const location: PageLocation = { slug: 'one', hash: '' }
  return { location, getPublicationContent: vi.fn() }
})

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useLocation: ({ select }: { select: (location: PageLocation) => string }) => select(page.location),
}))
vi.mock('../api', () => ({ api: { getPublicationContent: page.getPublicationContent } }))
vi.mock('../components/CsvPreview', () => ({ CsvPreview: () => null }))
vi.mock('../components/HtmlPreview', () => ({ HtmlPreview: () => null }))
vi.mock('../components/TrustedHtmlPreview', () => ({ TrustedHtmlPreview: () => null }))
vi.mock('../components/MarkdownPreview', () => ({
  MarkdownPreview: () => (
    <>
      <p>First passage</p>
      <p>Second passage</p>
    </>
  ),
}))
vi.mock('../components/publication/PublicationEvidenceDrawer', () => ({
  PublicationEvidenceDrawer: ({ onHighlightPassage }: { onHighlightPassage: (text: string) => void }) => (
    <>
      <button onClick={() => onHighlightPassage('First passage')}>Find first</button>
      <button onClick={() => onHighlightPassage('Second passage')}>Find second</button>
    </>
  ),
}))

import { Route } from './p.$slug'

function PublicationPage() {
  const { component: Page } = Route.options
  return Page ? <Page /> : null
}

let client: QueryClient

beforeEach(() => {
  page.location = { slug: 'one', hash: '' }
  vi.spyOn(Route, 'useParams').mockImplementation(() => ({ slug: page.location.slug }))
  vi.spyOn(Route, 'useSearch').mockImplementation(() => ({ revision: page.location.revision }))
  client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  Element.prototype.scrollIntoView = () => undefined
  page.getPublicationContent.mockReset().mockImplementation(async (slug: string) => ({
    title: slug,
    content: '',
    content_type: 'text/markdown',
    revision_id: 'rev-1',
    is_latest: true,
    evidence: [{}],
  }))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const publication = () => (
  <QueryClientProvider client={client}>
    <Suspense>
      <PublicationPage />
    </Suspense>
  </QueryClientProvider>
)
const openPublication = () => act(async () => render(publication()))
const lastRequest = () => page.getPublicationContent.mock.lastCall
const drawer = () => screen.findByRole('button', { name: /evidence drawer/i })
const pulsing = () =>
  [...document.querySelectorAll('.evidence-highlight-pulse')].map((element) => element.textContent)

it('follows the token of the open link, keeps it across anchors, and never shares it', async () => {
  page.location.hash = 'token=first'
  const view = await openPublication()
  await screen.findByRole('heading', { name: 'one' })
  expect(lastRequest()).toEqual(['one', undefined, 'first'])

  page.location.hash = 'section-2'
  view.rerender(publication())
  expect(page.getPublicationContent).toHaveBeenCalledOnce()

  page.location.hash = 'token=second'
  view.rerender(publication())
  expect(lastRequest()).toEqual(['one', undefined, 'second'])

  page.location = { slug: 'two', hash: '' }
  view.rerender(publication())
  await screen.findByRole('heading', { name: 'two' })
  expect(lastRequest()).toEqual(['two', undefined, undefined])
})

it('closes the evidence drawer for another revision', async () => {
  const view = await openPublication()
  fireEvent.click(await drawer())
  expect((await drawer()).getAttribute('aria-expanded')).toBe('true')
  page.location.revision = 'rev-0'
  view.rerender(publication())
  expect((await drawer()).getAttribute('aria-expanded')).toBe('false')
})

it('highlights one passage at a time for the full pulse', async () => {
  const view = await openPublication()
  await drawer()
  vi.useFakeTimers()
  fireEvent.click(screen.getByText('Find first'))
  act(() => void vi.advanceTimersByTime(2_000))
  fireEvent.click(screen.getByText('Find second'))
  expect(pulsing()).toEqual(['Second passage'])
  act(() => void vi.advanceTimersByTime(2_000))
  expect(pulsing()).toEqual(['Second passage'])
  act(() => void vi.advanceTimersByTime(1_000))
  expect(pulsing()).toEqual([])

  fireEvent.click(screen.getByText('Find first'))
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})
