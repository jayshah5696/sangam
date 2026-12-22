// @vitest-environment jsdom

import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Publication } from '../api'
import { PublicationCard } from './publications'

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => () => ({}),
  lazyRouteComponent: () => null,
  Link: (props: { children: ReactNode }) => <span>{props.children}</span>,
}))

const publication: Publication = {
  access_policy: 'public',
  active: true,
  app_manifest: null,
  created_at: '2026-12-01T00:00:00Z',
  created_by: 'user-1',
  document_id: 'doc-1',
  document_path: 'notes/report.md',
  document_revision_id: 'rev-2',
  document_title: 'Q3 Report',
  evidence: [],
  has_active_token: false,
  publication_id: 'pub-1',
  revision_id: 'rev-2',
  slug: 'q3-report',
  updated_at: '2026-12-01T00:00:00Z',
  updated_by: 'user-1',
  url: 'https://sangam.example.test/p/q3-report',
  version: 1,
}

describe('PublicationCard copy URL', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('shows the publication URL for manual copy when the clipboard write rejects', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    })

    renderCard()
    fireEvent.click(screen.getByRole('button', { name: 'Copy URL for Q3 Report' }))

    expect((await screen.findByRole('alert')).textContent).toContain('Clipboard access failed')
    expect(screen.getByDisplayValue(publication.url)).toBe(screen.getByLabelText('URL for Q3 Report'))
  })

  it('shows the publication URL for manual copy when the clipboard API is unavailable', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })

    renderCard()
    fireEvent.click(screen.getByRole('button', { name: 'Copy URL for Q3 Report' }))

    expect((await screen.findByRole('alert')).textContent).toContain('Clipboard access failed')
    expect(screen.getByDisplayValue(publication.url)).toBe(screen.getByLabelText('URL for Q3 Report'))
  })

  it('clears the copy failure after a later successful copy', async () => {
    const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValueOnce(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    renderCard()
    const copyButton = screen.getByRole('button', { name: 'Copy URL for Q3 Report' })
    fireEvent.click(copyButton)
    await screen.findByRole('alert')

    fireEvent.click(copyButton)
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(writeText).toHaveBeenLastCalledWith(publication.url)
  })
})

function renderCard() {
  return render(
    <PublicationCard
      publication={publication}
      rotatePending={false}
      unpublishPending={false}
      onEdit={vi.fn()}
      onRotate={vi.fn()}
      onUnpublish={vi.fn()}
    />,
  )
}
