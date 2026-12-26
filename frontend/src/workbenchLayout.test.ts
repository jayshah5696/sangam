import { describe, expect, it } from 'vitest'
import {
  activateTab,
  closeGroup,
  closeOtherTabs,
  closeTab,
  collectGroups,
  createDefaultLayoutState,
  ensureDocumentOpen,
  parseWorkbenchLayoutState,
  reopenClosedTab,
  resetLayout,
  restoreLayout,
  setActiveGroup,
  setSplitRatio,
  splitGroup,
} from './workbenchLayout'

describe('workbench layout', () => {
  it('starts with one group and only adds splits when requested', () => {
    const initial = createDefaultLayoutState('group-1')
    expect(collectGroups(initial.root)).toHaveLength(1)

    const opened = ensureDocumentOpen(initial, 'doc-1', 'First')
    expect(ensureDocumentOpen(opened, 'doc-1', 'First')).toBe(opened)
    const split = splitGroup(opened, 'group-1', 'horizontal', 'split-1', 'group-2')
    expect(collectGroups(split.root).map((group) => group.id)).toEqual(['group-1', 'group-2'])
    expect(split.root).toMatchObject({ kind: 'split', id: 'split-1', direction: 'horizontal', ratio: 50 })
    expect(split.activeGroupId).toBe('group-2')
  })

  it('uses caller-provided IDs and leaves the source state untouched', () => {
    const initial = ensureDocumentOpen(createDefaultLayoutState('group-1'), 'doc-1', 'First')
    const split = splitGroup(initial, 'group-1', 'vertical', 'split-fixed', 'group-fixed')
    expect(initial.root.kind).toBe('group')
    expect(split.root.id).toBe('split-fixed')
    expect(collectGroups(split.root)[1]?.id).toBe('group-fixed')
  })

  it('closes groups, bounds ratios, resets, and reopens the last closed tab', () => {
    let state = ensureDocumentOpen(createDefaultLayoutState('group-1'), 'doc-1', 'First')
    state = splitGroup(state, 'group-1', 'horizontal', 'split-1', 'group-2')
    state = setSplitRatio(state, 'split-1', 99)
    expect(state.root).toMatchObject({ kind: 'split', ratio: 90 })

    state = closeGroup(state, 'group-2')
    expect(collectGroups(state.root)).toHaveLength(1)
    state = closeTab(state, 'group-1', 'doc-1')
    const reopened = reopenClosedTab(state)
    expect(reopened.documentId).toBe('doc-1')
    expect(collectGroups(reopened.state.root)[0]?.activeTabId).toBe('doc-1')

    const reset = resetLayout(reopened.state, 'group-reset')
    expect(reset.root).toMatchObject({ kind: 'group', id: 'group-reset' })
  })

  it('accepts legacy unversioned layouts and rejects corrupt or future payloads', () => {
    const current = ensureDocumentOpen(createDefaultLayoutState('group-1'), 'doc-1', 'First')
    const legacy = {
      root: current.root,
      activeGroupId: current.activeGroupId,
      recentlyClosed: current.recentlyClosed,
    }

    expect(parseWorkbenchLayoutState(legacy)).toMatchObject({
      schemaVersion: 1,
      activeGroupId: 'group-1',
    })
    expect(parseWorkbenchLayoutState({ ...current, schemaVersion: 2 })).toBeNull()
    expect(
      parseWorkbenchLayoutState({
        ...current,
        root: {
          kind: 'group',
          id: 'group-1',
          tabs: [{ documentId: 'doc-1', title: 42, pinned: false }],
          activeTabId: 'doc-1',
        },
      }),
    ).toBeNull()
  })

  it('ignores a tab or group that is not open, so the layout always stays loadable', () => {
    const state = ensureDocumentOpen(createDefaultLayoutState('group-1'), 'doc-1', 'First')
    expect(activateTab(state, 'group-1', 'gone')).toBe(state)
    expect(activateTab(state, 'gone', 'doc-1')).toBe(state)
    expect(closeOtherTabs(state, 'group-1', 'gone')).toBe(state)
    expect(closeOtherTabs(state, 'gone', 'doc-1')).toBe(state)
    expect(setActiveGroup(state, 'gone')).toBe(state)
  })

  it('opens a document in the active group when the requested group is gone', () => {
    const state = ensureDocumentOpen(createDefaultLayoutState('group-1'), 'doc-1', 'First', 'gone')
    expect(state.activeGroupId).toBe('group-1')
    expect(parseWorkbenchLayoutState(state)).toEqual(state)
    expect(collectGroups(state.root)[0]?.activeTabId).toBe('doc-1')
  })

  it('refuses to restore an invalid layout', () => {
    const state = ensureDocumentOpen(createDefaultLayoutState('group-1'), 'doc-1', 'First')
    const root = { kind: 'group' as const, id: 'group-2', tabs: [], activeTabId: 'missing' }
    expect(restoreLayout(state, { ...state, root, activeGroupId: 'group-2' })).toBe(state)
    const stored = createDefaultLayoutState('group-3')
    expect(restoreLayout(state, stored)).toEqual(stored)
    expect(restoreLayout(state, { ...stored, activeGroupId: 'gone' }).activeGroupId).toBe('group-3')
  })
})
