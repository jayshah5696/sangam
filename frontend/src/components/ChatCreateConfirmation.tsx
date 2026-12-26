import { useId } from 'react'
import { z } from 'zod'
import type { JsonPayload } from '../api'

export type DocumentContentType = 'text/markdown' | 'text/html'

export type CreateConfirmationRequest = {
  title: string
  content: string
  contentType: DocumentContentType
  path: string | null
}

export type CreateConfirmationInput = Record<string, JsonPayload>

const FORMAT_LABEL = {
  'text/markdown': 'Markdown',
  'text/html': 'HTML',
} satisfies Record<DocumentContentType, string>

const createConfirmationSchema = z.object({
  title: z.string().trim().min(1).max(240),
  content: z.string().max(2_000_000),
  content_type: z.enum(['text/markdown', 'text/html']).optional().default('text/markdown'),
  path: z.string().trim().min(1).max(500).nullable().optional().default(null),
})

export function parseCreateConfirmation(
  params: CreateConfirmationInput | null | undefined,
): CreateConfirmationRequest | null {
  const result = createConfirmationSchema.safeParse(params)
  if (!result.success) return null
  return {
    title: result.data.title,
    content: result.data.content,
    contentType: result.data.content_type,
    path: result.data.path,
  }
}

export function ChatCreateConfirmation({
  request,
  pending,
  error,
  onApprove,
  onCancel,
}: {
  request: CreateConfirmationRequest
  pending: boolean
  error: boolean
  onApprove: () => void
  onCancel: () => void
}) {
  const titleId = useId()
  const formatName = FORMAT_LABEL[request.contentType]
  return (
    <section className="chat-effect-confirmation" role="alertdialog" aria-labelledby={titleId}>
      <header>
        <h3 id={titleId}>
          Create {formatName} document "{request.title}"?
        </h3>
        {request.path && <code>{request.path}</code>}
      </header>
      <pre className="chat-create-preview" aria-label="Document content to create">
        <code>{request.content}</code>
      </pre>
      {error && (
        <p className="error-text" role="alert">
          The document could not be created. Try again.
        </p>
      )}
      <div className="chat-effect-actions">
        <button autoFocus type="button" className="primary-button" disabled={pending} onClick={onApprove}>
          {pending ? 'Creating…' : 'Create document'}
        </button>
        <button type="button" disabled={pending} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  )
}
