import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  api,
  writeFailureMessage,
  type Document,
  type Publication,
  type PublishedEvidenceItem,
} from '../../api'
import { publicationStatus } from '../../publicationStatus'
import { OneTimeSecret } from '../OneTimeSecret'
import { StateMessage } from '../ui/StateMessage'
import { useWorkspaceEvidence } from '../../workspaceEvidenceState'
import { queryKeys } from '../../queryKeys'

function slugify(value: string) {
  return (
    value
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 64) || 'document'
  )
}

export function PublicationEditor({
  document,
  publication,
  draftSaved,
  onCompare,
}: {
  document: Document
  publication: Publication | null
  /** False while local edits have not reached the server; they cannot be published yet. */
  draftSaved: boolean
  onCompare: (fromRevisionId: string, toRevisionId: string) => void
}) {
  const queryClient = useQueryClient()
  const [slug, setSlug] = useState(publication?.slug ?? slugify(document.title))
  const [accessPolicy, setAccessPolicy] = useState<Publication['access_policy']>(
    publication?.access_policy ?? 'private',
  )
  const [setupOpen, setSetupOpen] = useState(Boolean(publication))
  const [oneTimeToken, setOneTimeToken] = useState<string | null>(null)
  const refresh = async () => {
    await queryClient.invalidateQueries({
      queryKey: queryKeys.publications.forDocument(document.document_id),
    })
  }
  const status = publicationStatus(publication, document.current_revision_id)
  const { evidence: allEvidence } = useWorkspaceEvidence()
  const availableEvidence = allEvidence.filter(
    (item) => !item.claimTarget || item.claimTarget.documentId === document.document_id,
  )
  const [includeEvidence, setIncludeEvidence] = useState(
    Boolean(publication?.evidence && publication.evidence.length > 0) || availableEvidence.length > 0,
  )
  const [selectedEvidenceIds, setSelectedEvidenceIds] = useState<Set<string>>(() => {
    if (publication?.evidence && publication.evidence.length > 0) {
      return new Set(publication.evidence.map((e) => e.id))
    }
    return new Set(availableEvidence.map((e) => e.id))
  })

  const getEvidencePayload = (): PublishedEvidenceItem[] | undefined => {
    if (!includeEvidence) return []
    const publishedMap = new Map(publication?.evidence?.map((e) => [e.id, e]) ?? [])
    const items: PublishedEvidenceItem[] = []
    for (const id of selectedEvidenceIds) {
      const draftItem = availableEvidence.find((e) => e.id === id)
      if (draftItem) {
        items.push({
          id: draftItem.id,
          claim: draftItem.claim ?? null,
          selected_text: draftItem.selectedText,
          note: draftItem.note ?? null,
          source_title: draftItem.sourceTitle,
          source_document_id: draftItem.sourceDocumentId,
          pinned_revision_id: draftItem.pinnedRevisionId ?? null,
          page_number: draftItem.pageNumber ?? null,
          source_is_public: false,
          source_slug: null,
        })
      } else if (publishedMap.has(id)) {
        items.push(publishedMap.get(id)!)
      }
    }
    return items
  }

  const save = useMutation({
    mutationFn: (publishDraft: boolean) => {
      const evidence = getEvidencePayload()
      return publication
        ? api.updatePublication(
            publication,
            slug,
            accessPolicy,
            publishDraft || !publication.active ? document.current_revision_id : undefined,
            evidence,
          )
        : api.createPublication(
            document.document_id,
            slug,
            accessPolicy,
            document.current_revision_id,
            evidence,
          )
    },
    onSuccess: async (result) => {
      setOneTimeToken(result.token)
      await refresh()
    },
  })
  const remove = useMutation({ mutationFn: () => api.unpublish(publication!), onSuccess: refresh })
  const rotate = useMutation({
    mutationFn: () => api.rotatePublicationToken(publication!.publication_id),
    onSuccess: async (result) => {
      setOneTimeToken(result.token)
      await refresh()
    },
  })
  const publicationHref = publication?.url ?? `/p/${slug}`
  if (!publication && !setupOpen) {
    return (
      <section className="metadata-editor publication-editor publication-editor-collapsed">
        <header className="publication-section-header">
          <div>
            <strong>Publish</strong>
            <p className="small-muted">Make a stable, shareable view when this document is ready.</p>
          </div>
          <span className="scope-badge">Not published</span>
        </header>
        <button type="button" className="panel-button" onClick={() => setSetupOpen(true)}>
          Prepare publication
        </button>
      </section>
    )
  }
  return (
    <section className="metadata-editor publication-editor">
      <header className="publication-section-header">
        <div>
          <strong>Rendering & access</strong>
        </div>
        <span className={`scope-badge ${publication?.active ? 'workspace' : ''}`}>
          {publication?.active ? 'Live' : 'Not live'}
        </span>
      </header>
      {status.kind !== 'private' && (
        <div className={`publication-revision ${status.kind}`} role="status">
          <p>
            {status.kind === 'current'
              ? 'Readers see the saved draft.'
              : 'Readers see an earlier revision. The saved draft has changes that are not published.'}
          </p>
          <small>
            Published {shortRevision(status.publication.revision_id)}
            {status.kind === 'behind' && <> · draft {shortRevision(status.draftRevisionId)}</>}
          </small>
          {status.kind === 'behind' && (
            <div className="publication-actions">
              <button
                type="button"
                className="secondary-action"
                onClick={() => onCompare(status.publishedRevisionId, status.draftRevisionId)}
              >
                Compare with published
              </button>
              <button
                type="button"
                className="panel-button"
                disabled={save.isPending || !draftSaved}
                title={draftSaved ? undefined : 'Wait for the draft to finish saving'}
                onClick={() => save.mutate(true)}
              >
                Publish saved draft
              </button>
            </div>
          )}
        </div>
      )}
      <label>
        <span>Stable slug</span>
        <input value={slug} onChange={(event) => setSlug(event.target.value)} />
      </label>
      <label>
        <span>Access</span>
        <select
          value={accessPolicy}
          onChange={(event) => {
            const val = event.target.value
            if (val === 'private' || val === 'unlisted' || val === 'public') {
              setAccessPolicy(val)
            }
          }}
        >
          <option value="private">Private</option>
          <option value="unlisted">Unlisted</option>
          <option value="public">Public</option>
        </select>
      </label>
      {availableEvidence.length > 0 && (
        <fieldset className="publication-evidence-settings">
          <legend className="evidence-settings-legend">
            <strong>Evidence drawer</strong>
          </legend>
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={includeEvidence}
              onChange={(event) => setIncludeEvidence(event.target.checked)}
            />
            <span>Include reader evidence drawer ({availableEvidence.length} citations)</span>
          </label>
          {includeEvidence && (
            <div className="publication-evidence-preview">
              <p className="small-muted">
                Citations and passages are published for reader transparency. Private workspace sources remain
                private.
              </p>
              <ul className="evidence-selection-list">
                {availableEvidence.map((item) => (
                  <li key={item.id} className="evidence-selection-item">
                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        checked={selectedEvidenceIds.has(item.id)}
                        onChange={(event) => {
                          const next = new Set(selectedEvidenceIds)
                          if (event.target.checked) next.add(item.id)
                          else next.delete(item.id)
                          setSelectedEvidenceIds(next)
                        }}
                      />
                      <span className="evidence-preview-title">{item.sourceTitle}</span>
                    </label>
                    <blockquote className="evidence-preview-quote">
                      <p>
                        {item.selectedText.slice(0, 100)}
                        {item.selectedText.length > 100 ? '…' : ''}
                      </p>
                    </blockquote>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </fieldset>
      )}
      <button
        type="button"
        className="panel-button publication-save"
        disabled={save.isPending || !slug || (!publication?.active && !draftSaved)}
        onClick={() => save.mutate(false)}
      >
        {save.isPending
          ? 'Saving…'
          : publication?.active
            ? 'Update settings'
            : publication
              ? 'Publish saved draft'
              : 'Publish document'}
      </button>
      {publication?.active && (
        <div className="publication-actions">
          <a className="secondary-action" href={publicationHref} target="_blank" rel="noreferrer">
            Open publication
          </a>
          {publication.access_policy === 'unlisted' && (
            <button
              type="button"
              className="secondary-action"
              disabled={rotate.isPending}
              onClick={() => rotate.mutate()}
            >
              Rotate access token
            </button>
          )}
          <button
            type="button"
            className="secondary-action danger"
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
          >
            Unpublish
          </button>
        </div>
      )}
      {oneTimeToken && (
        <OneTimeSecret
          compact
          title="Copy this unlisted link now"
          description="Sangam will not show this access token again."
          value={`${publicationHref}#token=${oneTimeToken}`}
          copyLabel="Copy link"
          dismissLabel="I saved it"
          onDismiss={() => setOneTimeToken(null)}
        />
      )}
      {(save.isError || remove.isError || rotate.isError) && (
        <StateMessage
          compact
          kind="error"
          title={writeFailureMessage(
            save.error ?? remove.error ?? rotate.error,
            save.isError
              ? 'The publication setting could not be saved.'
              : remove.isError
                ? 'The publication could not be withdrawn.'
                : 'The access token could not be rotated.',
          )}
        />
      )}
    </section>
  )
}

function shortRevision(value: string) {
  return value.length > 12 ? `${value.slice(0, 8)}…` : value
}
