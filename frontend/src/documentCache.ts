import type { InfiniteData, Query, QueryClient } from '@tanstack/react-query'
import type { Document, DocumentPage, DocumentSummary } from './api'
import { queryKeys } from './queryKeys'

/**
 * Put a new head into a list ordered by most recent change, without a refetch.
 * Returns null when the list does not hold the document, because its place is then unknown.
 */
export function placeDocumentInList(
  items: DocumentSummary[],
  summary: DocumentSummary,
): DocumentSummary[] | null {
  const others = items.filter((item) => item.document_id !== summary.document_id)
  if (others.length === items.length) return null
  const index = others.findIndex((item) => item.updated_at <= summary.updated_at)
  others.splice(index < 0 ? others.length : index, 0, summary)
  return others
}

function placeDocumentInPages(
  data: InfiniteData<DocumentPage>,
  summary: DocumentSummary,
): InfiniteData<DocumentPage> | null {
  const placed = placeDocumentInList(
    data.pages.flatMap((page) => page.items),
    summary,
  )
  if (!placed) return null
  let start = 0
  const pages = data.pages.map((page) => {
    const items = placed.slice(start, start + page.items.length)
    start += page.items.length
    return { ...page, items }
  })
  return { ...data, pages }
}

/** Update one cached list, keeping its age so changes made elsewhere still refresh it on time. */
function updateList<T>(queryClient: QueryClient, queryKey: readonly unknown[], place: (data: T) => T | null) {
  const query: Query | undefined = queryClient.getQueryCache().find({ queryKey, exact: true })
  if (!query) return
  const data = queryClient.getQueryData<T>(queryKey)
  const placed = data === undefined || query.state.fetchStatus !== 'idle' ? null : place(data)
  if (placed === null) void queryClient.invalidateQueries({ queryKey, exact: true })
  else queryClient.setQueryData<T>(queryKey, placed, { updatedAt: query.state.dataUpdatedAt })
}

/**
 * Make every cached view of a document follow a new server head: the document
 * itself, the lists and folder counts that summarize it, and its history.
 * Call it for any write that returns a Document; the session store calls it for
 * every head it saves or adopts, so a plain save must not refetch whole lists.
 */
export function adoptDocumentInCache(queryClient: QueryClient, document: Document) {
  const detailKey = queryKeys.document.detail(document.document_id)
  const previous = queryClient.getQueryData<Document>(detailKey)
  queryClient.setQueryData(detailKey, document)
  void queryClient.invalidateQueries({ queryKey: queryKeys.document.history(document.document_id) })
  if (!previous || previous.path !== document.path || previous.deleted !== document.deleted) {
    void queryClient.invalidateQueries({ queryKey: queryKeys.documents.root })
    void queryClient.invalidateQueries({ queryKey: queryKeys.folders.root })
    return
  }
  const summary = { ...document, content: undefined }
  updateList<DocumentSummary[]>(queryClient, queryKeys.documents.all, (items) =>
    placeDocumentInList(items, summary),
  )
  updateList<InfiniteData<DocumentPage>>(queryClient, queryKeys.documents.tree, (data) =>
    placeDocumentInPages(data, summary),
  )
  updateList<DocumentPage>(queryClient, queryKeys.documents.welcome, (page) => {
    const items = placeDocumentInList(page.items, summary)
    return items && { ...page, items }
  })
  void queryClient.invalidateQueries({ queryKey: queryKeys.documents.searchPanelRoot })
  void queryClient.invalidateQueries({ queryKey: queryKeys.documents.comments(document.document_id) })
}
