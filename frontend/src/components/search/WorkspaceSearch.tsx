import { useDeferredValue, useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { Bookmark, FileCode2, FileText, Search, Table2, X } from 'lucide-react'
import { api, type DocumentSummary, type SearchFilters, type SearchMatch } from '../../api'
import { announceCitationNavigation, citationHref, type CitationTarget } from '../../citationNavigation'
import { type SavedView } from '../../api'
import {
  activeSearch,
  describeFilters,
  hasActiveFilters,
  useActiveSearch,
  useSavedViewMutations,
  useSavedViews,
} from '../../savedViews'
import { matchLocationLabel, matchSourceLabel, matchTarget, snippetParts } from '../../searchResults'
import { workspaceBasename } from '../../workspaceTree'
import { StateMessage } from '../ui/StateMessage'
import { queryKeys } from '../../queryKeys'

const TYPE_OPTIONS = [
  { value: '', label: 'All types' },
  { value: 'text/markdown', label: 'Markdown' },
  { value: 'text/html', label: 'HTML' },
  { value: 'text/csv', label: 'Table' },
  { value: 'application/pdf', label: 'PDF' },
] as const

const SORT_OPTIONS = [
  { value: 'relevance', label: 'Relevance' },
  { value: 'updated', label: 'Updated' },
  { value: 'title', label: 'Title' },
  { value: 'path', label: 'Path' },
] as const

/** Small enough that each keystroke's results stay cheap; "Show more" loads the rest. */
const SEARCH_PAGE_SIZE = 25

/** Sidebar search: located passages per result, filters, and saved views. */
export function WorkspaceSearch() {
  const filters = useActiveSearch()
  const deferredFilters = useDeferredValue(filters)
  const views = useSavedViews()
  const tags = useQuery({ queryKey: queryKeys.tags.root, queryFn: api.listTags })
  const [naming, setNaming] = useState<string | null>(null)
  const { save, remove } = useSavedViewMutations()
  const results = useInfiniteQuery({
    queryKey: queryKeys.documents.searchPanel(deferredFilters),
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      api.searchDocumentsPage(deferredFilters, pageParam, SEARCH_PAGE_SIZE, signal),
    getNextPageParam: (lastPage, pages) => (lastPage.hasMore ? pages.length * SEARCH_PAGE_SIZE : undefined),
  })
  const documents = results.data?.pages.flatMap((page) => page.items) ?? []
  const update = (next: Partial<SearchFilters>) => activeSearch.set({ ...filters, ...next })
  const tagName = tags.data?.find((tag) => tag.tag_id === filters.tagId)?.name
  const activeView = views.find((view) => sameFilters(view.filters, filters))

  return (
    <div className="sidebar-content search-panel">
      <label className="sidebar-search-input">
        <Search size="var(--icon-control)" />
        <input
          autoFocus
          type="search"
          aria-label="Search documents"
          placeholder="Search documents"
          value={filters.query}
          onChange={(event) => update({ query: event.target.value })}
        />
      </label>
      <div className="search-filters">
        <label className="sidebar-sort">
          Type
          <select
            value={filters.contentType ?? ''}
            onChange={(event) => {
              const option = TYPE_OPTIONS.find((candidate) => candidate.value === event.target.value)
              update({ contentType: option?.value || undefined })
            }}
          >
            {TYPE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="sidebar-sort">
          Sort
          <select
            value={filters.sort}
            onChange={(event) => {
              const option = SORT_OPTIONS.find((candidate) => candidate.value === event.target.value)
              if (option) update({ sort: option.value })
            }}
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        {Boolean(tags.data?.length) && (
          <label className="sidebar-sort search-filter-wide">
            Tag
            <select
              value={filters.tagId ?? ''}
              onChange={(event) => update({ tagId: event.target.value || undefined })}
            >
              <option value="">Any tag</option>
              {tags.data?.map((tag) => (
                <option key={tag.tag_id} value={tag.tag_id}>
                  {tag.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <SavedViews views={views} activeId={activeView?.view_id} onRemove={(id) => remove.mutate(id)} />
      <div className="sidebar-section-title">
        <span>Results</span>
        {hasActiveFilters(filters) && !activeView && naming === null && (
          <button
            type="button"
            className="sidebar-text-action"
            onClick={() => setNaming(describeFilters(filters, tagName))}
          >
            Save view
          </button>
        )}
      </div>
      {naming !== null && (
        <form
          className="sidebar-inline-form"
          aria-label="Save this search as a view"
          onSubmit={(event) => {
            event.preventDefault()
            const name = naming.trim() || describeFilters(filters, tagName)
            save.mutate({ name, filters }, { onSuccess: () => setNaming(null) })
          }}
        >
          <input
            autoFocus
            aria-label="Saved view name"
            value={naming}
            maxLength={120}
            onChange={(event) => setNaming(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation()
                setNaming(null)
              }
            }}
          />
          <button type="submit" disabled={save.isPending}>
            Save
          </button>
          <button type="button" onClick={() => setNaming(null)}>
            Cancel
          </button>
        </form>
      )}
      {(save.isError || remove.isError) && (
        <StateMessage
          compact
          kind="error"
          title="Saved view not updated"
          description={(save.error ?? remove.error)?.message}
        />
      )}
      <div className="search-results">
        <span className="visually-hidden" role="status">
          {results.isPaused
            ? ''
            : filters !== deferredFilters || results.isFetching
              ? 'Searching documents'
              : !results.isError && results.data
                ? `Showing ${documents.length} ${documents.length === 1 ? 'result' : 'results'}`
                : ''}
        </span>
        {results.isPaused && <StateMessage compact kind="offline" title="Sangam could not be reached" />}
        {results.isError && !results.isPaused && (
          <StateMessage
            compact
            kind="error"
            title="Search failed"
            action={
              <button type="button" onClick={() => void results.refetch()}>
                Retry
              </button>
            }
          />
        )}
        {documents.map((document) => (
          <SearchResult key={document.document_id} document={document} />
        ))}
        {results.isFetchingNextPage && <p className="sidebar-message">Loading…</p>}
        {results.hasNextPage && (
          <button
            className="secondary-action search-load-more"
            type="button"
            disabled={results.isFetchingNextPage || results.isPaused}
            onClick={() => void results.fetchNextPage()}
          >
            Show more
          </button>
        )}
        {!results.isFetching && !results.isPaused && !results.isError && documents.length === 0 && (
          <p className="sidebar-message">No matching documents.</p>
        )}
      </div>
    </div>
  )
}

function SavedViews({
  views,
  activeId,
  onRemove,
}: {
  views: SavedView[]
  activeId?: string
  onRemove: (viewId: string) => void
}) {
  if (views.length === 0) return null
  return (
    <section className="saved-views" aria-label="Saved views">
      <div className="sidebar-section-title">
        <span>Saved views</span>
      </div>
      <ul>
        {views.map((view) => (
          <li key={view.view_id}>
            <button
              type="button"
              className={view.view_id === activeId ? 'active' : undefined}
              aria-pressed={view.view_id === activeId}
              onClick={() => activeSearch.set(view.filters)}
            >
              <Bookmark size="var(--icon-inline)" />
              <span>{view.name}</span>
            </button>
            <button
              type="button"
              className="quiet-icon"
              aria-label={`Remove saved view ${view.name}`}
              title="Remove saved view"
              onClick={() => onRemove(view.view_id)}
            >
              <X size="var(--icon-inline)" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

const resultIcons = {
  'text/markdown': FileText,
  'text/html': FileCode2,
  'text/csv': Table2,
  'application/pdf': FileText,
} satisfies Record<DocumentSummary['content_type'], typeof FileText>

function SearchResult({ document }: { document: DocumentSummary }) {
  const label = document.path ? workspaceBasename(document.path) : document.title
  const Icon = resultIcons[document.content_type]
  const passages = (document.search_matches ?? []).filter(
    (match) => match.source === 'content' || match.source === 'pdf_page' || match.source === 'annotation',
  )
  const reason = document.search_matches?.find((match) => !passages.includes(match))
  return (
    <article className="search-result" aria-label={label}>
      <Link
        to="/documents/$documentId"
        params={{ documentId: document.document_id }}
        className="file-link"
        activeProps={{ className: 'file-link active' }}
      >
        <Icon size="var(--icon-inline)" />
        <span>{label}</span>
        <small>{document.path ?? 'Draft'}</small>
        {!document.search_matches && document.search_snippet && (
          <span className="search-snippet">
            <Snippet value={document.search_snippet} />
          </span>
        )}
      </Link>
      {passages.length > 0 && (
        <ul className="search-passages">
          {passages.map((match, index) => (
            <li key={`${match.source}:${match.line ?? match.page_number ?? index}:${index}`}>
              <PassageLink document={document} match={match} />
            </li>
          ))}
        </ul>
      )}
      {passages.length === 0 && reason && <p className="search-reason">{matchSourceLabel(reason)}</p>}
    </article>
  )
}

function PassageLink({ document, match }: { document: DocumentSummary; match: SearchMatch }) {
  const navigate = useNavigate()
  const target: CitationTarget = { ...matchTarget(document.document_id, match), title: document.title }
  const location = matchLocationLabel(match)
  const href = citationHref(target)
  return (
    <a
      href={href}
      className="search-passage"
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
        event.preventDefault()
        void navigate({ href }).then(() => announceCitationNavigation(target))
      }}
    >
      <span className="search-passage-where">{location ?? matchSourceLabel(match)}</span>
      <span className="search-snippet">
        <Snippet value={match.snippet} />
      </span>
    </a>
  )
}

function Snippet({ value }: { value: string }) {
  return snippetParts(value).map((part, index) =>
    part.match ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>,
  )
}

function sameFilters(left: SearchFilters, right: SearchFilters) {
  return (
    left.query.trim() === right.query.trim() &&
    left.sort === right.sort &&
    (left.tagId ?? '') === (right.tagId ?? '') &&
    (left.contentType ?? '') === (right.contentType ?? '')
  )
}
