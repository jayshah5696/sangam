import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { api, type DocumentSummary } from '../api'
import { PageHeader } from '../components/ui/PageHeader'
import { StateMessage } from '../components/ui/StateMessage'
import { queryKeys } from '../queryKeys'
import { formatDateTime } from '../formatDateTime'

export const Route = createFileRoute('/trash')({ component: TrashPage })

function TrashPage() {
  const trash = useQuery({ queryKey: queryKeys.trash.root, queryFn: api.listDeletedDocuments })
  return (
    <section className="page">
      <PageHeader title="Trash" />
      {trash.isLoading && <StateMessage kind="loading" title="Loading deleted documents" />}
      {trash.isError && (
        <StateMessage
          kind="error"
          title="Trash could not be loaded"
          action={<button onClick={() => void trash.refetch()}>Retry</button>}
        />
      )}
      {trash.data?.length === 0 && <StateMessage kind="empty" title="Trash is empty" />}
      {trash.data && trash.data.length > 0 && (
        <ul className="page-list">
          {trash.data.map((document) => (
            <DeletedDocument key={document.document_id} document={document} />
          ))}
        </ul>
      )}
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
    <li className="page-row">
      <div>
        <h2>{document.title}</h2>
        <div className="page-row-meta">
          {document.path && <code>{document.path}</code>}
          <span>Deleted {formatDateTime(document.updated_at)}</span>
        </div>
        {restore.isError && (
          <span className="error-text" role="alert">
            This document could not be restored. Try again.
          </span>
        )}
      </div>
      <button
        aria-label={`Restore document ${document.title}`}
        disabled={restore.isPending}
        onClick={() => restore.mutate()}
      >
        Restore
      </button>
    </li>
  )
}
