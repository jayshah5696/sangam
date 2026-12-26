import { useState, type ReactNode } from 'react'

/** A page list that shows the first rows and expands on request. */
export function CappedList({
  children,
  limit = 6,
  label,
}: {
  children: ReactNode[]
  limit?: number
  label?: string
}) {
  const [expanded, setExpanded] = useState(false)
  const hidden = expanded ? 0 : children.length - limit
  return (
    <>
      <ul className="page-list" aria-label={label}>
        {hidden > 0 ? children.slice(0, limit) : children}
      </ul>
      {hidden > 0 && (
        <button type="button" className="secondary-action list-more" onClick={() => setExpanded(true)}>
          Show {hidden} more
        </button>
      )}
    </>
  )
}
