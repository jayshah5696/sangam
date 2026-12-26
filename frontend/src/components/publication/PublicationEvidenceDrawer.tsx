import { useEffect, useId, useState } from 'react'
import { ExternalLink, X } from 'lucide-react'
import type { PublishedEvidenceItem } from '../../api'

export interface PublicationEvidenceDrawerProps {
  evidence: PublishedEvidenceItem[]
  isOpen: boolean
  onClose: () => void
  onHighlightPassage?: (text: string) => void
}

const FILTER_FROM = 6

export function PublicationEvidenceDrawer({
  evidence,
  isOpen,
  onClose,
  onHighlightPassage,
}: PublicationEvidenceDrawerProps) {
  const [searchQuery, setSearchQuery] = useState('')
  const titleId = useId()

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && isOpen) {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, onClose])

  if (!isOpen) return null

  const filteredEvidence = evidence.filter((item) => {
    if (!searchQuery.trim()) return true
    const q = searchQuery.toLowerCase()
    return (
      item.selected_text.toLowerCase().includes(q) ||
      item.source_title.toLowerCase().includes(q) ||
      (item.claim && item.claim.toLowerCase().includes(q)) ||
      (item.note && item.note.toLowerCase().includes(q))
    )
  })

  return (
    <aside
      className="publication-evidence-drawer"
      id="publication-evidence-drawer"
      role="complementary"
      aria-labelledby={titleId}
    >
      <header className="drawer-header">
        <h2 id={titleId}>Evidence</h2>
        <button type="button" className="icon-button row-menu" onClick={onClose} aria-label="Close evidence">
          <X size="var(--icon-control)" aria-hidden="true" />
        </button>
      </header>
      {evidence.length >= FILTER_FROM && (
        <input
          type="search"
          className="drawer-search-input"
          placeholder="Search evidence"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          aria-label="Search evidence"
        />
      )}
      {filteredEvidence.length === 0 ? (
        <p className="drawer-empty">No matching evidence</p>
      ) : (
        <ul className="drawer-body" aria-label="Evidence">
          {filteredEvidence.map((item) => (
            <li key={item.id} className="drawer-evidence">
              {item.claim && <h3>{item.claim}</h3>}
              <blockquote>{item.selected_text}</blockquote>
              {item.note && <p>{item.note}</p>}
              <div className="drawer-evidence-source">
                {item.source_is_public && item.source_slug ? (
                  <a href={`/p/${item.source_slug}`} target="_blank" rel="noopener noreferrer">
                    {item.source_title}
                    <ExternalLink size="var(--icon-detail)" aria-label="(opens in a new tab)" />
                  </a>
                ) : (
                  <span>{item.source_title}</span>
                )}
                {item.page_number && <span>Page {item.page_number}</span>}
              </div>
              {onHighlightPassage && (
                <button
                  type="button"
                  className="secondary-action"
                  onClick={() => onHighlightPassage(item.selected_text)}
                >
                  Find in text
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </aside>
  )
}
