import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import type { Document, DocumentPage, DocumentSummary } from './api'
import { adoptDocumentInCache } from './documentCache'
import { queryKeys } from './queryKeys'

function document(id: string, updatedAt: string, patch: Partial<Document> = {}): Document {
  // SAFETY: the cache reads only identity, path, deletion, and update time.
  return {
    document_id: id,
    title: id,
    path: `notes/${id}.md`,
    deleted: false,
    updated_at: updatedAt,
    content: 'body',
    ...patch,
  } as Document
}

function summary(id: string, updatedAt: string): DocumentSummary {
  return document(id, updatedAt)
}

const items = () => [summary('c', '2026-01-03'), summary('b', '2026-01-02'), summary('a', '2026-01-01')]
const ids = (list: DocumentSummary[] | undefined) => list?.map((item) => item.document_id)

function seeded() {
  const client = new QueryClient()
  client.setQueryData(queryKeys.documents.all, items(), { updatedAt: 1_000 })
  client.setQueryData(
    queryKeys.documents.tree,
    {
      pageParams: [0, 2],
      pages: [
        { items: items().slice(0, 2), hasMore: true },
        { items: items().slice(2), hasMore: false },
      ],
    },
    { updatedAt: 1_000 },
  )
  client.setQueryData(queryKeys.folders.root, [])
  client.setQueryData(queryKeys.document.detail('a'), document('a', '2026-01-01'))
  return client
}

const invalidated = (client: QueryClient, key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated

describe('adoptDocumentInCache', () => {
  it('moves a saved document to the front of loaded lists without refetching them', () => {
    const client = seeded()
    adoptDocumentInCache(client, document('a', '2026-01-04', { title: 'renamed' }))

    const all = client.getQueryData<DocumentSummary[]>(queryKeys.documents.all)
    expect(ids(all)).toEqual(['a', 'c', 'b'])
    expect(all?.[0]?.title).toBe('renamed')
    expect(all?.[0]).toHaveProperty('content', undefined)
    const tree = client.getQueryData<{ pages: DocumentPage[] }>(queryKeys.documents.tree)
    expect(tree?.pages.map((page) => ids(page.items))).toEqual([['a', 'c'], ['b']])
    for (const key of [queryKeys.documents.all, queryKeys.documents.tree, queryKeys.folders.root])
      expect(invalidated(client, key)).toBe(false)
  })

  it('keeps the age of a patched list so changes made elsewhere still arrive', () => {
    const client = seeded()
    adoptDocumentInCache(client, document('a', '2026-01-04'))
    expect(client.getQueryState(queryKeys.documents.all)?.dataUpdatedAt).toBe(1_000)
  })

  it('refetches lists and folder counts when the document moves or is deleted', () => {
    for (const patch of [{ path: 'other/a.md' }, { deleted: true }]) {
      const client = seeded()
      adoptDocumentInCache(client, document('a', '2026-01-04', patch))
      for (const key of [queryKeys.documents.all, queryKeys.documents.tree, queryKeys.folders.root])
        expect(invalidated(client, key)).toBe(true)
    }
  })

  it('refetches only the list that does not hold the document yet', () => {
    const client = seeded()
    client.setQueryData(queryKeys.documents.welcome, { items: items().slice(0, 2), hasMore: true })
    adoptDocumentInCache(client, document('a', '2026-01-04'))
    expect(invalidated(client, queryKeys.documents.welcome)).toBe(true)
    expect(invalidated(client, queryKeys.documents.all)).toBe(false)
  })

  it('refetches a list whose request started before the save', async () => {
    const client = seeded()
    let finish: (value: DocumentSummary[]) => void = () => undefined
    const stale = client.fetchQuery({
      queryKey: queryKeys.documents.all,
      queryFn: () => new Promise<DocumentSummary[]>((resolve) => (finish = resolve)),
    })
    adoptDocumentInCache(client, document('a', '2026-01-04'))
    expect(invalidated(client, queryKeys.documents.all)).toBe(true)
    finish([])
    await stale.catch(() => undefined)
  })
})
