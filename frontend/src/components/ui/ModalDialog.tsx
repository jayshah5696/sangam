import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'

export interface ModalDialogProps {
  title?: string
  ariaLabel?: string
  ariaLabelledBy?: string
  className?: string
  inert?: boolean
  onClose: () => void
  children: ReactNode
  /** Keep children mounted while closed when a caller owns an editable draft. */
  open?: boolean
}

/**
 * Shared accessible modal dialog anatomy across Sangam.
 * Enforces native <dialog> semantics, showModal overlay, focus trapping,
 * focus restoration to trigger, Esc cancellation, and backdrop click dismiss.
 */
export function ModalDialog({
  title,
  ariaLabel,
  ariaLabelledBy,
  className = '',
  inert,
  onClose,
  children,
  open = true,
}: ModalDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const generatedId = useId()
  const headingId = ariaLabelledBy || (title ? generatedId : undefined)

  useLayoutEffect(() => {
    if (!open) return
    const dialog = dialogRef.current
    if (!dialog) return
    const active = document.activeElement
    const trigger = active instanceof HTMLElement ? active : null
    if (dialog.showModal) {
      dialog.showModal()
    } else {
      dialog.setAttribute('open', '')
      dialog
        .querySelector<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]',
        )
        ?.focus()
    }
    dialog.querySelector<HTMLElement>('[autofocus], [data-autofocus]')?.focus()

    return () => {
      if (dialog.open) {
        if (dialog.close) {
          dialog.close()
        } else {
          dialog.removeAttribute('open')
        }
      }
      if (trigger && trigger.isConnected) {
        trigger.focus()
      }
    }
  }, [open])

  return (
    <dialog
      ref={dialogRef}
      className={`shared-dialog ${className}`.trim()}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      aria-labelledby={headingId}
      inert={inert}
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect()
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom)
          onClose()
      }}
      onKeyDown={(event) => {
        if (!event.currentTarget.showModal && event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
      }}
    >
      {title && <h2 id={headingId}>{title}</h2>}
      {children}
    </dialog>
  )
}
