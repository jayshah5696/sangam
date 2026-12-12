import type { QueryClient } from '@tanstack/react-query'
import type { Document } from './api'
import { queryKeys } from './queryKeys'

/**
 * Make every cached view of a document follow a new server head: the document
 * itself, the lists and folder counts that summarize it, and its history.
 * Call it for any write that returns a Document; the session store calls it for
 * every head it saves or adopts.
 */
export function adoptDocumentInCache(queryClient: QueryClient, document: Document) {
  queryClient.setQueryData(queryKeys.document.detail(document.document_id), document)
  void queryClient.invalidateQueries({ queryKey: queryKeys.documents.root })
  void queryClient.invalidateQueries({ queryKey: queryKeys.document.history(document.document_id) })
  void queryClient.invalidateQueries({ queryKey: queryKeys.folders.root })
}
