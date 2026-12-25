// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Document } from '../api'
import type { PdfViewState } from '../documentSessions'

const pdfjs = vi.hoisted(() => ({
  open: vi.fn(),
  getPage: vi.fn(),
  getTextContent: vi.fn(),
  renderPage: vi.fn(),
  destroy: vi.fn(async () => undefined),
}))

vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: 'worker.js' }))
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  getDocument: ({ url }: { url: string }) => ({ promise: pdfjs.open(url), destroy: pdfjs.destroy }),
  TextLayer: class {
    render = async () => undefined
    cancel = () => undefined
  },
}))

import { PdfViewer } from './PdfViewer'

const page = {
  getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
  getTextContent: pdfjs.getTextContent,
  render: pdfjs.renderPage,
  cleanup: () => undefined,
}
const setDraft = vi.fn()

beforeEach(() => {
  vi.resetAllMocks()
  pdfjs.destroy.mockResolvedValue(undefined)
  pdfjs.getPage.mockResolvedValue(page)
  pdfjs.getTextContent.mockResolvedValue({ items: [] })
  pdfjs.renderPage.mockReturnValue({ promise: Promise.resolve(), cancel: () => undefined })
  pdfjs.open.mockResolvedValue({ numPages: 2, getPage: pdfjs.getPage })
  class Observer {
    observe = () => undefined
    disconnect = () => undefined
  }
  vi.stubGlobal('ResizeObserver', Observer)
  vi.stubGlobal('IntersectionObserver', Observer)
  HTMLElement.prototype.setPointerCapture = () => undefined
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function pdfDocument(id: string): Document {
  return {
    document_id: id,
    title: 'Paper',
    content_type: 'application/pdf',
    path: 'paper.pdf',
    current_revision_id: 'rev-1',
    content: '',
    content_hash: 'hash',
    size_bytes: 1,
    materialization_state: 'clean',
    file_hash: 'hash',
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
    pdf_page_count: 2,
    pdf_extraction_status: 'ready',
    pdf_extraction_error: null,
    supersedes_document_id: null,
  }
}

const customScale = (scale: number): PdfViewState => ({
  pageNumber: 1,
  scale,
  zoomMode: 'custom',
  scrollTop: 0,
})

const client = new QueryClient()

function viewer(id = 'doc-1', scale = 1) {
  return (
    <QueryClientProvider client={client}>
      <PdfViewer
        document={pdfDocument(id)}
        pdfState={customScale(scale)}
        setPageNumber={() => undefined}
        updatePdfState={() => undefined}
        annotations={[]}
        onSelectAnnotation={() => undefined}
        onOpenResearch={() => undefined}
        setDraft={setDraft}
      />
    </QueryClientProvider>
  )
}

const pages = () => screen.queryAllByRole('article')

function firstPage() {
  const element = screen.getByRole('article', { name: 'PDF page 1' })
  element.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100)
  return element
}

const areaPreview = () => document.querySelector('.pdf-area-preview')

it('explains a PDF that cannot be opened, and opens it on retry', async () => {
  pdfjs.open.mockRejectedValueOnce(new Error('Invalid PDF structure.'))
  render(viewer())
  expect(screen.getByText('Opening PDF')).toBeTruthy()
  expect(await screen.findByText('Invalid PDF structure.')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(pages()).toHaveLength(2))
  expect(screen.queryByText('The PDF could not be opened')).toBeNull()
})

it('never shows the pages of the previous document while the next one loads', async () => {
  const view = render(viewer('doc-1'))
  await waitFor(() => expect(pages()).toHaveLength(2))
  pdfjs.open.mockReturnValueOnce(new Promise(() => undefined))
  view.rerender(viewer('doc-2'))
  expect(pages()).toHaveLength(0)
  expect(screen.getByText('Opening PDF')).toBeTruthy()
})

it('keeps the same page elements when the scale changes', async () => {
  const view = render(viewer())
  await waitFor(() => expect(pages()).toHaveLength(2))
  const before = pages()
  view.rerender(viewer('doc-1', 1.5))
  expect(pages()).toEqual(before)
  expect(pages()[0]).toBe(before[0])
  await waitFor(() => expect(before[0]?.querySelector('canvas')?.style.width).toBe('900px'))
})

it('does not draw a page that left while its text was loading', async () => {
  let finishText: (text: { items: string[] }) => void = () => undefined
  pdfjs.getTextContent.mockReturnValue(new Promise((resolve) => (finishText = resolve)))
  const view = render(viewer())
  await waitFor(() => expect(pdfjs.getTextContent).toHaveBeenCalled())
  view.unmount()
  await act(async () => finishText({ items: [] }))
  expect(pdfjs.renderPage).not.toHaveBeenCalled()
})

it('reports a page that could not be drawn', async () => {
  pdfjs.renderPage.mockImplementation(() => ({
    promise: Promise.reject(new Error('bad image')),
    cancel: () => undefined,
  }))
  render(viewer())
  expect(await screen.findByText('Page 1 could not be drawn')).toBeTruthy()
})

it('drops a cancelled area drag and lets the person try again', async () => {
  render(viewer())
  await waitFor(() => expect(pages()).toHaveLength(2))
  fireEvent.click(screen.getByRole('button', { name: 'Area highlight' }))
  const element = firstPage()
  fireEvent.pointerDown(element, { pointerId: 1, clientX: 10, clientY: 10 })
  fireEvent.pointerMove(element, { pointerId: 1, clientX: 50, clientY: 50 })
  expect(areaPreview()).not.toBeNull()

  fireEvent.pointerCancel(element, { pointerId: 1 })
  expect(areaPreview()).toBeNull()
  fireEvent.pointerUp(element, { pointerId: 1 })
  expect(setDraft).not.toHaveBeenCalled()

  fireEvent.pointerDown(element, { pointerId: 2, clientX: 10, clientY: 10 })
  fireEvent.pointerMove(element, { pointerId: 2, clientX: 60, clientY: 60 })
  fireEvent.pointerUp(element, { pointerId: 2 })
  expect(setDraft).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ annotationType: 'area_highlight' }),
  )
  expect(screen.getByRole('button', { name: 'Area highlight' })).toBeTruthy()
})
