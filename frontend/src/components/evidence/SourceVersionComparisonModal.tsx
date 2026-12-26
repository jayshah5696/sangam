import { useState, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { api } from '../../api'
import type { EvidenceItem } from '../../evidenceCitation'
import type { TextLocator } from '../../citationNavigation'
import { remapEvidencePassage } from '../../evidenceCitation'
import { analyzePassageRecheck } from '../../evidenceDependencies'
import { MarkdownPreview } from '../MarkdownPreview'
import { ModalDialog } from '../ui/ModalDialog'
import { StateMessage } from '../ui/StateMessage'
import { SelectableHtmlText } from '../SelectableHtmlText'
import { queryKeys } from '../../queryKeys'

export interface SourceComparisonTarget {
  id: string
  sourceDocumentId: string
  sourceTitle: string
  sourceContentType?: 'text/markdown' | 'text/html' | 'text/csv' | 'application/pdf'
  pinnedRevisionId?: string
  pageNumber?: number
  selectedText?: string | null
  claim?: string | null | null
  note?: string | null
  textLocator?: TextLocator
  sourceCurrentRevisionId?: string
  sourceSupersededByTitle?: string
  evidenceItem?: EvidenceItem
}

interface SourceVersionComparisonModalProps {
  item: SourceComparisonTarget
  onClose: () => void
  onUpdateRevision?: (newRevisionId: string, content: string) => Promise<void>
  onReviseConclusion?: () => void
  requirePassageRemap?: boolean
}

export function SourceVersionComparisonModal({
  item,
  onClose,
  onUpdateRevision,
  onReviseConclusion,
  requirePassageRemap = false,
}: SourceVersionComparisonModalProps) {
  const [error, setError] = useState<string | null>(null)
  const [isUpdating, setIsUpdating] = useState(false)

  const historyQuery = useQuery({
    queryKey: queryKeys.document.revision(item.sourceDocumentId, item.pinnedRevisionId),
    queryFn: () => api.revision(item.sourceDocumentId, item.pinnedRevisionId ?? ''),
    enabled: Boolean(item.pinnedRevisionId),
  })

  const docQuery = useQuery({
    queryKey: queryKeys.document.detail(item.sourceDocumentId),
    queryFn: () => api.getDocument(item.sourceDocumentId),
  })

  const pinnedRev = historyQuery.data
  const currentDoc = docQuery.data
  const currentRevId = currentDoc?.current_revision_id || item.sourceCurrentRevisionId
  // SAFETY: content_type from API document is restricted to the four types below.
  const contentType =
    item.sourceContentType ||
    (currentDoc?.content_type as 'text/markdown' | 'text/html' | 'text/csv' | 'application/pdf') ||
    'text/markdown'

  const remapped = useMemo(() => {
    if (!currentDoc || !item.selectedText) return undefined
    return remapEvidencePassage(currentDoc.content, {
      sourceContentType: contentType,
      selectedText: item.selectedText,
      textLocator: item.textLocator,
    })
  }, [currentDoc, item.selectedText, item.textLocator, contentType])

  const analysis = useMemo(() => {
    if (!item.selectedText || !currentDoc?.content) return null
    return analyzePassageRecheck(item.selectedText, currentDoc.content, contentType, item.textLocator)
  }, [currentDoc, item.selectedText, item.textLocator, contentType])

  const handleUpdate = async () => {
    if (!currentRevId || !currentDoc || !onUpdateRevision) return
    setIsUpdating(true)
    setError(null)
    try {
      await onUpdateRevision(currentRevId, currentDoc.content)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setIsUpdating(false)
    }
  }

  return (
    <ModalDialog className="evidence-modal-dialog wide" ariaLabel="Compare source versions" onClose={onClose}>
      <div className="evidence-modal-content wide">
        <header className="evidence-modal-header">
          <h2>Compare source versions: {item.sourceTitle}</h2>
          <button type="button" className="icon-button-sm" onClick={onClose} aria-label="Close comparison">
            <X size="var(--icon-control)" />
          </button>
        </header>

        {item.claim && (
          <div className="evidence-modal-passage">
            <span className="evidence-meta-label">Claim</span>
            <p>{item.claim}</p>
          </div>
        )}

        {item.selectedText && (
          <div className="evidence-modal-passage">
            <span className="evidence-meta-label">Cited passage</span>
            <blockquote className="evidence-card-quote">
              <p>{item.selectedText}</p>
            </blockquote>
            {analysis && <p role="status">{analysis.summary}</p>}
          </div>
        )}

        {item.sourceSupersededByTitle && (
          <p className="evidence-superseded">
            This source was replaced by <strong>{item.sourceSupersededByTitle}</strong>.
          </p>
        )}

        <div className="evidence-version-comparison-body">
          <div className="evidence-version-column">
            <h3>Cited version</h3>
            <div className="comparison-preview-container">
              {pinnedRev ? (
                contentType === 'text/html' ? (
                  <SelectableHtmlText content={pinnedRev.content} initiallyOpen />
                ) : (
                  <MarkdownPreview content={pinnedRev.content} />
                )
              ) : (
                <StateMessage
                  compact
                  kind={historyQuery.isError || historyQuery.isSuccess ? 'error' : 'loading'}
                  title={
                    historyQuery.isError || historyQuery.isSuccess
                      ? 'The cited version could not be loaded'
                      : 'Loading the cited version'
                  }
                />
              )}
            </div>
          </div>
          <div className="evidence-version-column">
            <h3>Current version</h3>
            <div className="comparison-preview-container">
              {currentDoc ? (
                contentType === 'text/html' ? (
                  <SelectableHtmlText content={currentDoc.content} initiallyOpen />
                ) : (
                  <MarkdownPreview content={currentDoc.content} />
                )
              ) : (
                <StateMessage
                  compact
                  kind={docQuery.isError ? 'error' : 'loading'}
                  title={
                    docQuery.isError
                      ? 'The current version could not be loaded'
                      : 'Loading the current version'
                  }
                />
              )}
            </div>
          </div>
        </div>

        <footer className="evidence-modal-footer">
          {error && (
            <StateMessage
              compact
              kind="error"
              title="The citation could not be updated"
              description={error}
            />
          )}
          {onReviseConclusion && (
            <button
              type="button"
              className="secondary-action"
              onClick={() => {
                onClose()
                onReviseConclusion()
              }}
            >
              Edit the claim
            </button>
          )}
          <button type="button" className="secondary-action" onClick={onClose}>
            Keep the cited version
          </button>
          {currentRevId && onUpdateRevision && (
            <button
              type="button"
              className="primary-button"
              disabled={
                !currentDoc ||
                (requirePassageRemap && (!remapped || !pinnedRev)) ||
                contentType === 'application/pdf' ||
                isUpdating
              }
              onClick={() => void handleUpdate()}
            >
              {isUpdating ? 'Updating…' : 'Cite the current version'}
            </button>
          )}
        </footer>
      </div>
    </ModalDialog>
  )
}
