import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, writeFailureMessage, type Document, type Tag } from '../../api'
import { StateMessage } from '../ui/StateMessage'
import { queryKeys } from '../../queryKeys'
import { formatDateTime } from '../../formatDateTime'

export function MetadataEditor({
  document,
  tags,
  htmlJavascriptEnabled,
  onUpdated,
}: {
  document: Document
  tags: Tag[]
  htmlJavascriptEnabled?: boolean
  onUpdated: (document: Document) => void
}) {
  const [category, setCategory] = useState(document.category ?? '')
  const [selectedTags, setSelectedTags] = useState(document.tags.map((tag) => tag.tag_id))
  const [newTagName, setNewTagName] = useState('')
  const [newTagColor, setNewTagColor] = useState('#327a62')
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: () => api.updateDocumentMetadata(document, category || null, selectedTags),
    onSuccess: onUpdated,
  })
  const createTag = useMutation({
    mutationFn: () => api.createTag(newTagName.trim(), newTagColor),
    onSuccess: async (tag) => {
      setNewTagName('')
      setSelectedTags((current) => [...current, tag.tag_id])
      await queryClient.invalidateQueries({ queryKey: queryKeys.tags.root })
    },
  })
  return (
    <section className="metadata-editor">
      <div className="document-properties-summary">
        <div className="properties-meta-grid">
          <div>
            <small>Format</small>
            <span>
              {document.content_type === 'application/pdf'
                ? 'PDF Document'
                : document.content_type === 'text/html'
                  ? htmlJavascriptEnabled
                    ? 'Interactive HTML'
                    : 'Safe HTML'
                  : document.content_type === 'text/csv'
                    ? 'Table (CSV)'
                    : 'Markdown'}
            </span>
          </div>
          <div>
            <small>Last edited by</small>
            <span>{document.updated_by_name}</span>
          </div>
          <div>
            <small>Last updated</small>
            <span>{formatDateTime(document.updated_at)}</span>
          </div>
          <div>
            <small>Head revision</small>
            <code>{document.current_revision_id.slice(0, 8)}</code>
          </div>
        </div>
      </div>
      <label>
        <span>Category</span>
        <input
          value={category}
          placeholder="e.g. Research"
          onChange={(event) => setCategory(event.target.value)}
        />
      </label>
      <fieldset>
        <legend>Tags</legend>
        {tags.length === 0 && <p className="small-muted">Create the first tag here.</p>}
        <div className="tag-checklist">
          {tags.map((tag) => (
            <label key={tag.tag_id}>
              <input
                type="checkbox"
                checked={selectedTags.includes(tag.tag_id)}
                onChange={() =>
                  setSelectedTags((current) =>
                    current.includes(tag.tag_id)
                      ? current.filter((id) => id !== tag.tag_id)
                      : [...current, tag.tag_id],
                  )
                }
              />
              <i style={{ background: tag.color }} />
              {tag.name}
            </label>
          ))}
        </div>
        <form
          className="metadata-inline-tag-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (newTagName.trim()) createTag.mutate()
          }}
        >
          <input
            aria-label="New tag name"
            value={newTagName}
            placeholder="Create a tag"
            onChange={(event) => setNewTagName(event.target.value)}
          />
          <input
            aria-label="New tag color"
            type="color"
            value={newTagColor}
            onChange={(event) => setNewTagColor(event.target.value)}
          />
          <button className="secondary-action" disabled={createTag.isPending || !newTagName.trim()}>
            {createTag.isPending ? 'Adding…' : 'Add'}
          </button>
        </form>
      </fieldset>
      <button className="panel-button" onClick={() => mutation.mutate()} disabled={mutation.isPending}>
        {mutation.isPending ? 'Saving…' : 'Save tags'}
      </button>
      {(mutation.isError || createTag.isError) && (
        <StateMessage
          compact
          kind="error"
          title={writeFailureMessage(
            mutation.error ?? createTag.error,
            createTag.isError ? 'The tag could not be added.' : 'The tags could not be saved.',
          )}
        />
      )}
    </section>
  )
}
