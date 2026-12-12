import { ExternalLink } from 'lucide-react'

export function CompletionRow({
  label,
  detail,
  openLabel,
  href,
  onOpen,
  onDismiss,
}: {
  label: string
  detail?: React.ReactNode
  openLabel: string
  href?: string
  onOpen?: () => void
  onDismiss: () => void
}) {
  const openControl = href ? (
    <a className="secondary-action" href={href} target="_blank" rel="noreferrer">
      <ExternalLink size="var(--icon-inline)" />
      {openLabel}
    </a>
  ) : (
    <button type="button" className="secondary-action" onClick={onOpen}>
      {openLabel}
    </button>
  )
  return (
    <div className="chat-effect-complete" role="status">
      <div className="chat-effect-complete-copy">
        <strong>{label}</strong>
        {detail && <span>{detail}</span>}
      </div>
      <div className="chat-effect-complete-actions">
        {openControl}
        <button
          type="button"
          className="secondary-action"
          title="Dismiss banner (document is saved)"
          onClick={onDismiss}
        >
          Dismiss
        </button>
      </div>
    </div>
  )
}
