import { Check, ChevronDown } from 'lucide-react'
import type { ProjectSummary } from '../../api'
import { ActionMenu, ActionMenuItem } from '../ActionMenu'

/** The one place on Home that changes the selected project. An empty id means no project. */
export function ProjectSwitcher({
  projects,
  selectedId,
  onSelect,
  onOpen,
  onCreate,
}: {
  projects: ProjectSummary[]
  selectedId: string
  onSelect: (id: string) => void
  onOpen: () => void
  onCreate: () => void
}) {
  return (
    <ActionMenu
      label="Switch project"
      className="icon-button row-menu"
      icon={<ChevronDown size="var(--icon-section)" aria-hidden="true" />}
    >
      {(close) => (
        <>
          {[{ project_id: '', name: 'All documents' }, ...projects].map((project) => (
            <ActionMenuItem
              key={project.project_id}
              role="menuitemradio"
              aria-checked={project.project_id === selectedId}
              className="project-switcher-item"
              onSelect={() => {
                onSelect(project.project_id)
                close()
              }}
            >
              <span>{project.name}</span>
              <Check size="var(--icon-inline)" aria-hidden="true" />
            </ActionMenuItem>
          ))}
          <hr />
          {selectedId && (
            <ActionMenuItem
              onSelect={() => {
                close()
                onOpen()
              }}
            >
              Open project
            </ActionMenuItem>
          )}
          <ActionMenuItem
            onSelect={() => {
              close()
              onCreate()
            }}
          >
            New project
          </ActionMenuItem>
        </>
      )}
    </ActionMenu>
  )
}
