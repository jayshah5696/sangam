import {
  memo,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type Ref,
} from 'react'
import { flushSync } from 'react-dom'
import { isComposingKey } from '../keyboard'
import { useMediaQuery } from '../useMediaQuery'
import { visibleWorkspaceRows, type WorkspaceNode } from '../workspaceTree'
import { useTreeDrag } from './useTreeDrag'

export type WorkspaceTreeHandle = {
  focusItem: (id: string) => void
  scrollToItem: (id: string) => void
  startRename: (id: string) => void
}

export type WorkspaceTreeProps = {
  ref?: Ref<WorkspaceTreeHandle>
  label: string
  roots: WorkspaceNode[]
  collapsed: ReadonlySet<string>
  selected: ReadonlySet<string>
  pendingName: { id: string; name: string } | null
  onCollapsedChange: (collapsed: Set<string>) => void
  onSelectedChange: (selected: Set<string>) => void
  onOpen: (id: string) => void
  onRename: (id: string, name: string) => void
  onMenu: (id: string, anchor: HTMLElement, rect: DOMRect) => void
  canDrag: (ids: string[]) => boolean
  canDrop: (ids: string[], folderId: string | null) => boolean
  onDrop: (ids: string[], folderId: string | null) => void
}

const OVERSCAN = 10
const ROW_HEIGHT = 24
const TOUCH_ROW_HEIGHT = 44
const TYPEAHEAD_MS = 600

type RowProps = {
  top: number
  id: string
  name: string
  kind: WorkspaceNode['kind']
  count: number | undefined
  countLabel: string
  editable: boolean
  level: number
  position: number
  setSize: number
  expanded: boolean | undefined
  selected: boolean
  tabbable: boolean
  dropTarget: boolean
  held: boolean
  renaming: boolean
  onRenameEnd: (name: string | null) => void
}

const Row = memo(function Row(props: RowProps) {
  const { id, name, kind, count, renaming, onRenameEnd } = props
  const countLabel = `${count} ${props.countLabel}`
  return (
    <div
      role="treeitem"
      className="file-tree-row"
      data-id={id}
      data-kind={kind}
      data-drop={props.dropTarget || undefined}
      data-held={props.held || undefined}
      aria-label={count === undefined ? name : `${name}, ${countLabel}`}
      aria-level={props.level}
      aria-posinset={props.position}
      aria-setsize={props.setSize}
      aria-expanded={props.expanded}
      aria-selected={props.selected}
      tabIndex={props.tabbable ? 0 : -1}
      // SAFETY: CSS custom variable in inline style object
      style={{ '--level': props.level - 1, top: props.top } as CSSProperties}
    >
      {renaming ? (
        <input
          autoFocus
          className="file-tree-rename"
          aria-label={`Rename ${name}`}
          defaultValue={name}
          onFocus={(event) => {
            const dot = kind === 'document' ? name.lastIndexOf('.') : -1
            event.currentTarget.setSelectionRange(0, dot > 0 ? dot : name.length)
          }}
          onBlur={(event) => onRenameEnd(event.currentTarget.value)}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (isComposingKey(event.nativeEvent)) return
            if (event.key !== 'Enter' && event.key !== 'Escape') return
            event.preventDefault()
            onRenameEnd(event.key === 'Enter' ? event.currentTarget.value : null)
          }}
        />
      ) : (
        <>
          <span className="file-tree-name" title={name}>
            {name}
          </span>{' '}
          {count !== undefined && (
            <span className="file-tree-count" title={countLabel}>
              {count}
            </span>
          )}
          {props.editable && (
            <button
              type="button"
              className="file-tree-options"
              tabIndex={-1}
              aria-label={`Options for ${name}`}
            />
          )}
        </>
      )}
    </div>
  )
})

function rowIdAt(target: EventTarget | null) {
  return target instanceof Element
    ? (target.closest<HTMLElement>('.file-tree-row')?.dataset.id ?? null)
    : null
}

/**
 * Sidebar tree for ID-based items. It draws the rows near the viewport, and always the row that Tab
 * reaches, so scrolling can never leave the tree without a keyboard entry point.
 */
export function WorkspaceTree({
  ref,
  label,
  roots,
  collapsed,
  selected,
  pendingName,
  onCollapsedChange,
  onSelectedChange,
  onOpen,
  onRename,
  onMenu,
  canDrag,
  canDrop,
  onDrop,
}: WorkspaceTreeProps) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const anchorId = useRef<string | null>(null)
  const typeahead = useRef({ text: '', at: 0 })
  const renameOpen = useRef(false)
  const hasFocus = useRef(false)
  const focusedIndex = useRef(0)
  const rowHeight = useMediaQuery('(pointer: coarse)') ? TOUCH_ROW_HEIGHT : ROW_HEIGHT
  const [span, setSpan] = useState({ first: 0, last: 60 })
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const rows = useMemo(() => visibleWorkspaceRows(roots, collapsed), [roots, collapsed])
  const indexById = useMemo(() => new Map(rows.map((row, index) => [row.node.id, index])), [rows])
  const tabStop =
    focusedId && indexById.has(focusedId)
      ? focusedId
      : ([...selected].find((id) => indexById.has(id)) ?? rows[0]?.node.id)

  const measure = () => {
    const viewport = viewportRef.current
    if (!viewport) return
    const step = OVERSCAN / 2
    const first = Math.floor(viewport.scrollTop / rowHeight / step) * step - OVERSCAN
    const last = first + Math.ceil(viewport.clientHeight / rowHeight / step) * step + step + OVERSCAN * 2
    setSpan((previous) => (previous.first === first && previous.last === last ? previous : { first, last }))
  }
  const latestMeasure = useRef(measure)
  useLayoutEffect(() => {
    latestMeasure.current = measure
  })
  useLayoutEffect(() => {
    latestMeasure.current()
    const observer = new ResizeObserver(() => latestMeasure.current())
    if (viewportRef.current) observer.observe(viewportRef.current)
    return () => observer.disconnect()
  }, [rowHeight])

  const rowElement = (id: string) =>
    viewportRef.current?.querySelector<HTMLElement>(`.file-tree-row[data-id="${CSS.escape(id)}"]`) ?? null
  const nodeAt = (id: string | null) => (id === null ? undefined : rows[indexById.get(id) ?? -1]?.node)
  const focusRow = (id: string | undefined) => {
    if (!id || !indexById.has(id)) return
    flushSync(() => setFocusedId(id))
    rowElement(id)?.focus()
  }

  useLayoutEffect(() => {
    const index = focusedId === null ? undefined : indexById.get(focusedId)
    if (index !== undefined) focusedIndex.current = index
    else if (hasFocus.current && tabStop) {
      const nearest = rows[Math.min(focusedIndex.current, rows.length - 1)]?.node.id ?? tabStop
      ;(rowElement(nearest) ?? rowElement(tabStop))?.focus()
    }
  }, [focusedId, indexById, rows, tabStop])

  const setOpen = (id: string, open: boolean) => {
    const next = new Set(collapsed)
    if (open) next.delete(id)
    else next.add(id)
    onCollapsedChange(next)
  }
  const onlySelected = selected.size === 1 ? [...selected][0]! : null
  useEffect(() => {
    if (onlySelected) anchorId.current = onlySelected
  }, [onlySelected])
  const selectOnly = (id: string) => {
    anchorId.current = id
    onSelectedChange(new Set([id]))
  }
  const selectRange = (id: string) => {
    const to = indexById.get(id) ?? 0
    const anchor = [anchorId.current ?? id, ...selected].find((item) => indexById.has(item)) ?? id
    const from = indexById.get(anchor) ?? to
    anchorId.current = anchor
    const range = rows.slice(Math.min(from, to), Math.max(from, to) + 1)
    onSelectedChange(new Set(range.map((row) => row.node.id)))
  }
  const toggleSelected = (id: string) => {
    const next = new Set(selected)
    if (!next.delete(id)) next.add(id)
    anchorId.current = id
    onSelectedChange(next)
  }
  const activate = (node: WorkspaceNode) => {
    selectOnly(node.id)
    if (node.kind === 'folder') setOpen(node.id, collapsed.has(node.id))
    else onOpen(node.id)
  }
  const openMenu = (id: string, point?: { x: number; y: number }) => {
    if (!nodeAt(id)?.editable) return
    focusRow(id)
    const element = rowElement(id)
    if (!element) return
    onMenu(id, element, point ? new DOMRect(point.x, point.y) : element.getBoundingClientRect())
  }
  const startRename = (id: string) => {
    if (!nodeAt(id)?.editable) return
    renameOpen.current = true
    setFocusedId(id)
    setRenamingId(id)
  }

  useImperativeHandle(ref, () => ({
    focusItem: focusRow,
    startRename,
    scrollToItem: (id) => {
      const viewport = viewportRef.current
      const index = indexById.get(id)
      if (!viewport || index === undefined) return
      const top = index * rowHeight
      const bottom = top + rowHeight
      if (top < viewport.scrollTop) viewport.scrollTop = top
      else if (bottom > viewport.scrollTop + viewport.clientHeight)
        viewport.scrollTop = bottom - viewport.clientHeight
    },
  }))

  const { pressed, ghostRef, onPointerDown, isTouchPress, wasDrag } = useTreeDrag({
    viewportRef,
    rowIdAt,
    idsFor: (id) => (selected.has(id) ? [...selected] : [id]),
    canDrag,
    targetFor: (id) => {
      const node = nodeAt(id)
      return { folderId: node?.kind === 'folder' ? node.id : (node?.parentId ?? null) }
    },
    canDrop,
    onDrop,
    onHoverFolder: (id) => {
      if (collapsed.has(id)) setOpen(id, true)
    },
    onHold: openMenu,
  })

  const endRename = (name: string | null) => {
    const node = nodeAt(renamingId)
    if (!renameOpen.current) return
    renameOpen.current = false
    const element = node && rowElement(node.id)
    const keepFocus = element?.contains(document.activeElement)
    setRenamingId(null)
    if (keepFocus) element?.focus()
    const next = name?.trim()
    if (node && next && next !== node.name) onRename(node.id, next)
  }
  const latestEndRename = useRef(endRename)
  useEffect(() => {
    latestEndRename.current = endRename
  })
  const [onRenameEnd] = useState(() => (name: string | null) => latestEndRename.current(name))

  const onClick = (event: MouseEvent) => {
    const node = nodeAt(rowIdAt(event.target))
    if (!node || wasDrag() || node.id === renamingId) return
    if (event.target instanceof Element && event.target.closest('.file-tree-options')) openMenu(node.id)
    else if (event.shiftKey) selectRange(node.id)
    else if (event.metaKey || event.ctrlKey) toggleSelected(node.id)
    else activate(node)
  }

  const onContextMenu = (event: MouseEvent) => {
    const id = rowIdAt(event.target)
    if (!id || id === renamingId) return
    event.preventDefault()
    if (!isTouchPress()) openMenu(id, { x: event.clientX, y: event.clientY })
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (!(event.target instanceof HTMLElement) || event.target.role !== 'treeitem') return
    const node = nodeAt(rowIdAt(event.target))
    if (!node) return
    const index = indexById.get(node.id) ?? 0
    const command = event.metaKey || event.ctrlKey
    const goTo = (next: number) => {
      const id = rows[Math.max(0, Math.min(rows.length - 1, next))]?.node.id
      if (!id) return
      if (event.shiftKey && event.key.length > 1) selectRange(id)
      else anchorId.current = id
      focusRow(id)
    }
    if (event.key === 'ArrowDown') goTo(index + 1)
    else if (event.key === 'ArrowUp') goTo(index - 1)
    else if (event.key === 'Home') goTo(0)
    else if (event.key === 'End') goTo(rows.length - 1)
    else if (event.key === 'ArrowRight' && node.kind === 'folder') {
      if (collapsed.has(node.id)) setOpen(node.id, true)
      else if (node.children.length) goTo(index + 1)
    } else if (event.key === 'ArrowLeft') {
      if (node.kind === 'folder' && !collapsed.has(node.id)) setOpen(node.id, false)
      else if (node.parentId) goTo(indexById.get(node.parentId) ?? index)
    } else if (event.key === 'Enter' && !command && !event.altKey) activate(node)
    else if (event.key === ' ') toggleSelected(node.id)
    else if (event.key === 'F2') startRename(node.id)
    else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) openMenu(node.id)
    else if (command && event.key.toLowerCase() === 'a')
      onSelectedChange(new Set(rows.map((row) => row.node.id)))
    else if (event.key.length === 1 && !command && !event.altKey) {
      const recent = event.timeStamp - typeahead.current.at < TYPEAHEAD_MS
      const text = (recent ? typeahead.current.text : '') + event.key.toLowerCase()
      typeahead.current = { text, at: event.timeStamp }
      const from = text.length === 1 ? index + 1 : index
      const match = [...rows.slice(from), ...rows.slice(0, from)].find((row) =>
        row.node.name.toLowerCase().startsWith(text),
      )
      if (match) goTo(indexById.get(match.node.id) ?? index)
    } else return
    event.preventDefault()
  }

  const drawn = new Set<number>()
  for (let index = Math.max(0, span.first); index < Math.min(rows.length, span.last); index += 1)
    drawn.add(index)
  for (const id of [tabStop, renamingId, pressed?.sourceId]) {
    const index = indexById.get(id ?? '')
    if (index !== undefined) drawn.add(index)
  }

  return (
    <div
      ref={viewportRef}
      role="tree"
      aria-label={label}
      aria-multiselectable
      className="sangam-file-tree"
      data-drop-root={(pressed?.target && pressed.target.folderId === null) || undefined}
      // SAFETY: CSS custom variable in inline style object
      style={{ '--row-height': `${rowHeight}px` } as CSSProperties}
      onScroll={measure}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onFocus={(event) => {
        hasFocus.current = true
        setFocusedId(rowIdAt(event.target))
      }}
      onBlur={(event) => {
        hasFocus.current = event.currentTarget.contains(event.relatedTarget)
      }}
    >
      <div role="presentation" className="file-tree-rows" style={{ height: rows.length * rowHeight }}>
        {[...drawn]
          .sort((left, right) => left - right)
          .map((index) => {
            const { node, level, position, setSize } = rows[index]!
            return (
              <Row
                key={node.id}
                top={index * rowHeight}
                id={node.id}
                name={pendingName?.id === node.id ? pendingName.name : node.name}
                kind={node.kind}
                count={node.count}
                countLabel={node.countLabel}
                editable={node.editable}
                level={level}
                position={position}
                setSize={setSize}
                expanded={node.kind === 'folder' ? !collapsed.has(node.id) : undefined}
                selected={selected.has(node.id)}
                tabbable={node.id === tabStop}
                dropTarget={pressed?.target?.folderId === node.id}
                held={pressed?.sourceId === node.id}
                renaming={node.id === renamingId}
                onRenameEnd={onRenameEnd}
              />
            )
          })}
      </div>
      {pressed?.moving && (
        <div ref={ghostRef} className="file-tree-ghost" role="presentation">
          {pressed.ids.length === 1 ? nodeAt(pressed.sourceId)?.name : `${pressed.ids.length} items`}
        </div>
      )}
    </div>
  )
}
