import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, writeFailureMessage, type Document, type Tag } from '../../api'
import { StateMessage } from '../ui/StateMessage'
import { queryKeys } from '../../queryKeys'

export function MetadataEditor({
  document,
  tags,
  onUpdated,
}: {
  document: Document
  tags: Tag[]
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
      <label>
        <span>Category</span>
        <input value={category} onChange={(event) => setCategory(event.target.value)} />
      </label>
      <fieldset>
        <legend>Tags</legend>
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
            placeholder="New tag"
            onChange={(event) => setNewTagName(event.target.value)}
          />
          <input
            aria-label="New tag color"
            type="color"
            value={newTagColor}
            onChange={(event) => setNewTagColor(event.target.value)}
          />
          <button className="secondary-action" disabled={createTag.isPending || !newTagName.trim()}>
            {createTag.isPending ? 'Adding…' : 'Add tag'}
          </button>
        </form>
      </fieldset>
      <button className="secondary-action" onClick={() => mutation.mutate()} disabled={mutation.isPending}>
        {mutation.isPending ? 'Saving…' : 'Save category and tags'}
      </button>
      {(mutation.isError || createTag.isError) && (
        <StateMessage
          compact
          kind="error"
          title={writeFailureMessage(
            mutation.error ?? createTag.error,
            createTag.isError ? 'The tag could not be added.' : 'The category and tags could not be saved.',
          )}
        />
      )}
    </section>
  )
}
