import { useId } from 'react'
import { z } from 'zod'
import type { Publication } from '../../api'

export type PublishConfirmationRequest = {
  documentId: string
  documentTitle: string
  slug: string
  accessPolicy: Publication['access_policy']
}

export type PublishConfirmationInput = {
  document_id?: string
  document_title?: string
  slug?: string
  access_policy?: string
}

const publishConfirmationParamsSchema = z.object({
  document_id: z.string().trim().min(1).max(200),
  document_title: z.string().trim().optional(),
  slug: z.string().trim().min(1).max(200),
  access_policy: z.enum(['private', 'unlisted', 'public']),
})

export function parsePublishConfirmation(
  params: PublishConfirmationInput | null | undefined,
): PublishConfirmationRequest | null {
  const result = publishConfirmationParamsSchema.safeParse(params)
  if (!result.success) {
    return null
  }
  return {
    documentId: result.data.document_id,
    documentTitle: result.data.document_title || 'Untitled document',
    slug: result.data.slug,
    accessPolicy: result.data.access_policy,
  }
}

export function PublishConfirmationCard({
  request,
  publishing,
  error,
  onApprove,
  onCancel,
}: {
  request: PublishConfirmationRequest
  publishing: boolean
  error: boolean
  onApprove: () => void
  onCancel: () => void
}) {
  const titleId = useId()
  const reach = {
    private: 'Only authenticated Sangam users can open it.',
    unlisted: 'Anyone with the one-time access link can open it.',
    public: 'Anyone who knows or discovers the URL can open it.',
  }[request.accessPolicy]
  return (
    <section className="chat-effect-confirmation" role="alertdialog" aria-labelledby={titleId}>
      <div>
        <p className="section-label">External side effect</p>
        <strong id={titleId}>Publish “{request.documentTitle}”?</strong>
        <span>
          Chat requested <b>{request.accessPolicy}</b> access at <code>/p/{request.slug}</code>. {reach}
        </span>
        <small>No publication is created unless you approve this exact request.</small>
        {error && (
          <p className="error-text" role="alert">
            Publishing failed. Nothing was confirmed to the assistant; retry or cancel.
          </p>
        )}
      </div>
      <div className="chat-effect-actions">
        <button autoFocus type="button" className="primary-button" disabled={publishing} onClick={onApprove}>
          {publishing ? 'Publishing…' : `Approve ${request.accessPolicy} publication`}
        </button>
        <button type="button" className="secondary-action" disabled={publishing} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  )
}
