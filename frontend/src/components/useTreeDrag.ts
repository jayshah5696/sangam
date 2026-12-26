import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'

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
  stage: 'pressed' | 'held' | 'dragging' | 'cancelled'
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
 * One drag path for mouse, pen and touch. A mouse press drags after a small move. A touch press must
 * first be held. If it then moves it drags, and if it is released in place it opens the row menu. A
 * cancelled press stays tracked until release, so its click never reaches a row. The touch listeners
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
  const [pressed, setPressed] = useState<{
    sourceId: string
    ids: string[]
    moving: boolean
    target: DropTarget | null
  } | null>(null)

  const [controller] = useState(() => {
    const swallowClick = () => {
      suppressClick.current = true
      window.clearTimeout(clickTimer.current)
      clickTimer.current = window.setTimeout(() => (suppressClick.current = false), CLICK_MS)
    }
    const placeGhost = () => {
      if (session.current && ghostRef.current)
        ghostRef.current.style.transform = `translate(${session.current.x + 12}px, ${session.current.y + 12}px)`
    }
    const targetUnder = (current: Session) => {
      const box = latest.current.viewportRef.current?.getBoundingClientRect()
      if (
        !box ||
        current.x < box.left ||
        current.x > box.right ||
        current.y < box.top ||
        current.y > box.bottom
      )
        return null
      return latest.current.targetFor(latest.current.rowIdAt(document.elementFromPoint(current.x, current.y)))
    }
    const update = () => {
      const current = session.current
      if (current?.stage !== 'dragging') return
      placeGhost()
      const candidate = targetUnder(current)
      const target = candidate && latest.current.canDrop(current.ids, candidate.folderId) ? candidate : null
      const over = candidate?.folderId ?? null
      const hoverId = over !== null && current.ids.includes(over) ? null : over
      if (hoverId !== current.hoverId) {
        window.clearTimeout(current.hoverTimer)
        current.hoverId = hoverId
        if (hoverId)
          current.hoverTimer = window.setTimeout(() => latest.current.onHoverFolder(hoverId), EXPAND_HOVER_MS)
      }
      setPressed((previous) =>
        previous?.moving &&
        previous.target?.folderId === target?.folderId &&
        Boolean(previous.target) === Boolean(target)
          ? previous
          : { sourceId: current.id, ids: current.ids, moving: true, target },
      )
    }
    const autoScroll = () => {
      const current = session.current
      const viewport = latest.current.viewportRef.current
      if (current?.stage !== 'dragging' || !viewport) return
      const box = viewport.getBoundingClientRect()
      const before = viewport.scrollTop
      if (current.x >= box.left && current.x <= box.right) {
        if (current.y < box.top + EDGE) viewport.scrollTop -= 8
        else if (current.y > box.bottom - EDGE) viewport.scrollTop += 8
      }
      if (viewport.scrollTop !== before) update()
      current.frame = requestAnimationFrame(autoScroll)
    }
    const hold = () => {
      const current = session.current
      if (!current) return
      current.stage = 'held'
      setPressed({ sourceId: current.id, ids: current.ids, moving: false, target: null })
    }
    const move = (event: PointerEvent) => {
      const current = session.current
      if (!current || event.pointerId !== current.pointerId) return
      if (!current.touch && event.buttons === 0) return end()
      current.x = event.clientX
      current.y = event.clientY
      const distance = Math.hypot(current.x - current.startX, current.y - current.startY)
      if (!current.moved && distance > (current.touch ? TOUCH_THRESHOLD : MOUSE_THRESHOLD)) {
        current.moved = true
        if (current.touch && current.stage === 'pressed') return end()
        if (current.stage !== 'cancelled' && latest.current.canDrag(current.ids)) {
          current.stage = 'dragging'
          if (!current.touch) latest.current.viewportRef.current?.setPointerCapture(current.pointerId)
          current.frame = requestAnimationFrame(autoScroll)
        }
      }
      update()
    }
    const up = (event: PointerEvent) => {
      const current = session.current
      if (!current || event.pointerId !== current.pointerId) return
      const { id, ids, stage, moved } = current
      const target = stage === 'dragging' ? targetUnder(current) : null
      if (stage !== 'pressed') swallowClick()
      end()
      if (target && latest.current.canDrop(ids, target.folderId)) latest.current.onDrop(ids, target.folderId)
      else if (stage === 'held' && !moved) latest.current.onHold(id)
    }
    const cancel = (event: PointerEvent) => {
      if (event.pointerId === session.current?.pointerId) end()
    }
    const escape = (event: globalThis.KeyboardEvent) => {
      const current = session.current
      if (event.key !== 'Escape' || !current || current.stage === 'pressed') return
      event.preventDefault()
      event.stopPropagation()
      current.stage = 'cancelled'
      window.clearTimeout(current.hoverTimer)
      setPressed(null)
    }
    function end() {
      const current = session.current
      session.current = null
      if (current) {
        window.clearTimeout(current.hold)
        window.clearTimeout(current.hoverTimer)
        if (current.frame) cancelAnimationFrame(current.frame)
        const viewport = latest.current.viewportRef.current
        if (viewport?.hasPointerCapture(current.pointerId)) viewport.releasePointerCapture(current.pointerId)
      }
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', end)
      setPressed(null)
    }
    const start = (event: ReactPointerEvent) => {
      suppressClick.current = false
      if (event.button !== 0 || !event.isPrimary) return
      const id = latest.current.rowIdAt(event.target)
      if (!id || (event.target instanceof Element && event.target.closest('input, button'))) return
      end()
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
        stage: 'pressed',
        moved: false,
      }
      if (touch) session.current.hold = window.setTimeout(hold, TOUCH_HOLD_MS)
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
      window.addEventListener('pointercancel', cancel)
      window.addEventListener('keydown', escape, true)
      window.addEventListener('blur', end)
    }
    return { start, end, placeGhost }
  })

  useLayoutEffect(() => controller.placeGhost(), [controller, pressed])

  useEffect(() => controller.end, [controller])

  useEffect(() => {
    const viewport = latest.current.viewportRef.current
    if (!viewport) return
    const holdScroll = (event: TouchEvent) => {
      if (session.current && session.current.stage !== 'pressed' && event.cancelable) event.preventDefault()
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
    pressed,
    ghostRef,
    onPointerDown: controller.start,
    isTouchPress: () => Boolean(session.current?.touch),
    wasDrag: () => suppressClick.current,
  }
}
