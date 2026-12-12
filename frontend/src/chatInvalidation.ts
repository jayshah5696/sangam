import { queryKeys } from './queryKeys'

export function chatProposalQueryKeys(
  documentId: string | null | undefined,
  threadId: string | null | undefined,
): (readonly unknown[])[] {
  return [queryKeys.chat.workspaceReviewProposals, queryKeys.chat.proposals(documentId, threadId)]
}

export function appliedChatEffectQueryKeys(): (readonly unknown[])[] {
  return [
    queryKeys.publications.root,
    queryKeys.publications.forDocumentRoot,
    queryKeys.publications.contentRoot,
    queryKeys.documents.root,
    queryKeys.folders.root,
    queryKeys.projects.root,
    queryKeys.projects.detailRoot,
    queryKeys.annotations.root,
  ]
}
