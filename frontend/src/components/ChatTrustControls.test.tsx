// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ChatContextBanner,
  CitationNavigationStatus,
  parsePublishConfirmation,
  PublishConfirmationCard,
} from './ChatPanel'

vi.mock('@openai/chatkit-react', () => ({ ChatKit: () => null, useChatKit: () => ({ control: {} }) }))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => () => Promise.resolve() }))
vi.mock('../theme', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../theme')>()),
  useTheme: () => ({ preferences: { theme: 'river' } }),
}))
vi.mock('./RevisionMergeView', () => ({ RevisionMergeView: () => null }))

afterEach(cleanup)

describe('chat trust controls', () => {
  it('parses only a complete, supported publication request', () => {
    expect(
      parsePublishConfirmation({
        document_id: 'doc-1',
        document_title: 'Release notes',
        slug: 'release-notes',
        access_policy: 'public',
      }),
    ).toEqual({
      documentId: 'doc-1',
      documentTitle: 'Release notes',
      slug: 'release-notes',
      accessPolicy: 'public',
    })
    expect(parsePublishConfirmation({ document_id: 'doc-1', slug: 'x', access_policy: 'world' })).toBeNull()
  })

  it('requires an explicit approval or cancellation for the exact public request', () => {
    const onApprove = vi.fn()
    const onCancel = vi.fn()
    render(
      <PublishConfirmationCard
        request={{
          documentId: 'doc-1',
          documentTitle: 'Release notes',
          slug: 'release-notes',
          accessPolicy: 'public',
        }}
        publishing={false}
        error={false}
        onApprove={onApprove}
        onCancel={onCancel}
      />,
    )
    expect(screen.getByRole('alertdialog', { name: 'Publish “Release notes”?' })).toBeTruthy()
    expect(onApprove).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalledOnce()
    expect(onApprove).not.toHaveBeenCalled()
  })

  it('names the document in use and lets the user remove it', () => {
    const onClear = vi.fn()
    render(<ChatContextBanner document={{ title: 'Release notes' }} onClear={onClear} />)
    expect(screen.getByText('About Release notes')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove document context' }))
    expect(onClear).toHaveBeenCalledOnce()
  })

  it('shows when the current head differs from a pinned citation', () => {
    const currentDocument = {
      document_id: 'doc-1',
      current_revision_id: 'rev-current',
    }
    render(
      <CitationNavigationStatus
        target={{ documentId: 'doc-1', revisionId: 'rev-cited', pageNumber: 8, annotationId: 'note-3' }}
        currentDocument={currentDocument}
        onClose={vi.fn()}
      />,
    )
    expect(screen.getByText('This source changed after the answer.')).toBeTruthy()
  })
})
