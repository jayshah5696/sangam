import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { api } from '../../api'
import { INBOX_FOLDER } from '../../capture'
import { CappedList } from '../ui/CappedList'
import { StateMessage } from '../ui/StateMessage'
import { queryKeys } from '../../queryKeys'

/** Material captured but not yet organized: everything still in the Inbox folder. */
export function InboxSection() {
  const queryClient = useQueryClient()
  const documents = useQuery({
    queryKey: queryKeys.documents.all,
    queryFn: api.listDocuments,
    refetchInterval: (query) =>
      query.state.data?.some(
        (document) =>
          document.path?.startsWith(`${INBOX_FOLDER}/`) &&
          (document.pdf_extraction_status === 'pending' || document.pdf_extraction_status === 'processing'),
      )
        ? 3_000
        : false,
  })
  const retry = useMutation({
    mutationFn: (documentId: string) => api.retryPdfExtraction(documentId),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.documents.root }),
  })
  const items = (documents.data ?? [])
    .filter((document) => document.path?.startsWith(`${INBOX_FOLDER}/`))
    .sort((left, right) => right.created_at.localeCompare(left.created_at))
  if (items.length === 0 && !documents.isError) return null
  return (
    <section className="page-section" aria-labelledby="home-inbox-title">
      <h2 id="home-inbox-title">Inbox</h2>
      {documents.isError && (
        <StateMessage
          compact
          kind="error"
          title="Inbox could not be loaded"
          action={<button onClick={() => void documents.refetch()}>Retry</button>}
        />
      )}
      {retry.isError && (
        <StateMessage
          compact
          kind="error"
          title="Text could not be read again"
          description={retry.error.message}
        />
      )}
      {items.length > 0 && (
        <CappedList>
          {items.map((document) => (
            <li key={document.document_id} className="list-row">
              <Link
                className="list-row-open"
                to="/documents/$documentId"
                params={{ documentId: document.document_id }}
              >
                <span className="list-row-title">
                  {document.title}
                  {document.pdf_extraction_status === 'failed' && document.pdf_extraction_error && (
                    <small>{document.pdf_extraction_error}</small>
                  )}
                </span>
                {(document.pdf_extraction_status === 'pending' ||
                  document.pdf_extraction_status === 'processing') && (
                  <span className="list-row-aside">Reading text</span>
                )}
                {document.pdf_extraction_status === 'failed' && (
                  <span className="scope-badge">Text not readable</span>
                )}
                <ChevronRight size="var(--icon-inline)" aria-hidden="true" />
              </Link>
              {document.pdf_extraction_status === 'failed' && (
                <button
                  type="button"
                  className="secondary-action"
                  aria-label={`Try reading ${document.title} again`}
                  disabled={retry.isPending}
                  onClick={() => retry.mutate(document.document_id)}
                >
                  Try again
                </button>
              )}
            </li>
          ))}
        </CappedList>
      )}
    </section>
  )
}
