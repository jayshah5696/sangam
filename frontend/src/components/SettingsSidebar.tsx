import { isComposingKey } from '../keyboard'
import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { ArrowLeft, Cpu, FolderTree, MonitorCog, Paintbrush, Search, ShieldCheck, Wrench } from 'lucide-react'
import { api } from '../api'
import { queryKeys } from '../queryKeys'

export type SettingsCategory =
  'appearance' | 'workbench' | 'organization' | 'models' | 'agents' | 'operations'

export const settingsCategories: Array<{
  id: SettingsCategory
  label: string
  icon: typeof Paintbrush
}> = [
  { id: 'appearance', label: 'Appearance', icon: Paintbrush },
  { id: 'workbench', label: 'Editor', icon: MonitorCog },
  { id: 'organization', label: 'Tags and folders', icon: FolderTree },
  { id: 'models', label: 'AI', icon: Cpu },
  { id: 'agents', label: 'Agent access', icon: ShieldCheck },
  { id: 'operations', label: 'System', icon: Wrench },
]

export const settingsSearchIndex: Array<{
  id: string
  category: SettingsCategory
  label: string
  keywords: string
}> = [
  {
    id: 'appearance',
    category: 'appearance',
    label: 'Theme',
    keywords: 'appearance river midnight parchment cobalt color contrast browser',
  },
  {
    id: 'typography',
    category: 'appearance',
    label: 'Typography',
    keywords: 'appearance font family typeface text size density fonts browser',
  },
  {
    id: 'typography-ui-font',
    category: 'appearance',
    label: 'Interface font',
    keywords: 'appearance typography font family inter geist plex serif system application chrome controls',
  },
  {
    id: 'create-theme',
    category: 'appearance',
    label: 'Create theme',
    keywords: 'appearance create custom theme accent color builder base palette',
  },
  {
    id: 'typography-density',
    category: 'appearance',
    label: 'Interface density',
    keywords: 'appearance typography density text size scale compact comfortable',
  },
  {
    id: 'typography-editor-size',
    category: 'appearance',
    label: 'Editor text size',
    keywords: 'appearance typography editor text size editable document content',
  },
  {
    id: 'typography-reset',
    category: 'appearance',
    label: 'Reset typography',
    keywords: 'appearance typography reset defaults font density editor size return fonts',
  },
  {
    id: 'workspace-sidebar',
    category: 'workbench',
    label: 'Workspace sidebar',
    keywords: 'left panel rail visible hidden show files search document',
  },
  {
    id: 'editor-groups',
    category: 'workbench',
    label: 'Editor layout',
    keywords: 'groups split layout reset tabs arrangement',
  },
  {
    id: 'html-javascript',
    category: 'workbench',
    label: 'HTML JavaScript',
    keywords: 'html javascript scripts interactive preview sandbox saved isolated runtime',
  },
  {
    id: 'tag-settings',
    category: 'organization',
    label: 'Tags',
    keywords: 'taxonomy labels color create shared workspace',
  },
  {
    id: 'folder-settings',
    category: 'organization',
    label: 'Folder categories and tags',
    keywords: 'metadata files category taxonomy categories tags',
  },
  {
    id: 'chat-models',
    category: 'models',
    label: 'AI models',
    keywords: 'connections openrouter openai endpoint credential inference configure providers policy',
  },
  {
    id: 'agent-permission-mode',
    category: 'models',
    label: 'When agents ask first',
    keywords:
      'review ask before agent permission mode autonomy private yolo approval publishing policy review every effect allow immediate execution',
  },
  {
    id: 'chat-skills',
    category: 'models',
    label: 'Chat skills',
    keywords: 'skills chat skills slash commands procedures prompts markdown reusable workspace',
  },
  {
    id: 'agent-access',
    category: 'agents',
    label: 'Access tokens',
    keywords:
      'agent tokens agent access capability token prefix read write publish revoke revoked expired expiring scope permission denied access health issue rotate workspace',
  },
  {
    id: 'mcp-setup',
    category: 'agents',
    label: 'MCP setup',
    keywords:
      'mcp model context protocol streamable http connect token tools monitoring copy server check view activity',
  },
  {
    id: 'agent-activity',
    category: 'agents',
    label: 'Agent activity',
    keywords:
      'access health attention audit accepted denied conflicted conflict failed publication activity operation review operations outcomes',
  },
  {
    id: 'workspace-integrity',
    category: 'operations',
    label: 'External file changes',
    keywords:
      'workspace integrity reconciliation disk database conflict external changes resolve file conflicts',
  },
  {
    id: 'workspace-backups',
    category: 'operations',
    label: 'Backups',
    keywords: 'backup recovery restore verify archive create sets',
  },
  {
    id: 'karakeep-imports',
    category: 'operations',
    label: 'Karakeep imports',
    keywords: 'karakeep imports bookmarks archived provenance sources preserving',
  },
  {
    id: 'maintenance',
    category: 'operations',
    label: 'Search index',
    keywords: 'maintenance reindex fts recovery rebuild full text canonical data',
  },
  {
    id: 'app-version',
    category: 'operations',
    label: 'Version',
    keywords: 'version status health refresh build installed sangam',
  },
]

export function SettingsRouteSidebar({ onBack }: { onBack: () => void }) {
  const search = useSearch({ strict: false })
  const activeCategory = settingsCategories.find(({ id }) => id === search.category)?.id ?? 'appearance'
  return <SettingsSidebar activeCategory={activeCategory} onBack={onBack} />
}

export function SettingsSidebar({
  activeCategory,
  onBack,
}: {
  activeCategory: SettingsCategory
  onBack: () => void
}) {
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const accessHealth = useQuery({
    queryKey: queryKeys.activity.accessHealth,
    queryFn: () => api.activitySummary(),
  })
  const health = useQuery({
    queryKey: queryKeys.health.root,
    queryFn: () => api.health(),
  })
  const searchInputRef = useRef<HTMLInputElement>(null)
  const normalizedQuery = query.trim().toLowerCase()
  const searchResults = normalizedQuery
    ? settingsSearchIndex
        .filter((item) => item.id !== 'karakeep-imports' || Boolean(health.data?.karakeep_configured))
        .filter((item) => `${item.label} ${item.keywords}`.toLowerCase().includes(normalizedQuery))
    : []

  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      const editable =
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement ||
        (event.target instanceof HTMLElement && event.target.isContentEditable)
      if (event.key !== '/' || editable) return
      event.preventDefault()
      searchInputRef.current?.focus()
    }
    window.addEventListener('keydown', focusSearch)
    return () => window.removeEventListener('keydown', focusSearch)
  }, [])

  const openDestination = (category: SettingsCategory, destination?: string) => {
    setQuery('')
    setSelectedIndex(0)
    void navigate({
      to: '/settings',
      search: { category, destination: destination ?? category },
    })
  }

  return (
    <>
      <div className="settings-sidebar-body">
        <label className="settings-search">
          <Search size="var(--icon-control)" />
          <input
            ref={searchInputRef}
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setSelectedIndex(0)
            }}
            onKeyDown={(event) => {
              if (isComposingKey(event.nativeEvent)) return
              if (!searchResults.length) return
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                const direction = event.key === 'ArrowDown' ? 1 : -1
                setSelectedIndex(
                  (current) => (current + direction + searchResults.length) % searchResults.length,
                )
              }
              if (event.key === 'Enter') {
                event.preventDefault()
                const result = searchResults[selectedIndex]
                if (result) openDestination(result.category, result.id)
              }
            }}
            placeholder="Search settings"
            aria-label="Search settings"
            aria-controls={normalizedQuery ? 'settings-search-results' : undefined}
            aria-activedescendant={
              searchResults[selectedIndex]?.id
                ? `settings-result-${searchResults[selectedIndex]!.id}`
                : undefined
            }
          />
          <kbd>/</kbd>
        </label>
        {normalizedQuery ? (
          <div
            id="settings-search-results"
            className="settings-search-results"
            role="listbox"
            aria-label="Settings search results"
          >
            {searchResults.map((item, index) => (
              <button
                type="button"
                role="option"
                id={`settings-result-${item.id}`}
                aria-selected={index === selectedIndex}
                key={item.id}
                onMouseMove={() => setSelectedIndex(index)}
                onClick={() => openDestination(item.category, item.id)}
              >
                {item.label}
              </button>
            ))}
            {searchResults.length === 0 && <p>No matching settings.</p>}
          </div>
        ) : (
          <nav className="settings-nav-items" aria-label="Settings pages">
            {settingsCategories.map(({ id, label, icon: Icon }) => (
              <button
                type="button"
                key={id}
                className={activeCategory === id ? 'active' : ''}
                aria-current={activeCategory === id ? 'page' : undefined}
                onClick={() => openDestination(id)}
              >
                <Icon size="var(--icon-control)" />
                <span>{label}</span>
                {id === 'agents' && (accessHealth.data?.access_health.attention_count ?? 0) > 0 && (
                  <span
                    className="settings-attention-badge"
                    aria-label={`${label}, ${accessHealth.data?.access_health.attention_count} ${accessHealth.data?.access_health.attention_count === 1 ? 'issue needs' : 'issues need'} attention`}
                  >
                    {accessHealth.data?.access_health.attention_count}
                  </span>
                )}
              </button>
            ))}
          </nav>
        )}
      </div>
      <div className="settings-sidebar-footer">
        <button type="button" onClick={onBack}>
          <ArrowLeft size="var(--icon-control)" />
          Back to workspace
        </button>
      </div>
    </>
  )
}
