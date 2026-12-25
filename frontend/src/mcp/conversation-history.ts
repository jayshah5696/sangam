import type { ConversationPage } from './contracts'

/**
 * Merges the newest page of a conversation into loaded history. Older messages and continued
 * passages survive. A page that does not overlap the loaded history replaces it, because the
 * messages between them are unknown.
 */
export function mergeLatestMessages(
  loaded: ConversationPage | null,
  latest: ConversationPage,
): ConversationPage {
  if (!loaded || loaded.conversation_id !== latest.conversation_id) return latest
  const first = latest.items[0]
  const overlap = first ? loaded.items.findIndex((item) => item.item_id === first.item_id) : -1
  if (overlap === -1) return latest
  const known = new Map(loaded.items.map((item) => [item.item_id, item]))
  return {
    ...latest,
    items: [
      ...loaded.items.slice(0, overlap),
      ...latest.items.map((item) => {
        const previous = known.get(item.item_id)
        return previous && previous.text.length > item.text.length && previous.text.startsWith(item.text)
          ? previous
          : item
      }),
    ],
    next_cursor: overlap > 0 ? loaded.next_cursor : latest.next_cursor,
  }
}
