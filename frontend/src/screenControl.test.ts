import { describe, expect, it } from 'vitest'
import { planScreenChange } from './screenControl'
import type { WorkspacePreferences } from './theme'

const current: WorkspacePreferences = {
  theme: 'river',
  uiFont: 'system',
  uiDensity: 'default',
  editorSize: 'default',
  customThemes: [],
  leftWidth: 282,
  rightWidth: 320,
  leftVisible: true,
  rightVisible: false,
  rightTab: 'properties',
  editorMode: 'preview',
  sidebarFooterTools: {
    projects: true,
    chat: true,
    review: true,
    publications: true,
    trash: true,
    settings: true,
  },
}

describe('planScreenChange', () => {
  it('reports the screen and the themes without changing anything for an empty request', () => {
    const { change, result } = planScreenChange({}, current, '/chat')
    expect(change).toEqual({ preferences: {}, openPath: null })
    expect(result).toMatchObject({ ok: true, page: '/chat', theme: 'river', theme_mode: 'light' })
    expect(result['available_themes']).toContainEqual({ id: 'midnight', name: 'Midnight', mode: 'dark' })
  })

  it('changes only the named preferences', () => {
    const { change } = planScreenChange({ theme: 'midnight', left_sidebar: false }, current, '/chat')
    expect(change?.preferences).toEqual({ theme: 'midnight', leftVisible: false })
  })

  it('creates a custom theme, and replaces it when the name is used again', () => {
    const json = (accent: string) => JSON.stringify({ name: 'Forest', base: 'moss-dark', colors: { accent } })
    const first = planScreenChange({ custom_theme_json: json('#22aa55') }, current, '/')
    const saved = { ...current, ...first.change?.preferences }
    expect(saved.customThemes).toHaveLength(1)
    expect(saved.theme).toBe(`custom:${saved.customThemes[0]?.id}`)
    expect(first.result['theme_mode']).toBe('dark')
    const second = planScreenChange({ custom_theme_json: json('#11bb66') }, saved, '/')
    expect(second.change?.preferences.customThemes).toEqual([
      { ...saved.customThemes[0], colors: { accent: '#11bb66' } },
    ])
  })

  it.each([
    [{ theme: 'nope', left_sidebar: false }, /no theme named nope/],
    [{ custom_theme_json: '{' }, /not valid JSON/],
    [{ custom_theme_json: '{"name":"A","base":"river","colors":{"accent":"url(x)"}}' }, /custom_theme_json/],
    [{ open_path: '//evil.example' }, /no page/],
    [{ open_path: 'https://evil.example' }, /no page/],
    [{ open_path: '/api/v1/documents' }, /no page/],
  ])('refuses %j and changes nothing', (request, reason) => {
    const { change, result } = planScreenChange(request, current, '/chat')
    expect(change).toBeNull()
    expect(result).toMatchObject({ ok: false, page: '/chat', theme: 'river' })
    expect(result['error']).toMatch(reason)
  })

  it.each(['/', '/documents/abc-123?revision=r1', '/settings/appearance', '/projects?project=p1'])(
    'opens %s',
    (path) => {
      expect(planScreenChange({ open_path: path }, current, '/chat').change?.openPath).toBe(path)
    },
  )
})
