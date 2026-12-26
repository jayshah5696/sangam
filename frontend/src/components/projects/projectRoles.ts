import type { ProjectRole } from '../../api'

export const projectRoleLabels = {
  source: 'Source',
  draft: 'Draft',
  note: 'Note',
  decision: 'Decision',
  output: 'Output',
} satisfies Record<ProjectRole, string>
