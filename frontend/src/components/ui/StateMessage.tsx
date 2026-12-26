import { AlertCircle, CloudOff, LoaderCircle } from 'lucide-react'
import type { ReactNode } from 'react'

export type StateMessageKind = 'loading' | 'empty' | 'error' | 'success' | 'offline'

export function StateMessage({
  kind,
  title,
  description,
  action,
  compact = false,
}: {
  kind: StateMessageKind
  title: string
  description?: string
  action?: ReactNode
  compact?: boolean
}) {
  const Icon = {
    loading: LoaderCircle,
    empty: null,
    error: AlertCircle,
    success: null,
    offline: CloudOff,
  }[kind]
  const role = kind === 'error' ? 'alert' : 'status'

  return (
    <div className={`ui-state ui-state-${kind} ${compact ? 'ui-state-compact' : ''}`} role={role}>
      <div className="ui-state-message">
        {Icon && (
          <Icon className={kind === 'loading' ? 'spin' : ''} size="var(--icon-control)" aria-hidden="true" />
        )}
        <div>
          <strong>{title}</strong>
          {description && <p>{description}</p>}
        </div>
      </div>
      {action}
    </div>
  )
}
