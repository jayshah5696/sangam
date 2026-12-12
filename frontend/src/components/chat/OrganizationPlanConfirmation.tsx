import { useId } from 'react'
import { ChevronDown, FolderInput } from 'lucide-react'
import type { ChatEffect, OrganizationOperation } from '../../api'
import { organizationOperationDetail, organizationOperationTitle } from '../../chatEffectCopy'

export function OrganizationPlanConfirmation({
  effect,
  operations,
  pending,
  error,
  onApprove,
  onCancel,
}: {
  effect: ChatEffect
  operations: OrganizationOperation[]
  pending: boolean
  error: boolean
  onApprove: () => void
  onCancel: () => void
}) {
  const titleId = useId()
  const expires = new Date(effect.expires_at).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  })
  return (
    <section
      className="chat-effect-confirmation organization-plan-review"
      role="alertdialog"
      aria-labelledby={titleId}
    >
      <header>
        <p className="section-label">Workspace effect</p>
        <h3 id={titleId}>
          Review {operations.length} organization change{operations.length === 1 ? '' : 's'}
        </h3>
        <p>
          Requested by {effect.requested_by} · expires at {expires}
        </p>
      </header>
      <details open={operations.length <= 6}>
        <summary>
          <FolderInput size="var(--icon-inline)" /> Inspect exact plan
          <ChevronDown size="var(--icon-inline)" />
        </summary>
        <ol className="organization-plan-operations">
          {operations.map((operation, index) => (
            <li key={`${operation.kind}-${index}`}>
              <strong>{organizationOperationTitle(operation)}</strong>
              <span>{organizationOperationDetail(operation)}</span>
            </li>
          ))}
        </ol>
      </details>
      {error && (
        <p className="error-text" role="alert">
          The decision could not be completed. Refresh the plan before trying again.
        </p>
      )}
      <div className="chat-effect-actions">
        <button type="button" className="secondary-action" disabled={pending} onClick={onCancel}>
          Cancel task
        </button>
        <button autoFocus type="button" className="primary-button" disabled={pending} onClick={onApprove}>
          {pending ? 'Applying…' : 'Approve exact plan'}
        </button>
      </div>
    </section>
  )
}
