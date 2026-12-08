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
    let trigger: HTMLElement | null = null
    const show = () => {
      const active = document.activeElement
      trigger = active instanceof HTMLElement ? active : null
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
    }
    const closedParent = dialog.parentElement?.closest('dialog:not([open])')
    const waitForParent = closedParent
      ? new MutationObserver(() => {
          if (!closedParent.hasAttribute('open')) return
          waitForParent?.disconnect()
          show()
        })
      : null
    if (closedParent && waitForParent) waitForParent.observe(closedParent, { attributeFilter: ['open'] })
    else show()

    return () => {
      waitForParent?.disconnect()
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
        if (event.defaultPrevented) return
        if (!event.currentTarget.showModal && event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onClose()
          return
        }
        if (event.key !== 'Tab') return
        const controls = [
          ...event.currentTarget.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex="0"]',
          ),
        ].filter((control) => control.tabIndex >= 0 && control.checkVisibility({ visibilityProperty: true }))
        const first = controls[0]
        const last = controls.at(-1)
        if (event.shiftKey && document.activeElement === first && last) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && document.activeElement === last && first) {
          event.preventDefault()
          first.focus()
        }
      }}
    >
      {title && <h2 id={headingId}>{title}</h2>}
      {children}
    </dialog>
  )
}
