import { useMemo, useState } from 'react'
import { type ClaimClassification, type EvidenceItem } from '../../evidenceCitation'
import { ModalDialog } from '../ui/ModalDialog'
import { StateMessage } from '../ui/StateMessage'

const CLASSIFICATIONS: ClaimClassification[] = [
  'Supports',
  'Challenges',
  'Not checked',
  'Assumption',
  'No evidence',
]

export interface ClaimMatrixViewProps {
  evidence: EvidenceItem[]
  onOpenPassage: (item: EvidenceItem) => void
  onUpdateClassification: (id: string, classification: ClaimClassification) => void
  onUpdateClaim?: (id: string, claim: string) => void
}

interface SourceColumn {
  documentId: string
  title: string
}

export function ClaimMatrixView({ evidence, onOpenPassage, onUpdateClassification }: ClaimMatrixViewProps) {
  const [filterQuery, setFilterQuery] = useState('')
  const [customClaims, setCustomClaims] = useState<string[]>([])
  const [newClaimInput, setNewClaimInput] = useState('')
  const [copied, setCopied] = useState(false)
  const [copyFallback, setCopyFallback] = useState<string | null>(null)
  const [activeCellItem, setActiveCellItem] = useState<EvidenceItem | null>(null)

  const sources: SourceColumn[] = useMemo(() => {
    const map = new Map<string, string>()
    for (const item of evidence) {
      if (!map.has(item.sourceDocumentId)) {
        map.set(item.sourceDocumentId, item.sourceTitle || 'Source')
      }
    }
    return Array.from(map.entries()).map(([documentId, title]) => ({
      documentId,
      title,
    }))
  }, [evidence])

  const claims: string[] = useMemo(() => {
    const set = new Set<string>()
    for (const item of evidence) {
      const trimmed = item.claim?.trim()
      if (trimmed) set.add(trimmed)
    }
    for (const custom of customClaims) {
      if (custom.trim()) set.add(custom.trim())
    }
    return Array.from(set)
  }, [evidence, customClaims])

  const filteredClaims = useMemo(() => {
    if (!filterQuery.trim()) return claims
    const q = filterQuery.toLowerCase()
    return claims.filter((claim) => claim.toLowerCase().includes(q))
  }, [claims, filterQuery])

  const cellMap = useMemo(() => {
    const map = new Map<string, EvidenceItem>()
    for (const item of evidence) {
      const claim = item.claim?.trim()
      if (claim) {
        map.set(`${claim}:${item.sourceDocumentId}`, item)
      }
    }
    return map
  }, [evidence])

  const handleAddClaim = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = newClaimInput.trim()
    if (!trimmed) return
    if (!customClaims.includes(trimmed)) {
      setCustomClaims((prev) => [...prev, trimmed])
    }
    setNewClaimInput('')
  }

  const handleCopyMarkdown = async () => {
    if (sources.length === 0 || claims.length === 0) return
    const headers = ['Claim', ...sources.map((s) => s.title)]
    const separator = headers.map(() => '---')
    const rows = claims.map((claim) => {
      const cells = sources.map((source) => {
        const item = cellMap.get(`${claim}:${source.documentId}`)
        return item?.claimClassification ?? 'Not checked'
      })
      return [claim, ...cells]
    })

    const markdown = [
      `| ${headers.join(' | ')} |`,
      `| ${separator.join(' | ')} |`,
      ...rows.map((row) => `| ${row.join(' | ')} |`),
    ].join('\n')

    try {
      await navigator.clipboard.writeText(markdown)
      setCopyFallback(null)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopyFallback(markdown)
    }
  }

  const getBadgeClass = (status: ClaimClassification) => {
    switch (status) {
      case 'Supports':
        return 'status-supports'
      case 'Challenges':
        return 'status-challenges'
      case 'Assumption':
        return 'status-assumption'
      case 'No evidence':
        return 'status-no-evidence'
      case 'Not checked':
        return 'status-not-checked'
    }
  }

  return (
    <div className="claim-matrix-view" aria-label="Claim-versus-source matrix">
      <div className="claim-matrix-toolbar">
        <div className="claim-matrix-search">
          <input
            type="search"
            placeholder="Filter claims"
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            aria-label="Filter claims"
          />
        </div>

        <button
          type="button"
          className="quiet-action"
          onClick={() => void handleCopyMarkdown()}
          disabled={claims.length === 0 || sources.length === 0}
          aria-label="Copy table as Markdown"
        >
          {copied ? 'Copied' : 'Copy table'}
        </button>
      </div>

      {copyFallback !== null && (
        <div className="claim-matrix-copy-fallback">
          <StateMessage
            compact
            kind="error"
            title="The table could not be copied"
            description="Select the text below and copy it."
          />
          <textarea
            readOnly
            rows={6}
            aria-label="Table as Markdown"
            value={copyFallback}
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
      )}

      <form className="claim-matrix-add-form" onSubmit={handleAddClaim}>
        <input
          type="text"
          placeholder="New claim"
          value={newClaimInput}
          onChange={(e) => setNewClaimInput(e.target.value)}
          aria-label="New claim"
        />
        <button type="submit" className="secondary-action" disabled={!newClaimInput.trim()}>
          Add claim
        </button>
      </form>

      {sources.length === 0 ? (
        <p className="inspector-empty" role="status">
          Select text in a document, then choose Keep as evidence.
        </p>
      ) : filteredClaims.length === 0 ? (
        <p className="inspector-empty" role="status">
          {filterQuery.trim() ? 'No matching claims.' : 'Add a claim to start.'}
        </p>
      ) : (
        <div className="claim-matrix-table-wrap">
          <table className="claim-matrix-table" aria-label="Claims and supporting sources">
            <thead>
              <tr>
                <th scope="col" className="matrix-th-claim">
                  Claim
                </th>
                {sources.map((src) => (
                  <th key={src.documentId} scope="col" title={src.title}>
                    <span className="source-header-title">{src.title}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredClaims.map((claim) => (
                <tr key={claim}>
                  <td className="matrix-td-claim">{claim}</td>
                  {sources.map((src) => {
                    const item = cellMap.get(`${claim}:${src.documentId}`)
                    const classification: ClaimClassification = item?.claimClassification ?? 'Not checked'
                    return (
                      <td key={src.documentId}>
                        {item ? (
                          <button
                            type="button"
                            className={`claim-cell-badge ${getBadgeClass(classification)}`}
                            onClick={() => setActiveCellItem(item)}
                            title="Show passage"
                            aria-label={`Claim: ${claim}, Source: ${src.title}, Status: ${classification}`}
                          >
                            {classification}
                          </button>
                        ) : (
                          <span className="claim-cell-empty">Not checked</span>
                        )}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {activeCellItem && (
        <ModalDialog
          onClose={() => setActiveCellItem(null)}
          title="Claim and passage"
          className="claim-matrix-dialog"
        >
          <div className="claim-cell-modal-content">
            <div className="claim-modal-row">
              <span className="claim-modal-label">Claim</span>
              <p>{activeCellItem.claim}</p>
            </div>

            <div className="claim-modal-row">
              <span className="claim-modal-label">Source</span>
              <p>
                {activeCellItem.sourceTitle}
                {activeCellItem.pageNumber ? `, page ${activeCellItem.pageNumber}` : null}
              </p>
            </div>

            <div className="claim-modal-row">
              <label className="claim-modal-label" htmlFor="claim-status">
                Status
              </label>
              <select
                id="claim-status"
                value={activeCellItem.claimClassification ?? 'Supports'}
                onChange={(event) => {
                  const status = CLASSIFICATIONS.find((candidate) => candidate === event.target.value)
                  if (!status) return
                  onUpdateClassification(activeCellItem.id, status)
                  setActiveCellItem((prev) => (prev ? { ...prev, claimClassification: status } : null))
                }}
              >
                {CLASSIFICATIONS.map((status) => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </select>
            </div>

            <div className="claim-modal-row">
              <span className="claim-modal-label">Passage</span>
              <blockquote className="claim-modal-passage">{activeCellItem.selectedText}</blockquote>
            </div>

            {activeCellItem.note && (
              <div className="claim-modal-row">
                <span className="claim-modal-label">Note</span>
                <p>{activeCellItem.note}</p>
              </div>
            )}

            <div className="dialog-actions">
              <button type="button" className="secondary-action" onClick={() => setActiveCellItem(null)}>
                Close
              </button>
              <button
                type="button"
                className="primary-button"
                onClick={() => {
                  onOpenPassage(activeCellItem)
                  setActiveCellItem(null)
                }}
              >
                Open passage
              </button>
            </div>
          </div>
        </ModalDialog>
      )}
    </div>
  )
}
