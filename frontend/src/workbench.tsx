import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { DebouncedStorageWriter } from './browserState/debouncedStorage'
import { workbenchStorageKey } from './browserState/legacyDraftMigration'
import {
  activateTab as activateTabInLayout,
  closeGroup as closeGroupInLayout,
  closeOtherTabs as closeOtherTabsInLayout,
  closeTab as closeTabInLayout,
  createDefaultLayoutState,
  ensureDocumentOpen as ensureDocumentOpenInLayout,
  parseWorkbenchLayoutState,
  reopenClosedTab as reopenClosedTabInLayout,
  resetLayout as resetLayoutState,
  restoreLayout as restoreLayoutState,
  setActiveGroup as setActiveGroupInLayout,
  setSplitRatio as setSplitRatioInLayout,
  splitGroup as splitGroupInLayout,
  togglePinned as togglePinnedInLayout,
  updateDocumentTitle as updateDocumentTitleInLayout,
  type SplitDirection,
  type WorkbenchLayoutState,
} from './workbenchLayout'

export type { GroupNode, LayoutNode, SplitDirection, WorkbenchTab } from './workbenchLayout'

type WorkbenchActions = {
  ensureDocumentOpen: (documentId: string, title?: string, groupId?: string) => void
  activateTab: (groupId: string, documentId: string) => void
  closeTab: (groupId: string, documentId: string) => void
  closeOtherTabs: (groupId: string, documentId: string) => void
  reopenClosedTab: () => string | null
  togglePinned: (groupId: string, documentId: string) => void
  setActiveGroup: (groupId: string) => void
  updateDocumentTitle: (documentId: string, title: string) => void
  splitGroup: (groupId: string, direction: SplitDirection, documentId?: string) => string
  closeGroup: (groupId: string) => void
  setSplitRatio: (splitId: string, ratio: number) => void
  resetLayout: () => void
  restoreLayout: (nextState: WorkbenchLayoutState) => void
}

function defaultState(): WorkbenchLayoutState {
  return createDefaultLayoutState(crypto.randomUUID())
}

export interface WorkbenchLoadedState {
  state: WorkbenchLayoutState
  recovered: boolean
}

function loadState(): WorkbenchLoadedState {
  const raw = localStorage.getItem(workbenchStorageKey)
  if (!raw) return { state: defaultState(), recovered: false }
  try {
    const parsed = JSON.parse(raw)
    const state = parseWorkbenchLayoutState(parsed)
    return state ? { state, recovered: false } : { state: defaultState(), recovered: true }
  } catch {
    return { state: defaultState(), recovered: true }
  }
}

const WorkbenchStateContext = createContext<WorkbenchLayoutState | null>(null)
const WorkbenchActionsContext = createContext<WorkbenchActions | null>(null)
const WorkbenchRecoveryContext = createContext<{
  recovered: boolean
  dismiss: () => void
} | null>(null)

export function WorkbenchProvider({ children }: { children: ReactNode }) {
  const [initialState] = useState(loadState)
  const [state, setState] = useState(initialState.state)
  const [recovered, setRecovered] = useState(initialState.recovered)
  const [storageWriter] = useState(
    () => new DebouncedStorageWriter<WorkbenchLayoutState>(localStorage, workbenchStorageKey),
  )

  const latestState = useRef(initialState.state)
  /** Apply one transition to the newest layout, so an action never depends on the last render. */
  const update = useCallback((transition: (current: WorkbenchLayoutState) => WorkbenchLayoutState) => {
    latestState.current = transition(latestState.current)
    setState(latestState.current)
  }, [])

  useEffect(() => storageWriter.schedule(state), [state, storageWriter])
  useEffect(() => {
    const flush = () => storageWriter.flush()
    const flushWhenHidden = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', flushWhenHidden)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', flushWhenHidden)
      storageWriter.dispose()
    }
  }, [storageWriter])

  const ensureDocumentOpen = useCallback(
    (documentId: string, title?: string, groupId?: string) => {
      update((current) => ensureDocumentOpenInLayout(current, documentId, title, groupId))
    },
    [update],
  )
  const activateTab = useCallback(
    (groupId: string, documentId: string) => {
      update((current) => activateTabInLayout(current, groupId, documentId))
    },
    [update],
  )
  const closeTab = useCallback(
    (groupId: string, documentId: string) => {
      update((current) => closeTabInLayout(current, groupId, documentId))
    },
    [update],
  )
  const closeOtherTabs = useCallback(
    (groupId: string, documentId: string) => {
      update((current) => closeOtherTabsInLayout(current, groupId, documentId))
    },
    [update],
  )
  const reopenClosedTab = useCallback(() => {
    const result = reopenClosedTabInLayout(latestState.current)
    update(() => result.state)
    return result.documentId
  }, [update])
  const togglePinned = useCallback(
    (groupId: string, documentId: string) => {
      update((current) => togglePinnedInLayout(current, groupId, documentId))
    },
    [update],
  )
  const setActiveGroup = useCallback(
    (groupId: string) => {
      update((current) => setActiveGroupInLayout(current, groupId))
    },
    [update],
  )
  const updateDocumentTitle = useCallback(
    (documentId: string, title: string) => {
      update((current) => updateDocumentTitleInLayout(current, documentId, title))
    },
    [update],
  )
  const splitGroup = useCallback(
    (groupId: string, direction: SplitDirection, documentId?: string) => {
      const newGroupId = crypto.randomUUID()
      const splitId = crypto.randomUUID()
      update((current) => splitGroupInLayout(current, groupId, direction, splitId, newGroupId, documentId))
      return newGroupId
    },
    [update],
  )
  const closeGroup = useCallback(
    (groupId: string) => {
      update((current) => closeGroupInLayout(current, groupId))
    },
    [update],
  )
  const setSplitRatio = useCallback(
    (splitId: string, ratio: number) => {
      update((current) => setSplitRatioInLayout(current, splitId, ratio))
    },
    [update],
  )
  const resetLayout = useCallback(() => {
    const groupId = crypto.randomUUID()
    update((current) => resetLayoutState(current, groupId))
  }, [update])
  const restoreLayout = useCallback(
    (nextState: WorkbenchLayoutState) => {
      update((current) => restoreLayoutState(current, nextState))
    },
    [update],
  )

  const actions = useMemo<WorkbenchActions>(
    () => ({
      ensureDocumentOpen,
      activateTab,
      closeTab,
      closeOtherTabs,
      reopenClosedTab,
      togglePinned,
      setActiveGroup,
      updateDocumentTitle,
      splitGroup,
      closeGroup,
      setSplitRatio,
      resetLayout,
      restoreLayout,
    }),
    [
      activateTab,
      closeGroup,
      closeOtherTabs,
      closeTab,
      ensureDocumentOpen,
      reopenClosedTab,
      resetLayout,
      restoreLayout,
      setActiveGroup,
      setSplitRatio,
      splitGroup,
      togglePinned,
      updateDocumentTitle,
    ],
  )

  return (
    <WorkbenchStateContext.Provider value={state}>
      <WorkbenchActionsContext.Provider value={actions}>
        <WorkbenchRecoveryContext.Provider value={{ recovered, dismiss: () => setRecovered(false) }}>
          {children}
        </WorkbenchRecoveryContext.Provider>
      </WorkbenchActionsContext.Provider>
    </WorkbenchStateContext.Provider>
  )
}

export function useWorkbench() {
  const state = useContext(WorkbenchStateContext)
  const actions = useContext(WorkbenchActionsContext)
  if (!state || !actions) throw new Error('useWorkbench must be used inside WorkbenchProvider')
  return { ...state, ...actions }
}

export function useWorkbenchActions() {
  const actions = useContext(WorkbenchActionsContext)
  if (!actions) throw new Error('useWorkbenchActions must be used inside WorkbenchProvider')
  return actions
}

export function useWorkbenchRecovery() {
  const recovery = useContext(WorkbenchRecoveryContext)
  if (!recovery) throw new Error('useWorkbenchRecovery must be used inside WorkbenchProvider')
  return recovery
}

export { collectGroups, findGroup } from './workbenchLayout'
