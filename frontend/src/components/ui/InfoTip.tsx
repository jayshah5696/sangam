import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Info } from 'lucide-react'
import { overlayContainer } from './overlayContainer'

/**
 * Secondary explanation behind an info button. Children must be text, not controls.
 * A click keeps it open after the pointer leaves. The next click closes it.
 */
export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  const tooltipId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const tooltipRef = useRef<HTMLDivElement>(null)
  const [container, setContainer] = useState<Element | null>(null)
  const [position, setPosition] = useState({ top: 0, left: 0 })
  const pinned = useRef(false)
  const openedByFocus = useRef(false)

  const open = () => {
    if (triggerRef.current) setContainer(overlayContainer(triggerRef.current))
  }
  const close = () => setContainer(null)

  useLayoutEffect(() => {
    if (!container) return
    const place = () => {
      const trigger = triggerRef.current?.getBoundingClientRect()
      const tooltip = tooltipRef.current?.getBoundingClientRect()
      if (!trigger || !tooltip) return
      const edge = 8
      const centered = trigger.left + (trigger.width - tooltip.width) / 2
      const left = Math.max(edge, Math.min(centered, window.innerWidth - tooltip.width - edge))
      const fitsBelow = trigger.bottom + tooltip.height <= window.innerHeight - edge
      setPosition({ top: fitsBelow ? trigger.bottom : Math.max(edge, trigger.top - tooltip.height), left })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [container])

  useEffect(() => {
    if (!container) return
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setContainer(null)
    }
    const onOutside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !triggerRef.current?.contains(event.target) &&
        !tooltipRef.current?.contains(event.target)
      )
        setContainer(null)
    }
    window.addEventListener('keydown', onEscape, true)
    document.addEventListener('pointerdown', onOutside, true)
    return () => {
      pinned.current = false
      openedByFocus.current = false
      window.removeEventListener('keydown', onEscape, true)
      document.removeEventListener('pointerdown', onOutside, true)
    }
  }, [container])

  return (
    <span
      className="info-tip"
      onPointerEnter={(event) => event.pointerType === 'mouse' && open()}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse' && !pinned.current && !openedByFocus.current) close()
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="info-tip-button"
        aria-label={label}
        aria-describedby={container ? tooltipId : undefined}
        onFocus={() => {
          open()
          openedByFocus.current = true
        }}
        onBlur={close}
        onClick={() => {
          if (pinned.current) close()
          else {
            open()
            pinned.current = true
          }
        }}
      >
        <Info size="var(--icon-inline)" aria-hidden="true" />
      </button>
      {container &&
        createPortal(
          <div ref={tooltipRef} id={tooltipId} role="tooltip" className="info-tip-popover" style={position}>
            <div className="info-tip-content">{children}</div>
          </div>,
          container,
        )}
    </span>
  )
}
