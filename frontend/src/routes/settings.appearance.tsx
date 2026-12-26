import { useEffect, useState } from 'react'
import { z } from 'zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, getRouteApi, Link, redirect, useNavigate } from '@tanstack/react-router'
import { ChevronRight, Plus } from 'lucide-react'
import { api, type Folder, type Tag } from '../api'
import { AgentAccessSettings } from '../components/AgentAccessSettings'
import { McpAccessSettings } from '../components/McpAccessSettings'
import { ChatModelSettings } from '../components/ChatModelSettings'
import { settingsCategories } from '../components/SettingsSidebar'
import { PageHeader } from '../components/ui/PageHeader'
import { SettingRow } from '../components/ui/SettingRow'
import { SettingsSection } from '../components/ui/SettingsSection'
import { StateMessage } from '../components/ui/StateMessage'
import {
  activeCustomTheme,
  baseThemeColors,
  customThemeRef,
  deriveThemeColors,
  editorSizes,
  hexToRgba,
  isValidColorValue,
  readableTextColor,
  resolveCustomThemeColors,
  themeColorRoles,
  themeContrastChecks,
  themeIds,
  themeMode,
  themes,
  uiDensities,
  uiFonts,
  useTheme,
  sidebarFooterToolDefinitions,
  type CustomTheme,
  type ResolvedThemeColors,
  type ThemeColorKey,
  type ThemeMode,
} from '../theme'
import { useWorkbench } from '../workbench'
import { queryKeys } from '../queryKeys'

export const Route = createFileRoute('/settings/appearance')({
  beforeLoad: () => {
    throw redirect({ to: '/settings' })
  },
})

const settingsRoute = getRouteApi('/settings')

export function WorkspaceSettings() {
  const { category, destination } = settingsRoute.useSearch()
  const navigate = useNavigate({ from: '/settings' })
  const { label } = settingsCategories.find((item) => item.id === category)!

  useEffect(() => {
    if (!destination) return
    const frame = window.requestAnimationFrame(() => {
      const target = document.getElementById(destination)
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      target?.classList.add('settings-destination-pulse')
      window.setTimeout(() => target?.classList.remove('settings-destination-pulse'), 1200)
      void navigate({ search: { category }, replace: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [category, destination, navigate])

  return (
    <section className="page settings-page">
      <PageHeader
        title={label}
        info={category === 'appearance' ? 'These settings apply to this browser only.' : undefined}
      />
      {category === 'appearance' && <AppearanceSettings />}
      {category === 'workbench' && <EditorSettings />}
      {category === 'organization' && <OrganizationSettings />}
      {category === 'models' && <ChatModelSettings />}
      {category === 'agents' && (
        <>
          <AgentAccessSettings />
          <McpAccessSettings />
          <SettingsLink
            id="agent-activity"
            label="Agent activity"
            to="/activity"
            search={{ view: 'insights', range: '7d' }}
          />
        </>
      )}
      {category === 'operations' && <SystemSettings />}
    </section>
  )
}

function AppearanceSettings() {
  const { preferences, updatePreferences } = useTheme()
  return (
    <>
      <ThemeSettings />
      <SettingsSection
        id="typography"
        title="Typography"
        action={
          <button
            type="button"
            id="typography-reset"
            onClick={() =>
              updatePreferences({ uiFont: 'inter', uiDensity: 'default', editorSize: 'default' })
            }
          >
            Reset typography
          </button>
        }
      >
        <SettingRow id="typography-ui-font" label="Interface font" htmlFor="ui-font">
          <select
            id="ui-font"
            value={preferences.uiFont}
            onChange={(event) => {
              const font = uiFonts.find((item) => item.id === event.target.value)
              if (font) updatePreferences({ uiFont: font.id })
            }}
          >
            {uiFonts.map((font) => (
              <option key={font.id} value={font.id} style={{ fontFamily: font.stack }}>
                {font.name}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow id="typography-density" label="Interface density">
          <Segments
            label="Interface density"
            options={uiDensities}
            value={preferences.uiDensity}
            onChange={(uiDensity) => updatePreferences({ uiDensity })}
          />
        </SettingRow>
        <SettingRow id="typography-editor-size" label="Editor text size" htmlFor="editor-size">
          <select
            id="editor-size"
            value={preferences.editorSize}
            onChange={(event) => {
              const size = editorSizes.find((item) => item.id === event.target.value)
              if (size) updatePreferences({ editorSize: size.id })
            }}
          >
            {editorSizes.map((size) => (
              <option key={size.id} value={size.id}>
                {size.name}
              </option>
            ))}
          </select>
        </SettingRow>
      </SettingsSection>
    </>
  )
}

function EditorSettings() {
  const queryClient = useQueryClient()
  const { preferences, updatePreferences } = useTheme()
  const { resetLayout } = useWorkbench()
  const htmlJavascript = useQuery({
    queryKey: queryKeys.htmlJavascriptSettings.root,
    queryFn: api.getHtmlJavascriptSettings,
  })
  const updateHtmlJavascript = useMutation({
    mutationFn: (enabled: boolean) => api.updateHtmlJavascriptSettings(htmlJavascript.data!, enabled),
    onSuccess: (next) => {
      queryClient.setQueryData(queryKeys.htmlJavascriptSettings.root, next)
      void queryClient.invalidateQueries({ queryKey: queryKeys.trustedPreview.root })
      void queryClient.invalidateQueries({ queryKey: queryKeys.publications.contentRoot })
    },
  })
  return (
    <>
      <SettingRow id="workspace-sidebar" label="Workspace sidebar" htmlFor="sidebar-visible">
        <input
          id="sidebar-visible"
          type="checkbox"
          checked={preferences.leftVisible}
          onChange={(event) => updatePreferences({ leftVisible: event.target.checked })}
        />
      </SettingRow>
      <SettingRow
        id="html-javascript"
        label="HTML JavaScript"
        info="Runs scripts in saved HTML documents. Scripts cannot reach your other documents."
        htmlFor="html-javascript-enabled"
        error={
          htmlJavascript.isError || updateHtmlJavascript.isError
            ? 'This setting could not be loaded or saved. Reload the page and try again.'
            : undefined
        }
      >
        <input
          id="html-javascript-enabled"
          type="checkbox"
          checked={htmlJavascript.data?.enabled ?? false}
          disabled={!htmlJavascript.data || updateHtmlJavascript.isPending}
          onChange={(event) => updateHtmlJavascript.mutate(event.target.checked)}
        />
      </SettingRow>
      <SettingRow
        id="editor-groups"
        label="Editor layout"
        info="Returns to one editor and closes the split view."
      >
        <button type="button" onClick={resetLayout}>
          Reset layout
        </button>
      </SettingRow>
      <SettingsSection id="sidebar-tools" title="Sidebar links">
        {sidebarFooterToolDefinitions.map((tool) => (
          <SettingRow key={tool.id} label={tool.label} htmlFor={`sidebar-tool-${tool.id}`}>
            <input
              id={`sidebar-tool-${tool.id}`}
              type="checkbox"
              checked={preferences.sidebarFooterTools[tool.id]}
              onChange={(event) =>
                updatePreferences({
                  sidebarFooterTools: { ...preferences.sidebarFooterTools, [tool.id]: event.target.checked },
                })
              }
            />
          </SettingRow>
        ))}
      </SettingsSection>
    </>
  )
}

function OrganizationSettings() {
  const queryClient = useQueryClient()
  const tags = useQuery({ queryKey: queryKeys.tags.root, queryFn: api.listTags })
  const folders = useQuery({ queryKey: queryKeys.folders.root, queryFn: api.listFolders })
  const [tagName, setTagName] = useState('')
  const [tagColor, setTagColor] = useState('#327a62')
  const createTag = useMutation({
    mutationFn: () => api.createTag(tagName, tagColor),
    onSuccess: async () => {
      setTagName('')
      await queryClient.invalidateQueries({ queryKey: queryKeys.tags.root })
    },
  })
  if (tags.isLoading || folders.isLoading)
    return <StateMessage kind="loading" title="Loading tags and folders" />
  if (!tags.data || !folders.data) {
    return (
      <StateMessage
        kind="error"
        title="Tags and folders could not be loaded"
        action={<button onClick={() => void Promise.all([tags.refetch(), folders.refetch()])}>Retry</button>}
      />
    )
  }
  return (
    <>
      <SettingsSection id="tag-settings" title="Tags">
        {tags.data.length > 0 && (
          <ul className="tag-library">
            {tags.data.map((tag) => (
              <li key={tag.tag_id}>
                <i style={{ background: tag.color }} />
                {tag.name}
              </li>
            ))}
          </ul>
        )}
        <form
          className="tag-creator"
          onSubmit={(event) => {
            event.preventDefault()
            if (tagName.trim()) createTag.mutate()
          }}
        >
          <input
            aria-label="Tag color"
            type="color"
            value={tagColor}
            onChange={(event) => setTagColor(event.target.value)}
          />
          <input
            aria-label="Tag name"
            placeholder="New tag"
            value={tagName}
            onChange={(event) => setTagName(event.target.value)}
          />
          <button disabled={createTag.isPending || !tagName.trim()}>Add tag</button>
        </form>
        {createTag.isError && (
          <p className="error-text" role="alert">
            {createTag.error.message}
          </p>
        )}
      </SettingsSection>
      <SettingsSection id="folder-settings" title="Folder categories and tags">
        {folders.data.map((folder) => (
          <FolderSettings
            key={`${folder.folder_id}:${folder.metadata_version}`}
            folder={folder}
            tags={tags.data}
          />
        ))}
        {folders.data.length === 0 && <StateMessage compact kind="empty" title="No folders yet" />}
      </SettingsSection>
    </>
  )
}

function FolderSettings({ folder, tags }: { folder: Folder; tags: Tag[] }) {
  const queryClient = useQueryClient()
  const savedTags = folder.tags.map((tag) => tag.tag_id)
  const [category, setCategory] = useState(folder.category ?? '')
  const [selectedTags, setSelectedTags] = useState(savedTags)
  const changed =
    category !== (folder.category ?? '') ||
    selectedTags.length !== savedTags.length ||
    selectedTags.some((id) => !savedTags.includes(id))
  const update = useMutation({
    mutationFn: () => api.updateFolderMetadata(folder, category || null, selectedTags),
    onSuccess: async () => queryClient.invalidateQueries({ queryKey: queryKeys.folders.root }),
  })
  return (
    <form
      className="folder-setting"
      onSubmit={(event) => {
        event.preventDefault()
        if (changed) update.mutate()
      }}
    >
      <span>{folder.path}</span>
      <input
        aria-label={`Category for ${folder.path}`}
        placeholder="Category"
        value={category}
        onChange={(event) => setCategory(event.target.value)}
      />
      <div className="compact-tags" role="group" aria-label={`Tags for ${folder.path}`}>
        {tags.map((tag) => (
          <label key={tag.tag_id}>
            <input
              type="checkbox"
              checked={selectedTags.includes(tag.tag_id)}
              onChange={() =>
                setSelectedTags((current) =>
                  current.includes(tag.tag_id)
                    ? current.filter((id) => id !== tag.tag_id)
                    : [...current, tag.tag_id],
                )
              }
            />
            <i style={{ background: tag.color }} />
            {tag.name}
          </label>
        ))}
      </div>
      <button data-changed={changed} aria-label={`Save ${folder.path}`} disabled={update.isPending}>
        Save
      </button>
      {update.isError && (
        <p className="error-text" role="alert">
          {update.error.message}
        </p>
      )}
    </form>
  )
}

function SystemSettings() {
  const health = useQuery({ queryKey: queryKeys.health.root, queryFn: () => api.health() })
  const reindex = useMutation({ mutationFn: api.rebuildSearch })
  return (
    <>
      {health.isError && (
        <StateMessage
          kind="error"
          title="Sangam could not reach its server"
          action={<button onClick={() => void health.refetch()}>Retry</button>}
        />
      )}
      <SettingsLink id="workspace-integrity" label="External file changes" to="/reconciliation" />
      <SettingsLink id="workspace-backups" label="Backups" to="/backups" />
      {health.data?.karakeep_configured && (
        <SettingsLink id="karakeep-imports" label="Karakeep imports" to="/karakeep" />
      )}
      <SettingRow
        id="maintenance"
        label="Search index"
        info="Rebuild it when search does not find documents that exist."
        error={
          reindex.isError ? `The search index could not be rebuilt. ${reindex.error.message}` : undefined
        }
      >
        {reindex.isSuccess && (
          <span className="muted" role="status">
            Search index rebuilt
          </span>
        )}
        <button disabled={reindex.isPending} onClick={() => reindex.mutate()}>
          {reindex.isPending ? 'Rebuilding…' : 'Rebuild index'}
        </button>
      </SettingRow>
      <SettingRow id="app-version" label="Version">
        <span className="muted">{health.data?.version}</span>
      </SettingRow>
    </>
  )
}

function SettingsLink({
  id,
  label,
  to,
  search,
}: {
  id: string
  label: string
  to: '/activity' | '/reconciliation' | '/backups' | '/karakeep'
  search?: { view: 'insights'; range: '7d' }
}) {
  return (
    <Link className="settings-link" id={id} to={to} search={search}>
      {label}
      <ChevronRight size="var(--icon-control)" aria-hidden="true" />
    </Link>
  )
}

function Segments<Id extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: readonly { id: Id; name: string }[]
  value: Id
  onChange: (id: Id) => void
}) {
  return (
    <div className="segments" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          type="button"
          key={option.id}
          aria-pressed={value === option.id}
          onClick={() => onChange(option.id)}
        >
          {option.name}
        </button>
      ))}
    </div>
  )
}

const fineTuneRoles = themeColorRoles.filter(
  (role) => role.key !== 'line' && role.key !== 'appBg' && role.key !== 'accent',
)

const importedThemeSchema = z.object({
  id: z
    .string()
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  name: z.string().trim().optional(),
  base: z.enum(themeIds).optional().default('midnight'),
  colors: z.record(z.string(), z.string()).optional().default({}),
})

function ThemeSettings() {
  const { preferences, updatePreferences } = useTheme()
  const active = activeCustomTheme(preferences)
  const base = themes.find((theme) => theme.id === (active?.base ?? preferences.theme))
  const activeColors = active ? resolveCustomThemeColors(active) : baseThemeColors[base?.id ?? 'midnight']
  const [modeFilter, setModeFilter] = useState<ThemeMode | null>(null)
  const shownMode = modeFilter ?? themeMode(preferences)
  const [editingId, setEditingId] = useState<string | null>(null)
  const editing = preferences.customThemes.find((theme) => theme.id === editingId) ?? null

  const createTheme = () => {
    const id = `theme-${Date.now().toString(36)}`
    const derived = deriveThemeColors(activeColors.appBg, activeColors.accent)
    const theme: CustomTheme = { id, name: 'My theme', base: derived.base, colors: derived.colors }
    updatePreferences({ customThemes: [...preferences.customThemes, theme], theme: customThemeRef(id) })
    setModeFilter(null)
    setEditingId(id)
  }

  return (
    <SettingsSection
      id="appearance"
      title="Theme"
      action={
        <Segments
          label="Theme brightness"
          options={themeModes}
          value={shownMode}
          onChange={(mode) => {
            setModeFilter(mode)
            const counterpart = themes.find((theme) => theme.family === base?.family && theme.mode === mode)
            if (counterpart && !active) updatePreferences({ theme: counterpart.id })
          }}
        />
      }
    >
      <div className="theme-grid">
        {themes
          .filter((theme) => theme.mode === shownMode)
          .map((theme) => (
            <button
              type="button"
              key={theme.id}
              className="theme-card"
              aria-pressed={preferences.theme === theme.id}
              aria-label={theme.name}
              onClick={() => updatePreferences({ theme: theme.id })}
            >
              <ThemeWireframe colors={baseThemeColors[theme.id]} />
              {theme.family}
            </button>
          ))}
        {preferences.customThemes
          .filter(
            (custom) => themeMode({ theme: customThemeRef(custom.id), customThemes: [custom] }) === shownMode,
          )
          .map((custom) => (
            <button
              type="button"
              key={custom.id}
              className="theme-card"
              aria-pressed={active?.id === custom.id}
              onClick={() => updatePreferences({ theme: customThemeRef(custom.id) })}
            >
              <ThemeWireframe colors={resolveCustomThemeColors(custom)} />
              {custom.name}
            </button>
          ))}
        <button type="button" id="create-theme" className="theme-card" onClick={createTheme}>
          <span className="theme-wireframe theme-new">
            <Plus size="var(--icon-section)" aria-hidden="true" />
          </span>
          New theme
        </button>
      </div>
      {editing && <ThemeEditor key={editing.id} theme={editing} onClose={() => setEditingId(null)} />}
      <div className="theme-tools">
        {active && !editing && (
          <button type="button" onClick={() => setEditingId(active.id)}>
            Edit {active.name}
          </button>
        )}
        <ThemeContrastReport colors={activeColors} />
        <ThemeImport onImported={() => setModeFilter(null)} />
      </div>
    </SettingsSection>
  )
}

const themeModes = [
  { id: 'dark', name: 'Dark' },
  { id: 'light', name: 'Light' },
] as const

function ThemeEditor({ theme, onClose }: { theme: CustomTheme; onClose: () => void }) {
  const { preferences, updatePreferences } = useTheme()
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const colors = resolveCustomThemeColors(theme)

  const patchTheme = (patch: Partial<CustomTheme>) => {
    updatePreferences({
      customThemes: preferences.customThemes.map((item) =>
        item.id === theme.id ? { ...item, ...patch } : item,
      ),
    })
  }
  const setCoreColor = (key: 'appBg' | 'accent', value: string) => {
    const next = deriveThemeColors(
      key === 'appBg' ? value : colors.appBg,
      key === 'accent' ? value : colors.accent,
    )
    patchTheme({ base: next.base, colors: next.colors })
  }
  const deleteTheme = () => {
    updatePreferences({
      customThemes: preferences.customThemes.filter((item) => item.id !== theme.id),
      theme: preferences.theme === customThemeRef(theme.id) ? 'midnight' : preferences.theme,
    })
    onClose()
  }
  const exportTheme = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(theme, null, 2))
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
  }

  return (
    <div className="theme-editor">
      <div className="theme-editor-fields">
        <label className="settings-field">
          Theme name
          <input value={theme.name} onChange={(event) => patchTheme({ name: event.target.value })} />
        </label>
        <ColorField
          label="Background"
          value={colors.appBg}
          onChange={(value) => setCoreColor('appBg', value)}
        />
        <ColorField
          label="Accent"
          value={colors.accent}
          onChange={(value) => setCoreColor('accent', value)}
        />
      </div>
      <details className="settings-disclosure">
        <summary>Other colors</summary>
        <p className="muted">Changing the background or accent replaces these colors.</p>
        <div className="theme-editor-fields">
          {fineTuneRoles.map((role) => (
            <ColorField
              key={role.key}
              label={role.label}
              value={colors[role.key]}
              onChange={(value) => patchTheme({ colors: { ...theme.colors, [role.key]: value } })}
            />
          ))}
        </div>
      </details>
      <div className="settings-actions">
        <button type="button" onClick={onClose}>
          Done
        </button>
        <button type="button" onClick={() => void exportTheme()}>
          {copyState === 'copied' ? 'Theme copied' : 'Copy theme'}
        </button>
        <button type="button" className="danger-action" onClick={deleteTheme}>
          Delete theme
        </button>
        {copyState === 'failed' && (
          <span className="error-text" role="alert">
            The theme could not be copied.
          </span>
        )}
      </div>
    </div>
  )
}

function ColorField({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <label className="color-field">
      <input type="color" value={value} onChange={(event) => onChange(event.target.value)} />
      {label}
    </label>
  )
}

function ThemeImport({ onImported }: { onImported: () => void }) {
  const { preferences, updatePreferences } = useTheme()
  const [importJson, setImportJson] = useState('')
  const [importError, setImportError] = useState('')

  const importTheme = () => {
    setImportError('')
    try {
      const result = importedThemeSchema.safeParse(JSON.parse(importJson))
      if (!result.success) {
        setImportError('This is not valid theme JSON.')
        return
      }
      const parsed = result.data
      const colors: Partial<Record<ThemeColorKey, string>> = {}
      for (const role of themeColorRoles) {
        const color = parsed.colors[role.key]
        if (color && isValidColorValue(color)) colors[role.key] = color
      }
      let id = parsed.id ?? ''
      if (!id || preferences.customThemes.some((theme) => theme.id === id)) {
        id = `theme-${Date.now().toString(36)}`
      }
      const theme: CustomTheme = {
        id,
        name: parsed.name && parsed.name.trim() ? parsed.name : 'Imported theme',
        base: parsed.base,
        colors,
      }
      updatePreferences({
        customThemes: [...preferences.customThemes, theme],
        theme: customThemeRef(id),
      })
      setImportJson('')
      onImported()
    } catch {
      setImportError('This is not valid theme JSON.')
    }
  }

  return (
    <details className="settings-disclosure">
      <summary>Import theme</summary>
      <textarea
        aria-label="Theme JSON"
        value={importJson}
        placeholder='{"name":"My theme","base":"midnight","colors":{"accent":"#ff8800"}}'
        onChange={(event) => setImportJson(event.target.value)}
      />
      {importError && (
        <p className="error-text" role="alert">
          {importError}
        </p>
      )}
      <button type="button" disabled={!importJson.trim()} onClick={importTheme}>
        Import theme
      </button>
    </details>
  )
}

function ThemeWireframe({ colors }: { colors: ResolvedThemeColors }) {
  const ink = readableTextColor(colors.surface)
  return (
    <span className="theme-wireframe" aria-hidden="true" style={{ background: colors.appBg }}>
      <i style={{ background: colors.sidebar }} />
      <span>
        <b style={{ background: hexToRgba(ink, 0.8) }} />
        <b style={{ background: hexToRgba(ink, 0.3) }} />
        <b style={{ background: colors.accent }} />
      </span>
    </span>
  )
}

function ThemeContrastReport({ colors }: { colors: ResolvedThemeColors }) {
  const checks = themeContrastChecks(colors)
  const passes = (check: (typeof checks)[number]) => check.ratio !== null && check.ratio >= check.minimum
  const low = checks.filter((check) => !passes(check)).length
  if (low === 0) return null
  return (
    <details className="settings-disclosure theme-contrast">
      <summary>
        {low} {low === 1 ? 'color is' : 'colors are'} hard to read
      </summary>
      <ul>
        {checks.map((check) => (
          <li key={check.id}>
            <span aria-hidden="true" style={{ color: check.foreground, background: check.background }}>
              Aa
            </span>
            <span>{check.label}</span>
            {passes(check) ? (
              <span className="muted">Readable</span>
            ) : (
              <span className="error-text" role="note">
                Hard to read
              </span>
            )}
          </li>
        ))}
      </ul>
    </details>
  )
}
