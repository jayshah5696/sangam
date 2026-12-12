import { queryKeys } from './queryKeys'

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
