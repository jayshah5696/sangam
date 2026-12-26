import type { EditorMode } from './documentSessions'
import type { InspectorTab } from './theme'

export type WorkspaceLayoutId = 'writing' | 'research' | 'review'

export type WorkspaceLayoutPreset = {
  id: WorkspaceLayoutId
  label: string
}

type WorkspaceLayoutPatch = {
  editorMode: EditorMode
  rightVisible: boolean
  rightTab: InspectorTab
}

export const workspaceLayoutPresets: WorkspaceLayoutPreset[] = [
  { id: 'writing', label: 'Writing' },
  { id: 'research', label: 'Research' },
  { id: 'review', label: 'Review' },
]

export function workspaceLayoutPatch(id: WorkspaceLayoutId): WorkspaceLayoutPatch {
  if (id === 'writing') return { editorMode: 'edit', rightVisible: true, rightTab: 'research' }
  if (id === 'research') return { editorMode: 'split', rightVisible: true, rightTab: 'research' }
  return { editorMode: 'preview', rightVisible: true, rightTab: 'history' }
}
