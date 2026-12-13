import { describe, expect, it } from 'vitest'
import { appliedChatEffectQueryKeys, chatProposalQueryKeys } from './chatInvalidation'

describe('appliedChatEffectQueryKeys', () => {
  it('refreshes the publications list and public content after a chat publish or unpublish', () => {
    const keys = appliedChatEffectQueryKeys()
    expect(keys).toContainEqual(['publications'])
    expect(keys).toContainEqual(['publication-content'])
    expect(keys).toContainEqual(['publication'])
    expect(keys).toContainEqual(['documents'])
  })
})

describe('chatProposalQueryKeys', () => {
  it('refreshes the workspace review list and the thread-scoped chat list after a chat proposal changes', () => {
    expect(chatProposalQueryKeys('doc-1', 'thread-1')).toEqual([
      ['chat-proposals', 'workspace-review'],
      ['chat-proposals', 'doc-1', 'thread-1'],
    ])
  })
})
