import { expect, it } from 'vitest'
import type { ConversationPage } from './contracts'
import { mergeLatestMessages } from './conversation-history'

function page(ids: string[], nextCursor: string | null = null, conversationId = 'c1'): ConversationPage {
  return {
    conversation_id: conversationId,
    items: ids.map((id) => ({ item_id: id, role: 'user', text: id, offset: 0, next_offset: null })),
    next_cursor: nextCursor,
  }
}
const ids = (value: ConversationPage) => value.items.map((item) => item.item_id)

it('keeps older messages and their cursor when the newest page moves forward', () => {
  const merged = mergeLatestMessages(page(['a', 'b', 'c'], 'older'), page(['c', 'd'], 'newer'))
  expect(ids(merged)).toEqual(['a', 'b', 'c', 'd'])
  expect(merged.next_cursor).toBe('older')
})

it('keeps a continued passage but accepts text that grew on the server', () => {
  const loaded = page(['a', 'b'])
  loaded.items[0]!.text = 'a continued'
  const latest = page(['a', 'b'])
  latest.items[1]!.text = 'b streamed further'
  expect(mergeLatestMessages(loaded, latest).items.map((item) => item.text)).toEqual([
    'a continued',
    'b streamed further',
  ])
})

it('replaces history that does not overlap or belongs to another conversation', () => {
  expect(ids(mergeLatestMessages(page(['a']), page(['x', 'y'])))).toEqual(['x', 'y'])
  expect(ids(mergeLatestMessages(page(['a', 'b']), page(['b'], null, 'c2')))).toEqual(['b'])
})
