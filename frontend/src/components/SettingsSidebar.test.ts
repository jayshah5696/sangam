import { describe, expect, it } from 'vitest'
import settingsAppearanceSource from '../routes/settings.appearance.tsx?raw'
import agentAccessSource from './AgentAccessSettings.tsx?raw'
import chatModelSource from './ChatModelSettings.tsx?raw'
import mcpAccessSource from './McpAccessSettings.tsx?raw'
import { settingsCategories, settingsSearchIndex } from './SettingsSidebar'

const combinedViews = [settingsAppearanceSource, agentAccessSource, mcpAccessSource, chatModelSource].join(
  '\n',
)

describe('settings search destination contract', () => {
  it('keeps every settings search destination ID unique and backed by a rendered element', () => {
    const validCategories = new Set(settingsCategories.map((category) => category.id))
    const seenIds = new Set<string>()

    for (const item of settingsSearchIndex) {
      expect(seenIds.has(item.id), `duplicate settings destination ID "${item.id}"`).toBe(false)
      seenIds.add(item.id)
      expect(validCategories.has(item.category), `unknown category "${item.category}"`).toBe(true)
      expect(
        combinedViews.includes(`id="${item.id}"`),
        `missing destination target id="${item.id}" in settings views`,
      ).toBe(true)
    }
  })
})
