import { useMemo, useState } from 'react'
import { ChevronRight, MoreHorizontal } from 'lucide-react'
import type { ProjectDocumentItem } from '../../api'
import { findSourceDependencies } from '../../evidenceDependencies'
import type { useWorkspaceEvidence } from '../../workspaceEvidenceState'
import { ActionMenu, ActionMenuItem } from '../ActionMenu'
import type { SourceComparisonTarget } from '../evidence/SourceVersionComparisonModal'
import { projectRoleLabels } from './projectRoles'

/** One project document. A changed source also lists the claims that rely on it. */
export function ProjectDocumentRow({
  doc,
  drafts,
  evidence,
  isBrief,
  isCurrentDraft,
  onOpen,
  onEdit,
  onToggleBrief,
  onSetCurrent,
  onReviewed,
  onRemove,
  onCompare,
}: {
  doc: ProjectDocumentItem
  drafts: Array<{ document_id: string; title: string; content?: string }>
  evidence: ReturnType<typeof useWorkspaceEvidence>['evidence']
  isBrief: boolean
  isCurrentDraft: boolean
  onOpen: () => void
  onEdit: () => void
  onToggleBrief: () => void
  onSetCurrent: (current: boolean) => void
  onReviewed: () => void
  onRemove: () => void
  onCompare: (target: SourceComparisonTarget) => void
}) {
  const [showClaims, setShowClaims] = useState(Boolean(doc.source_updated))
  const claims = useMemo(
    () =>
      findSourceDependencies({
        sourceDocumentId: doc.document_id,
        sourceTitle: doc.document_title,
        sourceCurrentRevisionId: doc.current_revision_id,
        sourceSupersededByTitle: doc.superseded_by_title,
        evidenceItems: evidence,
        drafts,
      }),
    [doc, evidence, drafts],
  )
  const role = isBrief ? 'Brief' : isCurrentDraft ? 'Current draft' : projectRoleLabels[doc.role]
  return (
    <li className="project-document">
      <div className="list-row">
        <button className="list-row-open" onClick={onOpen}>
          <span className="list-row-title">
            {doc.document_title}
            {doc.notes && <small>{doc.notes}</small>}
          </span>
          <span className="list-row-aside">
            <span>{role}</span>
            {doc.pinned_page && <span>Page {doc.pinned_page}</span>}
          </span>
          <ChevronRight size="var(--icon-inline)" aria-hidden="true" />
        </button>
        <ActionMenu
          label={`Actions for ${doc.document_title}`}
          className="icon-button row-menu"
          icon={<MoreHorizontal size="var(--icon-control)" />}
        >
          {(close) => {
            const item = (label: string, perform: () => void, className?: string) => (
              <ActionMenuItem
                className={className}
                onSelect={() => {
                  close()
                  perform()
                }}
              >
                {label}
              </ActionMenuItem>
            )
            return (
              <>
                {item('Edit role and notes', onEdit)}
                {doc.role === 'draft' &&
                  !isBrief &&
                  item(isCurrentDraft ? 'Clear current draft' : 'Make current draft', () =>
                    onSetCurrent(!isCurrentDraft),
                  )}
                {doc.content_type === 'text/markdown' &&
                  item(isBrief ? 'Stop using as brief' : 'Use as project brief', onToggleBrief)}
                {item('Remove from project', onRemove, 'danger')}
              </>
            )
          }}
        </ActionMenu>
      </div>
      {doc.source_updated && (
        <div className="project-source-updated">
          <span>
            {doc.superseded_by_title
              ? `Replaced by ${doc.superseded_by_title}. Check the claims that use it.`
              : 'Source updated. Check the claims that use it.'}
          </span>
          <button type="button" className="secondary-action" onClick={onReviewed}>
            Mark source reviewed
          </button>
        </div>
      )}
      {claims.length > 0 && (
        <div className="project-claims">
          <button
            type="button"
            className="project-claims-toggle"
            onClick={() => setShowClaims((shown) => !shown)}
            aria-expanded={showClaims}
          >
            <ChevronRight size="var(--icon-inline)" aria-hidden="true" />
            {claims.length} {claims.length === 1 ? 'claim uses' : 'claims use'} this source
          </button>
          {showClaims && (
            <ul>
              {claims.map((claim) => (
                <li key={claim.id} className="project-claim">
                  <div>
                    <strong>{claim.claim}</strong>
                    {claim.draftDocumentTitle && <span>{claim.draftDocumentTitle}</span>}
                    {claim.selectedText && <blockquote>{claim.selectedText}</blockquote>}
                  </div>
                  {claim.needsRechecking && (
                    <button
                      type="button"
                      className="secondary-action"
                      onClick={() =>
                        onCompare({
                          id: claim.id,
                          sourceDocumentId: claim.sourceDocumentId,
                          sourceTitle: claim.sourceTitle,
                          pinnedRevisionId: claim.pinnedRevisionId,
                          selectedText: claim.selectedText,
                          claim: claim.claim,
                          sourceCurrentRevisionId: claim.sourceCurrentRevisionId,
                          sourceSupersededByTitle: claim.sourceSupersededByTitle,
                          evidenceItem: claim.evidenceItem,
                        })
                      }
                    >
                      Compare versions
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  )
}
