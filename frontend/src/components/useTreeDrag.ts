import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'

const MOUSE_THRESHOLD = 4
const TOUCH_THRESHOLD = 10
const TOUCH_HOLD_MS = 400
const EXPAND_HOVER_MS = 700
const EDGE = 32
const CLICK_MS = 300

export type DropTarget = { folderId: string | null }

type Session = {
  id: string
  ids: string[]
  pointerId: number
  touch: boolean
  startX: number
  startY: number
  x: number
  y: number
  active: boolean
  moved: boolean
  hold?: number
  frame?: number
  hoverId?: string | null
  hoverTimer?: number
}

type Options = {
  viewportRef: RefObject<HTMLElement | null>
  rowIdAt: (target: EventTarget | null) => string | null
  idsFor: (id: string) => string[]
  canDrag: (ids: string[]) => boolean
  targetFor: (rowId: string | null) => DropTarget
  canDrop: (ids: string[], folderId: string | null) => boolean
  onDrop: (ids: string[], folderId: string | null) => void
  onHoverFolder: (folderId: string) => void
  onHold: (id: string) => void
}

/**
 * One drag path for mouse, pen and touch. A mouse drag starts after a small move. A touch drag starts
 * after a long press, and a long press released in place opens the row menu instead. The touch listeners
 * stay on the viewport because iOS Safari ignores a scroll-blocking listener added after the touch starts.
 */
export function useTreeDrag(options: Options) {
  const latest = useRef(options)
  useEffect(() => {
    latest.current = options
  })
  const session = useRef<Session | null>(null)
  const suppressClick = useRef(false)
  const clickTimer = useRef<number | undefined>(undefined)
  const ghostRef = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState<{
    sourceId: string
    ids: string[]
    target: DropTarget | null
  } | null>(null)

  const [controller] = useState(() => {
    const swallowClick = () => {
      suppressClick.current = true
      window.clearTimeout(clickTimer.current)
      clickTimer.current = window.setTimeout(() => (suppressClick.current = false), CLICK_MS)
    }
    const update = () => {
      const current = session.current
      const viewport = latest.current.viewportRef.current
      if (!current?.active || !viewport) return
      if (ghostRef.current)
        ghostRef.current.style.transform = `translate(${current.x + 12}px, ${current.y + 12}px)`
      const box = viewport.getBoundingClientRect()
      const inside =
        current.x >= box.left && current.x <= box.right && current.y >= box.top && current.y <= box.bottom
      const candidate = inside
        ? latest.current.targetFor(latest.current.rowIdAt(document.elementFromPoint(current.x, current.y)))
        : null
      const target = candidate && latest.current.canDrop(current.ids, candidate.folderId) ? candidate : null
      const hoverId = candidate?.folderId ?? null
      if (hoverId !== current.hoverId) {
        window.clearTimeout(current.hoverTimer)
        current.hoverId = hoverId
        if (hoverId)
          current.hoverTimer = window.setTimeout(() => latest.current.onHoverFolder(hoverId), EXPAND_HOVER_MS)
      }
      setDragging((previous) =>
        previous &&
        previous.target?.folderId === target?.folderId &&
        Boolean(previous.target) === Boolean(target)
          ? previous
          : { sourceId: current.id, ids: current.ids, target },
      )
    }
    const autoScroll = () => {
      const current = session.current
      const viewport = latest.current.viewportRef.current
      if (!current?.active || !viewport) return
      const box = viewport.getBoundingClientRect()
      const before = viewport.scrollTop
      if (current.y < box.top + EDGE) viewport.scrollTop -= 8
      else if (current.y > box.bottom - EDGE) viewport.scrollTop += 8
      if (viewport.scrollTop !== before) update()
      current.frame = requestAnimationFrame(autoScroll)
    }
    const activate = () => {
      const current = session.current
      if (!current) return
      if (!latest.current.canDrag(current.ids)) {
        if (current.touch) latest.current.onHold(current.id)
        end()
        return
      }
      current.active = true
      setDragging({ sourceId: current.id, ids: current.ids, target: null })
      current.frame = requestAnimationFrame(autoScroll)
    }
    const move = (event: PointerEvent) => {
      const current = session.current
      if (!current || event.pointerId !== current.pointerId) return
      current.x = event.clientX
      current.y = event.clientY
      const distance = Math.hypot(current.x - current.startX, current.y - current.startY)
      if (distance > (current.touch ? TOUCH_THRESHOLD : MOUSE_THRESHOLD)) {
        current.moved = true
        if (!current.active) {
          if (current.touch) return end()
          activate()
        }
      }
      if (current.moved) update()
    }
    const up = (event: PointerEvent) => {
      const current = session.current
      if (!current || event.pointerId !== current.pointerId) return
      if (!current.active) return end()
      const box = latest.current.viewportRef.current?.getBoundingClientRect()
      const inside =
        box &&
        current.x >= box.left &&
        current.x <= box.right &&
        current.y >= box.top &&
        current.y <= box.bottom
      const target =
        current.moved && inside
          ? latest.current.targetFor(latest.current.rowIdAt(document.elementFromPoint(current.x, current.y)))
          : null
      swallowClick()
      const { ids, id, moved, touch } = current
      end()
      if (target && latest.current.canDrop(ids, target.folderId)) latest.current.onDrop(ids, target.folderId)
      else if (touch && !moved) latest.current.onHold(id)
    }
    const cancel = (event: PointerEvent) => {
      if (event.pointerId === session.current?.pointerId) end()
    }
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || !session.current?.active) return
      event.preventDefault()
      event.stopPropagation()
      window.addEventListener('pointerup', swallowClick, { once: true })
      end()
    }
    function end() {
      const current = session.current
      session.current = null
      if (current) {
        window.clearTimeout(current.hold)
        window.clearTimeout(current.hoverTimer)
        if (current.frame) cancelAnimationFrame(current.frame)
      }
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', escape, true)
      setDragging(null)
    }
    const start = (event: ReactPointerEvent) => {
      if (event.button !== 0 || !event.isPrimary) return
      const id = latest.current.rowIdAt(event.target)
      if (!id || (event.target instanceof Element && event.target.closest('input'))) return
      end()
      suppressClick.current = false
      const touch = event.pointerType === 'touch'
      session.current = {
        id,
        ids: latest.current.idsFor(id),
        pointerId: event.pointerId,
        touch,
        startX: event.clientX,
        startY: event.clientY,
        x: event.clientX,
        y: event.clientY,
        active: false,
        moved: false,
      }
      if (touch) session.current.hold = window.setTimeout(activate, TOUCH_HOLD_MS)
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
      window.addEventListener('pointercancel', cancel)
      window.addEventListener('keydown', escape, true)
    }
    return { start, end }
  })

  useEffect(() => controller.end, [controller])

  useEffect(() => {
    const viewport = latest.current.viewportRef.current
    if (!viewport) return
    const holdScroll = (event: TouchEvent) => {
      if (session.current?.active) event.preventDefault()
    }
    const skipClick = (event: TouchEvent) => {
      if (suppressClick.current && event.cancelable) event.preventDefault()
    }
    viewport.addEventListener('touchmove', holdScroll, { passive: false })
    viewport.addEventListener('touchend', skipClick, { passive: false })
    return () => {
      viewport.removeEventListener('touchmove', holdScroll)
      viewport.removeEventListener('touchend', skipClick)
    }
  }, [])

  return {
    dragging,
    ghostRef,
    onPointerDown: controller.start,
    isTouchPress: () => Boolean(session.current?.touch),
    wasDrag: () => suppressClick.current,
  }
}
