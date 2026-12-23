import { z } from 'zod'
import {
  customThemeRef,
  themeColorRoles,
  themeIds,
  themeMode,
  themes,
  type CustomTheme,
  type ThemeMode,
  type WorkspacePreferences,
} from './theme'

/**
 * What the workspace agent may change in this browser. The server validates the same
 * fields; this copy is the last check before the page changes.
 */
const screenRequestSchema = z.strictObject({
  open_path: z.string().optional(),
  theme: z.string().optional(),
  custom_theme_json: z.string().optional(),
  ui_font: z.enum(['system', 'inter', 'plex', 'serif']).optional(),
  ui_density: z.enum(['compact', 'default', 'comfortable']).optional(),
  editor_size: z.enum(['small', 'default', 'large']).optional(),
  editor_mode: z.enum(['edit', 'split', 'preview']).optional(),
  left_sidebar: z.boolean().optional(),
  right_sidebar: z.boolean().optional(),
  right_tab: z.enum(['properties', 'research', 'outline', 'history', 'chat']).optional(),
})

export type ScreenRequest = z.input<typeof screenRequestSchema>

const colorKeys = themeColorRoles.map((role) => role.key)
const customThemeSchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
  base: z.enum(themeIds),
  colors: z.partialRecord(z.enum(colorKeys), z.string().regex(/^#[0-9a-f]{6}$/i)),
})

const pagePattern =
  /^\/(?:$|\?|(?:chat|projects|activity|review|publications|trash|backups|reconciliation|karakeep|settings(?:\/appearance)?|documents\/[\w-]+)\/?(?:[?#].*)?$)/

export type ScreenChange = {
  preferences: Partial<WorkspacePreferences>
  openPath: string | null
}

class ScreenError extends Error {}

function readCustomTheme(text: string, existing: CustomTheme[]): CustomTheme {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new ScreenError('custom_theme_json is not valid JSON')
  }
  const parsed = customThemeSchema.safeParse(value)
  if (!parsed.success) throw new ScreenError(`custom_theme_json: ${z.prettifyError(parsed.error)}`)
  const slug =
    parsed.data.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'theme'
  const taken = existing.find((entry) => entry.name === parsed.data.name)
  return { ...parsed.data, id: taken?.id ?? `${slug}-${crypto.randomUUID().slice(0, 6)}` }
}

/** Turn the agent's request into a preferences patch, or throw a reason it can act on. */
function readRequest(input: ScreenRequest, current: WorkspacePreferences): ScreenChange {
  const parsed = screenRequestSchema.safeParse(input)
  if (!parsed.success) throw new ScreenError(z.prettifyError(parsed.error))
  const request = parsed.data
  const preferences: Partial<WorkspacePreferences> = {}
  if (request.custom_theme_json) {
    const custom = readCustomTheme(request.custom_theme_json, current.customThemes)
    preferences.customThemes = [...current.customThemes.filter((entry) => entry.id !== custom.id), custom]
    preferences.theme = customThemeRef(custom.id)
  } else if (request.theme) {
    const known = [...themeIds, ...current.customThemes.map((entry) => customThemeRef(entry.id))]
    const theme = known.find((id) => id === request.theme)
    if (!theme) throw new ScreenError(`There is no theme named ${request.theme}`)
    preferences.theme = theme
  }
  if (request.ui_font) preferences.uiFont = request.ui_font
  if (request.ui_density) preferences.uiDensity = request.ui_density
  if (request.editor_size) preferences.editorSize = request.editor_size
  if (request.editor_mode) preferences.editorMode = request.editor_mode
  if (request.left_sidebar !== undefined) preferences.leftVisible = request.left_sidebar
  if (request.right_sidebar !== undefined) preferences.rightVisible = request.right_sidebar
  if (request.right_tab) preferences.rightTab = request.right_tab
  if (request.open_path && !pagePattern.test(request.open_path)) {
    throw new ScreenError(`There is no page at ${request.open_path}`)
  }
  return { preferences, openPath: request.open_path ?? null }
}

export type ScreenState = {
  ok: boolean
  error?: string
  page: string
  page_note?: string
  theme: WorkspacePreferences['theme']
  theme_mode: ThemeMode
  ui_font: WorkspacePreferences['uiFont']
  ui_density: WorkspacePreferences['uiDensity']
  editor_size: WorkspacePreferences['editorSize']
  editor_mode: WorkspacePreferences['editorMode']
  left_sidebar: boolean
  right_sidebar: boolean
  right_tab: WorkspacePreferences['rightTab']
  available_themes: Array<{ id: string; name: string; mode: ThemeMode }>
  theme_color_keys: string[]
}

export type ScreenOutcome = { change: ScreenChange | null; result: ScreenState }

/** Plan a change and describe the screen after it. A refused request changes nothing. */
export function planScreenChange(
  request: ScreenRequest,
  current: WorkspacePreferences,
  page: string,
): ScreenOutcome {
  let change: ScreenChange | null = null
  let error: string | undefined
  try {
    change = readRequest(request, current)
  } catch (problem) {
    if (!(problem instanceof ScreenError)) throw problem
    error = problem.message
  }
  const next = { ...current, ...change?.preferences }
  const result: ScreenState = {
    ok: error === undefined,
    page: change?.openPath ?? page,
    theme: next.theme,
    theme_mode: themeMode(next),
    ui_font: next.uiFont,
    ui_density: next.uiDensity,
    editor_size: next.editorSize,
    editor_mode: next.editorMode,
    left_sidebar: next.leftVisible,
    right_sidebar: next.rightVisible,
    right_tab: next.rightTab,
    available_themes: [
      ...themes.map(({ id, name, mode }) => ({ id, name, mode })),
      ...next.customThemes.map((entry) => ({
        id: customThemeRef(entry.id),
        name: entry.name,
        mode: themeMode({ theme: customThemeRef(entry.id), customThemes: next.customThemes }),
      })),
    ],
    theme_color_keys: colorKeys,
  }
  if (error !== undefined) result.error = error
  if (change?.openPath) result.page_note = 'The page opens as soon as your answer ends.'
  return { change, result }
}
