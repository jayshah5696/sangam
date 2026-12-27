import AxeBuilder from '@axe-core/playwright'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { Locator } from '@playwright/test'

import { expect, openIfClosed, test } from './fixtures'

async function expectRenderedIconSize(locator: import('@playwright/test').Locator, expected: number) {
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  expect(box!.width).toBeCloseTo(expected, 1)
  expect(box!.height).toBeCloseTo(expected, 1)
}

test('Home uses compact titles while publications and document modes retain their type roles', async ({
  page,
  seededWorkspace,
}) => {
  await page.goto('/')
  const homeSize = await page
    .locator('.page h1')
    .evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))
  expect(homeSize).toBeGreaterThanOrEqual(22)
  expect(homeSize).toBeLessThanOrEqual(31)

  const publicationSize = await (async () => {
    await page.goto('/publications')
    const header = page.locator('.publication-page > header h1')
    if ((await header.count()) === 0) return null
    return Number.parseFloat(await header.evaluate((element) => getComputedStyle(element).fontSize))
  })()
  if (publicationSize !== null) {
    expect(publicationSize).toBeGreaterThanOrEqual(36)
    expect(publicationSize).toBeLessThanOrEqual(64)
  }

  await page.goto(`/documents/${seededWorkspace.documentId}`)
  const header = page.locator('.document-header h1')
  await expect(header).toBeVisible()
  const normalSize = await header.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))
  expect(normalSize).toBeGreaterThanOrEqual(14)
  expect(normalSize).toBeLessThanOrEqual(18)

  const splitButton = page.getByRole('tab', { name: 'Split' })
  if (await splitButton.count()) {
    await splitButton.click()
    await expect(page.locator('.split-workbench .document-header h1')).toBeVisible()
    const splitSize = await page
      .locator('.split-workbench .document-header h1')
      .evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))
    expect(splitSize).toBe(normalSize)
  }
})

test('typography preferences apply live, persist, and reset', async ({ page }, testInfo) => {
  await page.goto('/settings?category=appearance')
  const uiFont = page.getByLabel('Interface font')
  await expect(uiFont).toBeVisible()

  await uiFont.selectOption('serif')
  await expect(page.locator('html')).toHaveAttribute('data-ui-font', 'serif')
  const chromeFamily = await page
    .locator('.page-header h1')
    .evaluate((element) => getComputedStyle(element).fontFamily)
  expect(chromeFamily).toContain('Georgia')

  const fontSize = (locator: Locator) =>
    locator.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))
  const select = page.locator('#typography-ui-font select')
  const compact = page.getByRole('button', { name: 'Compact' })
  const selectBefore = await fontSize(select)
  const buttonBefore = await fontSize(compact)
  await compact.click()
  await expect(page.locator('html')).toHaveAttribute('data-ui-density', 'compact')
  expect(await fontSize(compact)).toBeLessThan(buttonBefore)
  if (testInfo.project.use.hasTouch)
    expect(await fontSize(select), 'iOS zooms the page when a focused field is under 16px').toBe(16)
  else expect(await fontSize(select)).toBeLessThan(selectBefore)

  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-ui-font', 'serif')
  await expect(page.locator('html')).toHaveAttribute('data-ui-density', 'compact')

  await page.getByRole('button', { name: 'Reset typography' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-ui-font', 'inter')
  await expect(page.locator('html')).toHaveAttribute('data-ui-density', 'default')
  await expect(page.locator('html')).toHaveAttribute('data-editor-size', 'default')
})

test('create theme builds, applies, persists, imports, and deletes', async ({ page }) => {
  await page.goto('/settings?category=appearance')
  const builder = page.locator('#appearance')
  await expect(builder).toBeVisible()

  await builder.getByRole('button', { name: 'New theme' }).click()
  await builder.getByLabel('Theme name').fill('Sunset')
  await builder.getByLabel('Background').fill('#1f2937')
  await builder.getByLabel('Accent', { exact: true }).fill('#ff8800')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'midnight')
  await expect
    .poll(() => page.locator('html').evaluate((element) => element.style.getPropertyValue('--app-bg')))
    .toBe('#1f2937')
  await expect(page.getByText(/hard to read$/)).toHaveCount(0)

  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'midnight')
  expect(await page.locator('html').evaluate((element) => element.style.getPropertyValue('--app-bg'))).toBe(
    '#1f2937',
  )
  await expect(page.locator('.theme-card', { hasText: 'Sunset' })).toBeVisible()

  await builder.getByRole('button', { name: 'Edit Sunset' }).click()
  await builder.getByRole('button', { name: 'Copy theme' }).click()
  await builder.getByRole('button', { name: 'Delete theme' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'midnight')

  await builder.getByText('Import theme', { exact: true }).first().click()
  await builder.getByLabel('Theme JSON').fill(
    JSON.stringify({
      id: 'imported-sunset',
      name: 'Imported Sunset',
      base: 'midnight',
      colors: { accent: '#22d3ee' },
    }),
  )
  await builder.getByRole('button', { name: 'Import theme' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'midnight')
  expect(await page.locator('html').evaluate((element) => element.style.getPropertyValue('--accent'))).toBe(
    '#22d3ee',
  )
})

test('semantic icon roles render consistently without shrinking control targets', async ({
  page,
}, testInfo) => {
  await page.goto('/publications?status=live')
  const tokens = await page.evaluate(() => {
    const styles = getComputedStyle(document.documentElement)
    return ['--icon-detail', '--icon-inline', '--icon-control', '--icon-section', '--icon-page'].map((name) =>
      styles.getPropertyValue(name).trim(),
    )
  })
  expect(tokens).toEqual(['.75rem', '.875rem', '1rem', '1.125rem', '1.5rem'])
  await expectRenderedIconSize(page.locator('.publication-filters .lucide-search'), 16)

  await page.goto('/settings')
  if (page.viewportSize()?.width !== 1440) {
    await page.getByRole('button', { name: 'Show settings sidebar' }).click()
  }
  await expectRenderedIconSize(page.locator('.settings-search .lucide-search'), 16)

  await page.goto('/')
  await page.locator('body').press('ControlOrMeta+k')
  await expectRenderedIconSize(page.locator('.command-palette > label .lucide-search'), 16)
  await page.getByRole('textbox', { name: 'Search workspace and actions' }).fill('settings')
  await expectRenderedIconSize(
    page.locator('.command-palette').getByRole('option').first().locator('.lucide'),
    14,
  )
  const evidenceDir = process.env.SANGAM_EVIDENCE_DIR
  if (evidenceDir && testInfo.project.name === 'chromium-desktop') {
    await page.screenshot({ path: path.join(evidenceDir, 'issue-119-semantic-icon-roles.png') })
  }
  await page.keyboard.press('Escape')

  const iconButton = page.locator('.icon-button:visible').first()
  if (await iconButton.count()) {
    const target = await iconButton.boundingBox()
    expect(target).not.toBeNull()
    const minimum = test.info().project.name.includes('touch-mobile') ? 44 : 32
    expect(target!.width).toBeGreaterThanOrEqual(minimum)
    expect(target!.height).toBeGreaterThanOrEqual(minimum)
  }
  await expect(page.locator('body')).toHaveJSProperty('scrollWidth', page.viewportSize()!.width)
})

test('file tree labels remain bound to their rows through collapse, focus, and rename', async ({
  page,
  request,
}, testInfo) => {
  test.skip(page.viewportSize()?.width !== 1440, 'desktop project only')
  const suffix = randomUUID().slice(0, 6)
  const firstFolder = `agents-${suffix}`
  const secondFolder = `agentic-rl-${suffix}`
  const firstFile = `linux-guide-${suffix}.html`
  const secondFile = `reinforcement-learning-${suffix}.md`
  for (const folder of [firstFolder, secondFolder]) {
    const response = await request.post('/api/v1/folders', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { path: folder },
    })
    expect(response.ok(), await response.text()).toBeTruthy()
  }
  const activeResponse = await request.post('/api/v1/documents', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: {
      title: `Linux guide ${suffix}`,
      content: '<h1>Linux guide</h1>',
      content_type: 'text/html',
      path: `${firstFolder}/${firstFile}`,
    },
  })
  // SAFETY: POST /api/v1/documents returns document entity with document_id
  const active = (await activeResponse.json()) as { document_id: string }
  await request.post('/api/v1/documents', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: {
      title: `RL guide ${suffix}`,
      content: '# Reinforcement learning',
      path: `${secondFolder}/${secondFile}`,
    },
  })

  await page.goto(`/documents/${active.document_id}`)
  await page.locator('#workspace-tab-files').click()
  const tree = page.locator('.sangam-file-tree')
  const agents = tree.getByRole('treeitem', { name: firstFolder, exact: true })
  const agentic = tree.getByRole('treeitem', { name: secondFolder, exact: true })
  await expect(agents).toBeVisible()
  await expect(agentic).toBeVisible()
  if ((await agents.getAttribute('aria-expanded')) !== 'true') await agents.click()
  const linux = tree.getByRole('treeitem', { name: firstFile, exact: true })
  await expect(linux).toBeVisible()
  await expect(linux).toHaveAttribute('aria-selected', 'true')

  await agents.focus()
  if ((await agents.getAttribute('aria-expanded')) === 'true') await agents.press('ArrowLeft')
  await expect(linux).toBeHidden()
  await expect(agentic).toHaveAttribute('aria-label', secondFolder)
  const agenticLayout = await agentic.evaluate((row) => ({
    clientWidth: row.clientWidth,
    scrollWidth: row.scrollWidth,
  }))
  expect(agenticLayout.scrollWidth).toBeLessThanOrEqual(agenticLayout.clientWidth)
  await agentic.focus()
  await expect(agentic).toBeFocused()
  if ((await agentic.getAttribute('aria-expanded')) === 'true') await agentic.press('ArrowLeft')
  await expect(agentic).toHaveAttribute('aria-expanded', 'false')
  await agentic.press('ArrowRight')
  await expect(tree.getByRole('treeitem', { name: secondFile, exact: true })).toBeVisible()
  await expect(page.locator('.document-header h1')).toHaveText(`Linux guide ${suffix}`)

  await agentic.press('F2')
  const rename = tree.getByRole('textbox')
  await expect(rename).toBeFocused()
  const renamedFolder = `${secondFolder}-reviewed`
  await rename.fill(renamedFolder)
  await rename.press('Enter')
  await expect(tree.getByRole('treeitem', { name: renamedFolder, exact: true })).toBeVisible()

  await agents.focus()
  if ((await agents.getAttribute('aria-expanded')) !== 'true') await agents.press('ArrowRight')
  await expect(tree.getByRole('treeitem', { name: firstFile, exact: true })).toBeVisible()
  await expect(tree.getByRole('treeitem', { name: firstFile, exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  const evidenceDir = process.env.SANGAM_EVIDENCE_DIR
  if (evidenceDir) {
    await page.locator('.primary-sidebar').screenshot({
      path: path.join(evidenceDir, `issue-120-file-tree-${testInfo.project.name}.png`),
    })
  }
})

test('settings replaces the workspace rail while preserving width and returning cleanly', async ({
  page,
}) => {
  test.skip(page.viewportSize()?.width !== 1440, 'desktop project only')

  await page.goto('/')
  const workspaceSidebar = page.getByRole('complementary', { name: 'Workspace sidebar' })
  await expect(workspaceSidebar).toBeVisible()
  const workspaceWidth = await workspaceSidebar.evaluate((element) => element.getBoundingClientRect().width)

  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  const settingsSidebar = page.getByRole('complementary', { name: 'Settings sidebar' })
  await expect(settingsSidebar).toBeVisible()
  await expect(page.getByRole('complementary', { name: 'Workspace sidebar' })).toHaveCount(0)
  await expect(settingsSidebar).toHaveCSS('width', `${workspaceWidth}px`)
  await expect(page.locator('.settings-page')).toHaveCSS('display', 'block')

  const resizeHandle = page.getByRole('separator', { name: 'Resize left sidebar' })
  await resizeHandle.focus()
  await resizeHandle.press('ArrowRight')
  await expect(settingsSidebar).toHaveCSS('width', `${workspaceWidth + 10}px`)
  await page.reload()
  await expect(page.getByRole('complementary', { name: 'Settings sidebar' })).toHaveCSS(
    'width',
    `${workspaceWidth + 10}px`,
  )

  await page.getByRole('button', { name: 'Back to workspace' }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(workspaceSidebar).toBeVisible()
  await expect(workspaceSidebar).toHaveCSS('width', `${workspaceWidth + 10}px`)

  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await page.locator('body').press('Escape')
  await expect(page).toHaveURL(/\/$/)

  await page.goto('/settings')
  await page.getByRole('button', { name: 'Back to workspace' }).click()
  await expect(page).toHaveURL(/\/$/)
})

test('settings search opens and focuses the exact setting', async ({ page }) => {
  await page.goto('/settings')

  await expect(page.getByRole('heading', { name: 'Appearance' })).toBeVisible()
  await expect(page.locator('.theme-card[aria-pressed="true"]')).toHaveCount(1)

  if (page.viewportSize()?.width !== 1440) {
    await page.getByRole('button', { name: 'Show settings sidebar' }).click()
  }
  const search = page.getByRole('searchbox', { name: 'Search settings' })
  await search.fill('sidebar')
  await expect(page.getByRole('option', { name: /Workspace sidebar/ })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await search.press('Enter')

  await expect(page.getByRole('heading', { name: 'Editor', exact: true })).toBeVisible()
  await expect(page.locator('#workspace-sidebar')).toBeFocused()
})

test('settings categories survive reload and support browser history', async ({ page }) => {
  await page.goto('/settings?category=agents')
  await expect(page.getByRole('heading', { name: 'Agent access', exact: true })).toBeVisible()
  await expect(page).toHaveURL(/category=agents/)

  await page.reload()
  await expect(page.getByRole('heading', { name: 'Agent access', exact: true })).toBeVisible()

  if (page.viewportSize()?.width !== 1440) {
    await page.getByRole('button', { name: 'Show settings sidebar' }).click()
  }
  await page.getByRole('button', { name: /^System$/ }).click()
  await expect(page).toHaveURL(/category=operations/)
  await page.goBack()
  await expect(page.getByRole('heading', { name: 'Agent access', exact: true })).toBeVisible()
})

test('every workspace theme preserves settings contrast', async ({ page }) => {
  await page.goto('/settings')

  const themes = [
    ['dark', 'Midnight', 'midnight'],
    ['light', 'River', 'river'],
    ['light', 'Parchment', 'parchment'],
    ['light', 'Cobalt', 'cobalt'],
    ...['Cobalt Ink', 'Moss', 'Ember', 'Lagoon', 'Plum', 'Brass'].flatMap((family) =>
      (['dark', 'light'] as const).map((mode) => [
        mode,
        `${family} ${mode === 'dark' ? 'Dark' : 'Light'}`,
        `${family.split(' ')[0]!.toLowerCase()}-${mode}`,
      ]),
    ),
  ]
  for (const [mode, theme, id] of themes) {
    await page
      .getByRole('group', { name: 'Theme brightness' })
      .getByRole('button', { name: mode === 'dark' ? 'Dark' : 'Light' })
      .click()
    await page.getByRole('button', { name: theme, exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', id!)
    await page.waitForTimeout(200)
    const results = await new AxeBuilder({ page }).withTags(['wcag2aa']).analyze()
    expect(results.violations, `${theme}: ${formatViolations(results.violations)}`).toEqual([])
  }
})

test('workspace switchboard searches documents and action-only mode', async ({ page, seededWorkspace }) => {
  await page.goto('/')
  await page.locator('body').press('ControlOrMeta+k')

  const switchboard = page.getByRole('textbox', { name: 'Search workspace and actions' })
  await expect(switchboard).toBeFocused()
  await switchboard.fill(seededWorkspace.documentTitle)
  await expect(page.getByRole('option', { name: new RegExp(seededWorkspace.documentTitle) })).toBeVisible()
  await switchboard.press('Enter')
  await expect(page.getByRole('heading', { name: seededWorkspace.documentTitle })).toBeVisible()

  await page.locator('body').press('ControlOrMeta+k')
  await page.getByRole('textbox', { name: 'Search workspace and actions' }).fill('> settings')
  await expect(page.getByRole('option', { name: /Open settings/ })).toBeVisible()
  await expect(page.getByText('Documents', { exact: true })).toHaveCount(0)
})

test('workspace switchboard reports a lost connection during a document search', async ({
  page,
  context,
}) => {
  await page.goto('/')
  await page.locator('body').press('ControlOrMeta+k')
  const switchboard = page.getByRole('textbox', { name: 'Search workspace and actions' })
  await context.setOffline(true)
  await switchboard.fill('missing offline document')
  await expect(page.getByText('Sangam could not be reached. Some documents may be missing.')).toBeVisible()
  await expect(page.getByText('No matches.')).toHaveCount(0)
  await context.setOffline(false)
})

test('document workbench exposes active, save, and inspector state', async ({
  page,
  request,
  seededWorkspace,
}) => {
  await page.goto(`/documents/${seededWorkspace.documentId}`)

  await expect(page.getByRole('heading', { name: seededWorkspace.documentTitle })).toBeVisible()
  await expect(page.locator('.save-state')).toHaveText('Saved draft')

  const materialized = await request.post('/api/v1/documents', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: {
      title: 'Materialized save state',
      content: '# Materialized save state\n\nThis document has a workspace path.',
      content_type: 'text/markdown',
      path: `e2e/materialized-${randomUUID()}.md`,
    },
  })
  // SAFETY: POST /api/v1/documents returns document entity containing document_id
  const materializedData = (await materialized.json()) as { document_id: string }
  await page.goto(`/documents/${materializedData.document_id}`)
  await expect(page.locator('.save-state')).toHaveText('Saved')

  await page.goto(`/documents/${seededWorkspace.documentId}`)
  await expect(page.getByRole('radio', { name: 'preview' })).toBeChecked()
  const inspectorToggle = page.getByRole('button', { name: 'Open document inspector' })
  const inspectorTabs = page.getByRole('tablist', { name: 'Document inspector' })
  if (!(await inspectorTabs.isVisible())) {
    await expect(inspectorToggle).toBeVisible()
    await inspectorToggle.click()
  }
  await expect(inspectorTabs).toBeVisible()
  await expect(page.getByRole('tab', { name: 'properties' })).toHaveAttribute('aria-selected', 'true')
  if (await page.getByRole('button', { name: 'Collapse document inspector' }).isVisible()) {
    await page.getByRole('button', { name: 'Collapse document inspector' }).click()
  }

  await page.getByRole('radio', { name: 'preview' }).click()
  await expect(page.getByRole('radio', { name: 'preview' })).toBeChecked()
  await expect(page.getByRole('heading', { name: 'Product review' })).toBeVisible()
})

test('workspace tabs distribute available width equally across short, medium, and long titles with pinned tabs', async ({
  page,
  request,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-desktop', 'desktop workbench tab strip only')
  const ids: string[] = []
  const titles = ['A', 'Medium project note', 'An unusually long document title for tab stress testing']

  for (const title of titles) {
    const res = await request.post('/api/v1/documents', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: {
        title,
        content: `# ${title}\n\nContent for ${title}`,
        content_type: 'text/markdown',
      },
    })
    // SAFETY: POST /api/v1/documents returns document entity with document_id
    const data = (await res.json()) as { document_id: string }
    ids.push(data.document_id)
  }

  await page.addInitScript(
    ({ allIds, allTitles }) => {
      localStorage.setItem(
        'sangam.workbench.v1',
        JSON.stringify({
          schemaVersion: 1,
          root: {
            kind: 'group',
            id: 'group-1',
            activeTabId: allIds[0],
            tabs: [
              { documentId: allIds[0], title: allTitles[0], pinned: false },
              { documentId: allIds[1], title: allTitles[1], pinned: false },
              { documentId: allIds[2], title: allTitles[2], pinned: false },
            ],
          },
          activeGroupId: 'group-1',
          recentlyClosed: [],
        }),
      )
    },
    { allIds: ids, allTitles: titles },
  )

  await page.goto(`/documents/${ids[0]}`)
  const tabLocator = page.locator('.editor-tab')
  await expect(tabLocator).toHaveCount(3)

  const width0 = (await tabLocator.nth(0).boundingBox())!.width
  const width1 = (await tabLocator.nth(1).boundingBox())!.width
  const width2 = (await tabLocator.nth(2).boundingBox())!.width

  expect(Math.abs(width0 - width1)).toBeLessThanOrEqual(1.01)
  expect(Math.abs(width1 - width2)).toBeLessThanOrEqual(1.01)

  await page.getByRole('button', { name: 'Tab actions' }).click()
  await page.getByRole('menuitem', { name: 'Pin tab' }).click()
  const pinnedWidth0 = (await tabLocator.nth(0).boundingBox())!.width
  const unpinnedWidth1 = (await tabLocator.nth(1).boundingBox())!.width
  expect(Math.abs(pinnedWidth0 - unpinnedWidth1)).toBeLessThanOrEqual(1.01)
})

test('workspace tabs clamp at 118px minimum width, enable horizontal scroll, and scroll offscreen tab into view', async ({
  page,
  request,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-desktop', 'desktop workbench tab strip only')
  const ids: string[] = []
  const titles = Array.from({ length: 14 }, (_, i) => `Overflow Document Tab ${i + 1}`)

  for (const title of titles) {
    const res = await request.post('/api/v1/documents', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: {
        title,
        content: `# ${title}\n\nContent for ${title}`,
        content_type: 'text/markdown',
      },
    })
    // SAFETY: POST /api/v1/documents returns document entity with document_id
    const data = (await res.json()) as { document_id: string }
    ids.push(data.document_id)
  }

  await page.addInitScript(
    ({ allIds, allTitles }) => {
      localStorage.setItem(
        'sangam.workbench.v1',
        JSON.stringify({
          schemaVersion: 1,
          root: {
            kind: 'group',
            id: 'group-1',
            activeTabId: allIds[0],
            tabs: allIds.map((id: string, idx: number) => ({
              documentId: id,
              title: allTitles[idx],
              pinned: idx === 0,
            })),
          },
          activeGroupId: 'group-1',
          recentlyClosed: [],
        }),
      )
    },
    { allIds: ids, allTitles: titles },
  )

  await page.goto(`/documents/${ids[0]}`)
  const tabLocator = page.locator('.editor-tab')
  await expect(tabLocator).toHaveCount(14)

  const tab0Box = await tabLocator.nth(0).boundingBox()
  expect(Math.round(tab0Box!.width)).toBe(118)

  const scrollContainer = page.locator('.editor-tabs-scroll')
  const isOverflowing = await scrollContainer.evaluate((el) => el.scrollWidth > el.clientWidth)
  expect(isOverflowing).toBe(true)

  await tabLocator.nth(0).getByRole('tab').click()
  const lastTab = tabLocator.nth(13)
  await lastTab.getByRole('tab').click()
  await expect(lastTab).toHaveClass(/active/)

  const scrollBox = await scrollContainer.boundingBox()
  const lastTabBox = await lastTab.boundingBox()
  expect(lastTabBox).not.toBeNull()
  expect(scrollBox).not.toBeNull()
  expect(lastTabBox!.x + lastTabBox!.width).toBeLessThanOrEqual(scrollBox!.x + scrollBox!.width + 2)
  expect(lastTabBox!.x).toBeGreaterThanOrEqual(scrollBox!.x - 2)
})

test('primary routes have no detectable WCAG A or AA violations', async ({ page }) => {
  const routes = test.info().project.name.includes('touch-mobile')
    ? ['/settings', '/reconciliation']
    : ['/', '/chat', '/publications', '/settings', '/activity', '/reconciliation', '/backups', '/trash']
  for (const route of routes) {
    await page.goto(route)
    await expect(page.locator('h1')).toBeVisible()
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze()
    expect(results.violations, `${route}: ${formatViolations(results.violations)}`).toEqual([])
  }
})

test('settings exposes operational destinations and the compact footer keeps only primary tools', async ({
  page,
}) => {
  test.skip(page.viewportSize()?.width !== 1440, 'desktop project only')

  await page.goto('/')
  await openIfClosed(
    page.getByRole('button', { name: 'Show workspace sidebar' }),
    page.locator('#workspace-tab-files'),
  )
  const tools = page.getByRole('navigation', { name: 'Workspace tools' })
  for (const label of ['Chat', 'Review', 'Publications', 'Trash', 'Settings']) {
    await expect(tools.getByRole('link', { name: label })).toBeVisible()
  }
  await expect(page.getByText('Synced', { exact: true })).toHaveCount(0)
  await expect(page.locator('.workspace-freshness')).toHaveCount(0)

  await page.goto('/settings?category=agents')
  await expect(page.getByRole('link', { name: 'Agent activity' })).toHaveAttribute('href', /\/activity/)

  await page.getByRole('button', { name: /^System$/ }).click()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'System', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'External file changes' })).toHaveAttribute(
    'href',
    '/reconciliation',
  )
  await expect(page.getByRole('link', { name: 'Backups' })).toHaveAttribute('href', '/backups')
})

test('sidebar status distinguishes connectivity, refresh, and integrity conflicts', async ({ page }) => {
  test.skip(page.viewportSize()?.width !== 1440, 'desktop project only')

  await page.route('**/api/v1/reconciliation', async (route) => {
    await route.fulfill({
      json: {
        repaired_document_ids: [],
        conflicts: [
          {
            conflict_id: 'conflict-1',
            conflict_type: 'unknown_file',
            document_id: null,
            path: 'outside.md',
            candidate_path: null,
            expected_hash: null,
            actual_hash: 'abc',
            status: 'open',
            created_at: '2026-08-22T00:00:00Z',
            resolved_at: null,
          },
        ],
      },
    })
  })
  await page.goto('/')
  await expect(page.getByRole('link', { name: '1 unresolved workspace conflicts' })).toBeVisible()

  await page.unroute('**/api/v1/reconciliation')
  await page.context().setOffline(true)
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await expect(page.getByRole('status')).toContainText('Offline')
  await page.context().setOffline(false)
})

test('settings switches between fixed rail and drawer at the 1100px breakpoint', async ({ page }) => {
  test.skip(test.info().project.name !== 'chromium-desktop', 'desktop Chromium only')

  await page.setViewportSize({ width: 1101, height: 800 })
  await page.goto('/settings')
  await expect(page.getByRole('complementary', { name: 'Settings sidebar' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Show settings sidebar' })).toHaveCount(0)
  await expectNoHorizontalOverflow(page)

  await page.setViewportSize({ width: 1099, height: 800 })
  await expect(page.getByRole('complementary', { name: 'Settings sidebar' })).toBeHidden()
  await expect(page.getByRole('button', { name: 'Show settings sidebar' })).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test('touch-mobile settings uses the workspace drawer and footer navigation closes it', async ({ page }) => {
  test.skip(!test.info().project.name.includes('touch-mobile'), 'touch-mobile project only')

  await page.goto('/settings')
  await expect(page.getByRole('button', { name: 'Show settings sidebar' })).toBeVisible()
  await page.getByRole('button', { name: 'Show settings sidebar' }).click()
  const sidebar = page.getByRole('dialog', { name: 'Settings sidebar' })
  await expect(sidebar).toBeVisible()
  await expect(sidebar.getByRole('button', { name: 'Back to workspace' })).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await sidebar.getByRole('button', { name: 'Hide settings sidebar' }).click()
  await expect(sidebar).toBeHidden()

  await page.goto('/')
  await page.getByRole('button', { name: 'Show workspace sidebar' }).click()
  const workspaceSidebar = page.getByRole('dialog', { name: 'Workspace sidebar' })
  await workspaceSidebar.getByRole('link', { name: 'Trash' }).click()
  await expect(page).toHaveURL(/\/trash$/)
  await expect(workspaceSidebar).toBeHidden()
})

test('narrow settings and workbench reflow without horizontal clipping', async ({
  page,
  seededWorkspace,
}) => {
  test.skip(page.viewportSize()?.width !== 390, 'narrow project only')

  await page.goto('/settings')
  await expect(page.getByRole('heading', { name: 'Appearance' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Show settings sidebar' })).toBeVisible()
  await expectNoHorizontalOverflow(page)

  await page.goto(`/documents/${seededWorkspace.documentId}`)
  await expect(page.getByRole('button', { name: 'Show workspace sidebar' })).toBeVisible()
  await expect(page.getByRole('heading', { name: seededWorkspace.documentTitle })).toBeVisible()
  await expectNoHorizontalOverflow(page)

  await page.getByRole('button', { name: 'Show workspace sidebar' }).click()
  await expect(page.getByRole('dialog', { name: 'Workspace sidebar' })).toBeVisible()
})

async function expectNoHorizontalOverflow(page: import('@playwright/test').Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow).toBeLessThanOrEqual(1)
}

function formatViolations(violations: Array<{ id: string; help: string; nodes: unknown[] }>) {
  return violations
    .map((violation) => `${violation.id}: ${violation.help} (${violation.nodes.length} nodes)`)
    .join('\n')
}

test('preview is the default editor mode and a chosen mode persists', async ({ page, seededWorkspace }) => {
  await page.goto(`/documents/${seededWorkspace.documentId}`)
  await expect(page.getByRole('radio', { name: 'preview' })).toBeChecked()

  await page.getByRole('radio', { name: 'edit' }).click()
  await expect(page.getByRole('radio', { name: 'edit' })).toBeChecked()
  await page.reload()
  await expect(page.getByRole('radio', { name: 'edit' })).toBeChecked()
})

test('Home uses workspace search to find and open a document', async ({ page, seededWorkspace }) => {
  await page.goto('/')
  await page.locator('body').press('/')
  const search = page.getByRole('searchbox', { name: 'Search documents', exact: true })
  await expect(search).toBeFocused()
  await search.fill(seededWorkspace.documentTitle)
  await page.locator('.search-result').getByRole('link', { name: seededWorkspace.documentTitle }).click()
  await expect(page.getByRole('heading', { name: seededWorkspace.documentTitle })).toBeVisible()
})

test('large search remains bounded and exposes the next result page', async ({ page, request }, testInfo) => {
  test.setTimeout(120_000)
  const token = `progressivesearch${randomUUID().slice(0, 8)}`
  const totalDocuments = 1005
  for (let start = 0; start < totalDocuments; start += 10) {
    const responses = await Promise.all(
      Array.from({ length: Math.min(10, totalDocuments - start) }, (_, offset) => {
        const index = start + offset
        return request.post('/api/v1/documents', {
          headers: { 'Idempotency-Key': randomUUID() },
          data: {
            title: `${token} result ${index}`,
            path: `${token}/${index}.md`,
            content: `# ${token} result ${index}\n\nBounded search fixture.`,
            content_type: 'text/markdown',
          },
        })
      }),
    )
    for (const response of responses) expect(response.ok(), await response.text()).toBeTruthy()
  }

  const documentsRequests: string[] = []
  const searchRequests: string[] = []
  page.on('request', (requestEvent) => {
    const url = new URL(requestEvent.url())
    if (url.pathname.endsWith('/documents')) documentsRequests.push(url.search)
    if (url.pathname.endsWith('/search') && url.searchParams.get('q') === token)
      searchRequests.push(url.search)
  })
  await page.goto('/')
  await expect(page.locator('.page h1')).toBeVisible()
  expect(documentsRequests.every((query) => query.includes('limit=200'))).toBeTruthy()

  await page.locator('body').press('/')
  const search = page.getByRole('searchbox', { name: 'Search documents', exact: true })
  await search.fill(token)
  const matchingResults = page.locator('.search-result').filter({ hasText: token })
  await expect(matchingResults).toHaveCount(25, { timeout: 15_000 })
  await expect(page.getByRole('status').filter({ hasText: 'Showing 25 results' })).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'Show more' })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('search-first-page.png'), fullPage: true })
  expect(searchRequests).toHaveLength(1)
  expect(searchRequests[0]).toContain('limit=25')
  expect(searchRequests[0]).toContain('offset=0')

  const showMore = page.getByRole('button', { name: 'Show more' })
  if (testInfo.project.name === 'chromium-touch-mobile') {
    await showMore.click()
  } else {
    await showMore.focus()
    await page.keyboard.press('Enter')
  }
  await expect(matchingResults).toHaveCount(50)
  await expect(page.getByRole('status').filter({ hasText: 'Showing 50 results' })).toHaveCount(1)
  await page.screenshot({ path: testInfo.outputPath('search-second-page.png'), fullPage: true })
  expect(searchRequests).toHaveLength(2)
  expect(searchRequests[1]).toContain('offset=25')

  if (testInfo.project.name === 'chromium-desktop') {
    const response = await request.get('/api/v1/search', {
      params: { q: token, sort: 'relevance', offset: 0, limit: 200 },
    })
    expect(response.ok()).toBeTruthy()
    // SAFETY: The search API returns document summaries with document_id fields.
    const firstMainPage = (await response.json()) as { document_id: string }[]
    await page.context().setOffline(true)
    await showMore.click()
    await expect(page.getByText('Sangam could not be reached')).toBeVisible()
    await expect(matchingResults).toHaveCount(50)
    await page.context().setOffline(false)
    await expect(matchingResults).toHaveCount(75)
    for (let count = 100; count <= 200; count += 25) {
      await showMore.click()
      await expect(matchingResults).toHaveCount(count)
    }
    const shown = await page
      .locator('.search-result a.file-link')
      .evaluateAll((links) =>
        links.map((link) =>
          new URL(link.getAttribute('href') ?? '', location.origin).pathname.split('/').pop(),
        ),
      )
    expect(shown).toEqual(firstMainPage.map((document) => document.document_id))
  }
})

test('search reports a dropped connection and recovers', async ({ page, seededWorkspace }) => {
  test.setTimeout(60_000)
  await page.goto('/')
  await page.locator('body').press('/')
  const search = page.getByRole('searchbox', { name: 'Search documents', exact: true })
  await search.fill(seededWorkspace.documentTitle)
  await expect(page.locator('.search-result').filter({ hasText: seededWorkspace.documentTitle })).toHaveCount(
    1,
  )
  await page.context().setOffline(true)
  await search.fill(`${seededWorkspace.documentTitle} offline`)
  await expect(page.getByText('Sangam could not be reached')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('No matching documents.')).toHaveCount(0)
  await page.context().setOffline(false)
  await expect(page.getByText('No matching documents.')).toBeVisible()
  await search.fill(seededWorkspace.documentTitle)
  await expect(page.locator('.search-result').filter({ hasText: seededWorkspace.documentTitle })).toHaveCount(
    1,
  )
})

test('internal link picker keeps documents beyond the first page', async ({
  page,
  request,
  seededWorkspace,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-desktop', 'link picker pagination uses desktop only')
  test.setTimeout(120_000)
  const suffix = randomUUID().slice(0, 8)
  const targetTitle = `Older link target ${suffix}`
  const targetResponse = await request.post('/api/v1/documents', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: {
      title: targetTitle,
      content: '# Link target',
      content_type: 'text/markdown',
    },
  })
  expect(targetResponse.ok(), await targetResponse.text()).toBeTruthy()
  for (let start = 0; start < 205; start += 10) {
    const responses = await Promise.all(
      Array.from({ length: Math.min(10, 205 - start) }, (_, offset) => {
        const index = start + offset
        return request.post('/api/v1/documents', {
          headers: { 'Idempotency-Key': randomUUID() },
          data: {
            title: `Newer link filler ${suffix} ${index}`,
            content: '# Link filler',
            content_type: 'text/markdown',
          },
        })
      }),
    )
    for (const response of responses) expect(response.ok(), await response.text()).toBeTruthy()
  }

  const documentRequests: string[] = []
  page.on('request', (requestEvent) => {
    const url = new URL(requestEvent.url())
    if (url.pathname.endsWith('/documents')) documentRequests.push(url.search)
  })
  await page.goto(`/documents/${seededWorkspace.documentId}`)
  await page.getByRole('radio', { name: 'edit' }).click()
  await expect(page.getByLabel('Link to a document')).toBeVisible()
  await page.getByLabel('Link to a document').focus()
  await expect(page.getByLabel('Link to a document').locator('option', { hasText: targetTitle })).toHaveCount(
    1,
  )
  await page.getByLabel('Link to a document').selectOption({ label: targetTitle })
  await page.getByRole('button', { name: 'Insert link' }).click()
  await expect(page.locator('.cm-content')).toContainText(`sangam://document/`)
  expect(documentRequests.some((query) => query.includes('offset=200'))).toBeTruthy()
})

test('slash focuses workspace search from anywhere', async ({ page }) => {
  await page.goto('/')
  await page.locator('body').press('/')
  const sidebarSearch = page.getByRole('searchbox', { name: 'Search documents', exact: true })
  await expect(sidebarSearch).toBeVisible()
  await expect(sidebarSearch).toBeFocused()
})
