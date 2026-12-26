import { useId } from 'react'
import type { ChatEffect, OrganizationOperation } from '../../api'
import {
  organizationOperationDetail,
  organizationOperationTitle,
  type ResourceNames,
} from '../../chatEffectCopy'

export function OrganizationPlanConfirmation({
  effect,
  operations,
  names,
  pending,
  error,
  onApprove,
  onCancel,
}: {
  effect: ChatEffect
  operations: OrganizationOperation[]
  names?: ResourceNames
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
        <h3 id={titleId}>
          Apply {operations.length} change{operations.length === 1 ? '' : 's'}?
        </h3>
        <p className="page-row-meta">Expires at {expires}</p>
      </header>
      <details open={operations.length <= 6}>
        <summary>Changes</summary>
        <ol className="organization-plan-operations">
          {operations.map((operation, index) => (
            <li key={`${operation.kind}-${index}`}>
              {organizationOperationTitle(operation, names)}
              <div className="page-row-meta">
                {organizationOperationDetail(operation, names).map((fact) => (
                  <span key={fact}>{fact}</span>
                ))}
              </div>
            </li>
          ))}
        </ol>
      </details>
      {error && (
        <p className="error-text" role="alert">
          Your decision could not be saved. Try again.
        </p>
      )}
      <div className="chat-effect-actions">
        <button autoFocus type="button" className="primary-button" disabled={pending} onClick={onApprove}>
          {pending ? 'Applying…' : `Apply ${operations.length} change${operations.length === 1 ? '' : 's'}`}
        </button>
        <button type="button" disabled={pending} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  )
}
