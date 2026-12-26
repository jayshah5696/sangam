// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { findGroup, useWorkbench, useWorkbenchActions, WorkbenchProvider } from './workbench'

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const openWorkbench = () =>
  renderHook(() => ({ workbench: useWorkbench(), actions: useWorkbenchActions() }), {
    wrapper: WorkbenchProvider,
  })

it('keeps the same actions while the layout changes', () => {
  const { result } = openWorkbench()
  const { actions } = result.current
  act(() => actions.ensureDocumentOpen('doc-1', 'First'))
  expect(findGroup(result.current.workbench.root, result.current.workbench.activeGroupId)?.tabs).toHaveLength(
    1,
  )
  expect(result.current.actions).toBe(actions)
})

it('reopens the tabs that were closed since the last render', () => {
  const { result } = openWorkbench()
  const { actions } = result.current
  const groupId = result.current.workbench.activeGroupId
  const reopened: Array<string | null> = []
  act(() => {
    actions.ensureDocumentOpen('doc-1', 'First')
    actions.ensureDocumentOpen('doc-2', 'Second')
    actions.closeTab(groupId, 'doc-1')
    actions.closeTab(groupId, 'doc-2')
    reopened.push(actions.reopenClosedTab(), actions.reopenClosedTab(), actions.reopenClosedTab())
  })
  expect(reopened).toEqual(['doc-2', 'doc-1', null])
  expect(findGroup(result.current.workbench.root, groupId)?.tabs.map((tab) => tab.documentId)).toEqual([
    'doc-2',
    'doc-1',
  ])
})
