import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Link } from '@tanstack/react-router'
import { api, type KarakeepImport, type KarakeepImportDetail } from '../api'
import { PageHeader } from '../components/ui/PageHeader'
import { StateMessage } from '../components/ui/StateMessage'
import { queryKeys } from '../queryKeys'

export const Route = createFileRoute('/karakeep')({ component: KarakeepPage })

function KarakeepPage() {
  const health = useQuery({ queryKey: queryKeys.karakeep.health, queryFn: api.karakeepHealth })
  return (
    <section className="page settings-page">
      <PageHeader title="Karakeep imports" />
      {health.isLoading && <StateMessage kind="loading" title="Connecting to Karakeep" />}
      {(health.isError || (health.data?.configured && !health.data.connected)) && (
        <StateMessage
          kind="error"
          title="Sangam cannot connect to Karakeep"
          description={health.data?.message}
          action={<button onClick={() => void health.refetch()}>Retry</button>}
        />
      )}
      {health.data?.configured === false && (
        <p>
          Karakeep is not connected. Set <code>SANGAM_KARAKEEP_BASE_URL</code> and{' '}
          <code>SANGAM_KARAKEEP_API_KEY</code> on the server, then restart Sangam.
        </p>
      )}
      {health.data?.configured && <KarakeepImports connected={health.data.connected} />}
    </section>
  )
}

function KarakeepImports({ connected }: { connected: boolean }) {
  const queryClient = useQueryClient()
  const [searchInput, setSearchInput] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedImportId, setSelectedImportId] = useState<string | null>(null)
  const imports = useQuery({ queryKey: queryKeys.karakeep.imports, queryFn: api.listKarakeepImports })
  const effectiveImportId = selectedImportId ?? imports.data?.[0]?.import_id ?? null
  const bookmarks = useQuery({
    queryKey: queryKeys.karakeep.bookmarks(searchQuery),
    queryFn: () => api.searchKarakeep(searchQuery),
    enabled: Boolean(searchQuery) && connected,
  })
  const detail = useQuery({
    queryKey: queryKeys.karakeep.import(effectiveImportId),
    queryFn: () => api.getKarakeepImport(effectiveImportId ?? ''),
    enabled: Boolean(effectiveImportId),
  })

  const refreshQueries = async (importId: string) => {
    setSelectedImportId(importId)
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.karakeep.imports }),
      queryClient.invalidateQueries({ queryKey: queryKeys.karakeep.import(importId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.karakeep.bookmarksRoot }),
      queryClient.invalidateQueries({ queryKey: queryKeys.documents.root }),
    ])
  }
  const importBookmark = useMutation({
    mutationFn: api.importKarakeepBookmark,
    onSuccess: (result) => refreshQueries(result.import_id),
  })
  const refreshImport = useMutation({
    mutationFn: api.refreshKarakeepImport,
    onSuccess: (result) => refreshQueries(result.import_id),
  })
  const applyRefresh = useMutation({
    mutationFn: (content: string) => {
      if (!detail.data) throw new Error('Select an import first')
      return api.applyKarakeepRefresh(detail.data, content)
    },
    onSuccess: (result) => refreshQueries(result.import_id),
  })

  const submitSearch = (event: FormEvent) => {
    event.preventDefault()
    const normalized = searchInput.trim()
    if (normalized) setSearchQuery(normalized)
  }

  const actionError = importBookmark.error ?? refreshImport.error ?? applyRefresh.error
  return (
    <>
      {connected && (
        <form className="settings-inline-form" onSubmit={submitSearch}>
          <input
            type="search"
            aria-label="Search Karakeep"
            value={searchInput}
            placeholder="Search Karakeep"
            onChange={(event) => setSearchInput(event.target.value)}
          />
          <button disabled={!searchInput.trim() || bookmarks.isFetching}>Search</button>
        </form>
      )}
      {actionError && (
        <p className="error-text" role="alert">
          {actionError.message}
        </p>
      )}
      {bookmarks.isLoading && <StateMessage compact kind="loading" title="Searching Karakeep" />}
      {bookmarks.isError && (
        <StateMessage
          compact
          kind="error"
          title="The search failed"
          description={bookmarks.error.message}
          action={<button onClick={() => void bookmarks.refetch()}>Retry</button>}
        />
      )}
      {bookmarks.data?.bookmarks.length === 0 && (
        <StateMessage compact kind="empty" title="No bookmarks match your search" />
      )}
      {bookmarks.data && bookmarks.data.bookmarks.length > 0 && (
        <ul className="page-list">
          {bookmarks.data.bookmarks.map((bookmark) => (
            <li className="page-row" key={bookmark.bookmark_id}>
              <div>
                <h2>{bookmark.title}</h2>
                <div className="page-row-meta">
                  <span>{bookmark.author ?? bookmark.source_url}</span>
                  {bookmark.tags.map((tag) => (
                    <span key={tag}>{tag}</span>
                  ))}
                </div>
              </div>
              {bookmark.imported_document_id ? (
                <Link
                  className="secondary-action"
                  to="/documents/$documentId"
                  params={{ documentId: bookmark.imported_document_id }}
                >
                  Open document
                </Link>
              ) : (
                <button
                  disabled={importBookmark.isPending}
                  onClick={() => importBookmark.mutate(bookmark.bookmark_id)}
                >
                  Import
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {imports.isLoading && <StateMessage kind="loading" title="Loading imports" />}
      {imports.isError && (
        <StateMessage
          kind="error"
          title="Imports could not be loaded"
          action={<button onClick={() => void imports.refetch()}>Retry</button>}
        />
      )}
      {imports.data && imports.data.length > 0 && (
        <div className="karakeep-workspace">
          <nav className="karakeep-import-list" aria-label="Imported bookmarks">
            {imports.data.map((item) => (
              <button
                key={item.import_id}
                aria-pressed={effectiveImportId === item.import_id}
                onClick={() => setSelectedImportId(item.import_id)}
              >
                <span>{item.title ?? item.bookmark_id}</span>
                {importProblems[item.status] && <small>{importProblems[item.status]}</small>}
              </button>
            ))}
          </nav>
          {detail.isLoading && <StateMessage kind="loading" title="Loading import" />}
          {detail.isError && (
            <StateMessage
              kind="error"
              title="This import could not be loaded"
              action={<button onClick={() => void detail.refetch()}>Retry</button>}
            />
          )}
          {detail.data && (
            <ImportReview
              key={`${detail.data.import_id}:${detail.data.updated_at}`}
              detail={detail.data}
              onRefresh={connected ? () => refreshImport.mutate(detail.data.import_id) : undefined}
              onApply={(content) => applyRefresh.mutate(content)}
              refreshing={refreshImport.isPending}
              applying={applyRefresh.isPending}
            />
          )}
        </div>
      )}
    </>
  )
}

const importProblems = {
  importing: 'Importing',
  current: null,
  review_required: 'Update to review',
  failed: 'Import failed',
} satisfies Record<KarakeepImport['status'], string | null>

function ImportReview({
  detail,
  onRefresh,
  onApply,
  refreshing,
  applying,
}: {
  detail: KarakeepImportDetail
  onRefresh?: () => void
  onApply: (content: string) => void
  refreshing: boolean
  applying: boolean
}) {
  const [reviewDraft, setReviewDraft] = useState(detail.pending_markdown ?? '')
  return (
    <section className="karakeep-review" aria-labelledby="karakeep-import-title">
      <h2 id="karakeep-import-title">{detail.title ?? detail.bookmark_id}</h2>
      <div className="page-row-meta">
        {detail.author && <span>{detail.author}</span>}
        {detail.source_created_at && (
          <span>Saved {new Date(detail.source_created_at).toLocaleDateString()}</span>
        )}
        {detail.tags.map((tag) => (
          <span key={tag}>{tag}</span>
        ))}
      </div>
      <div className="settings-actions">
        {detail.document_id && (
          <Link
            className="secondary-action"
            to="/documents/$documentId"
            params={{ documentId: detail.document_id }}
          >
            Open document
          </Link>
        )}
        {detail.source_url && (
          <a className="secondary-action" href={detail.source_url} target="_blank" rel="noreferrer">
            Open original page
          </a>
        )}
        {onRefresh && (
          <button disabled={refreshing} onClick={onRefresh}>
            {refreshing ? 'Checking…' : 'Check for updates'}
          </button>
        )}
      </div>
      {detail.last_error && (
        <p className="error-text" role="alert">
          {detail.last_error}
        </p>
      )}
      {detail.pending_markdown && (
        <div className="karakeep-update">
          <label htmlFor="karakeep-update-text">The page changed. Edit the new text, then save it.</label>
          <textarea
            id="karakeep-update-text"
            value={reviewDraft}
            onChange={(event) => setReviewDraft(event.target.value)}
          />
          <button
            className="primary-button"
            disabled={applying || !reviewDraft}
            onClick={() => onApply(reviewDraft)}
          >
            Save as new version
          </button>
        </div>
      )}
      <div className="karakeep-comparison">
        <SourceColumn title="Saved in Karakeep" content={detail.accepted_markdown} />
        <SourceColumn title="Your document" content={detail.working_copy} />
      </div>
    </section>
  )
}

function SourceColumn({ title, content }: { title: string; content: string | null }) {
  return (
    <article>
      <h3>{title}</h3>
      <pre tabIndex={0}>{content ?? 'No text yet'}</pre>
    </article>
  )
}
