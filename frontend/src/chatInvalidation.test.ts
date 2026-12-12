import { describe, expect, it } from 'vitest'
import { appliedChatEffectQueryKeys } from './chatInvalidation'

describe('appliedChatEffectQueryKeys', () => {
  it('refreshes the publications list and public content after a chat publish or unpublish', () => {
    const keys = appliedChatEffectQueryKeys()
    expect(keys).toContainEqual(['publications'])
    expect(keys).toContainEqual(['publication-content'])
    expect(keys).toContainEqual(['publication'])
    expect(keys).toContainEqual(['documents'])
  })
})
