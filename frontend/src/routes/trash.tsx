import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { api, type DocumentSummary } from '../api'
import { StateMessage } from '../components/ui/StateMessage'
import { queryKeys } from '../queryKeys'
import { formatDateTime } from '../formatDateTime'

export const Route = createFileRoute('/trash')({ component: TrashPage })

function TrashPage() {
  const trash = useQuery({ queryKey: queryKeys.trash.root, queryFn: api.listDeletedDocuments })
  return (
    <section className="utility-page">
      <header className="utility-header">
        <div>
          <h1>Trash</h1>
          <p>Deleted documents keep their stable identity and immutable history until restored.</p>
        </div>
      </header>
      {trash.isLoading && <StateMessage kind="loading" title="Loading deleted documents" />}
      {trash.isError && (
        <StateMessage
          kind="error"
          title="Trash could not be loaded"
          action={<button onClick={() => void trash.refetch()}>Retry</button>}
        />
      )}
      {trash.data?.length === 0 && (
        <StateMessage
          kind="empty"
          title="Trash is empty"
          description="Deleted documents will appear here until you restore them."
        />
      )}
      <div className="trash-list">
        {trash.data?.map((document) => (
          <DeletedDocument key={document.document_id} document={document} />
        ))}
      </div>
    </section>
  )
}

function DeletedDocument({ document }: { document: DocumentSummary }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const restore = useMutation({
    mutationFn: () => api.restore(document, document.current_revision_id),
    onSuccess: async (restored) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.trash.root }),
        queryClient.invalidateQueries({ queryKey: queryKeys.documents.root }),
      ])
      await navigate({ to: '/documents/$documentId', params: { documentId: restored.document_id } })
    },
  })
  return (
    <article className="trash-card">
      <div>
        <h2>{document.title}</h2>
        <code>{document.path ?? 'Unmaterialized draft'}</code>
        <p>
          Deleted {formatDateTime(document.updated_at)} by {document.updated_by_name}
        </p>
      </div>
      <button disabled={restore.isPending} onClick={() => restore.mutate()}>
        {restore.isPending ? 'Restoring…' : 'Restore document'}
      </button>
    </article>
  )
}
