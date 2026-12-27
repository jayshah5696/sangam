import AxeBuilder from '@axe-core/playwright'
import { randomUUID } from 'node:crypto'
import type { Page, TestInfo } from '@playwright/test'
import { z } from 'zod'

import { expect, openIfClosed, test as base } from './fixtures'

const documentIdentity = z.object({ document_id: z.string() })
const htmlPolicy = z.object({ enabled: z.boolean(), version: z.number().int() })
const test = base.extend<{ interactivePreviewTitle: string }>({
  interactivePreviewTitle: async ({ request }, runFixture) => {
    const response = await request.get('/api/v1/settings/html-javascript')
    expect(response.ok(), await response.text()).toBeTruthy()
    const original = htmlPolicy.parse(await response.json())
    if (!original.enabled) {
      const changed = await request.put('/api/v1/settings/html-javascript', {
        data: { enabled: true, expected_version: original.version },
      })
      expect(changed.ok(), await changed.text()).toBeTruthy()
    }
    try {
      await runFixture('Interactive HTML preview')
    } finally {
      if (!original.enabled) {
        const current = htmlPolicy.parse(await (await request.get('/api/v1/settings/html-javascript')).json())
        const restored = await request.put('/api/v1/settings/html-javascript', {
          data: { enabled: original.enabled, expected_version: current.version },
        })
        expect(restored.ok(), await restored.text()).toBeTruthy()
      }
    }
  },
})
const article = `<!doctype html><html><head><style>
  body { margin: 0; padding: 32px; background: #f7f5ef; color: #23382e; font: 16px/1.7 system-ui; }
  h1 { font-size: 30px; line-height: 1.2; } h2 { font-size: 20px; }
  section { border-top: 1px solid #c7d1c9; padding: 16px 0; }
</style></head><body><script>document.body.dataset.scripted = 'true'</script><h1>Workspace field notes</h1><p>A practical guide to keeping drafts and sources together.</p>
${Array.from({ length: 12 }, (_, index) => `<section><h2>Note ${index + 1}</h2><p>Keep the draft readable and record the sources behind each decision. Review changes before publishing and retain the original evidence.</p></section>`).join('')}
</body></html>`

async function revealSidebar(page: Page) {
  await openIfClosed(
    page.getByRole('button', { name: /^Show (workspace|settings) sidebar$/ }),
    page.getByRole('link', { name: 'Sangam', exact: true }),
  )
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: 'disabled', scale: 'css' })
}

async function expectNoHorizontalOverflow(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(1)
}

test('link completion loads on demand and matches document paths', async ({
  page,
  request,
  seededWorkspace,
}, testInfo) => {
  const suffix = randomUUID().slice(0, 8)
  const targetTitle = `Completion target ${suffix}`
  const targetPath = `e2e/pathonly-${suffix}.md`
  const response = await request.post('/api/v1/documents', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { title: targetTitle, path: targetPath, content: '# Target', content_type: 'text/markdown' },
  })
  expect(response.ok(), await response.text()).toBeTruthy()
  const target = documentIdentity.parse(await response.json())
  await page.goto(`/documents/${seededWorkspace.documentId}`)
  await page.getByRole('radio', { name: 'Edit', exact: true }).click()
  await page.waitForLoadState('networkidle')

  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const searches: string[] = []
  await page.route('**/api/v1/documents?*', async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('name')?.includes(`pathonly-${suffix}`)) {
      searches.push(url.search)
      await gate
    }
    await route.continue()
  })
  const editor = page.locator('.cm-content')
  await editor.click()
  await page.keyboard.type(` [[pathonly-${suffix}`)
  await expect(page.getByText('Searching documents', { exact: true })).toBeVisible()
  release()
  const suggestion = page.locator('.cm-tooltip-autocomplete li').filter({ hasText: targetTitle })
  await expect(suggestion).toBeVisible()
  if (testInfo.project.use.hasTouch) await suggestion.click()
  else {
    await page.waitForTimeout(150)
    await page.keyboard.press('Enter')
  }
  await expect(editor).toContainText(`sangam://document/${target.document_id}`)
  expect(searches).toHaveLength(1)
  expect(new URLSearchParams(searches[0]).get('limit')).toBe('25')
})

test('empty link completion shows recent documents without loading the full list', async ({
  page,
  request,
  seededWorkspace,
}) => {
  const title = `Recent link target ${randomUUID().slice(0, 8)}`
  const response = await request.post('/api/v1/documents', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { title, content: '# Target', content_type: 'text/markdown' },
  })
  expect(response.ok(), await response.text()).toBeTruthy()
  await page.goto(`/documents/${seededWorkspace.documentId}`)
  await page.getByRole('radio', { name: 'Edit', exact: true }).click()
  await page.waitForLoadState('networkidle')
  const requests: string[] = []
  page.on('request', (entry) => {
    const url = new URL(entry.url())
    if (url.pathname === '/api/v1/documents') requests.push(url.search)
  })
  await page.locator('.cm-content').click()
  await page.keyboard.type(' [[')
  await expect(page.locator('.cm-tooltip-autocomplete li').filter({ hasText: title })).toBeVisible()
  expect(requests).toEqual(['?limit=25'])
})

test('link completion uses the full list if it arrives during a name search', async ({
  page,
  request,
  seededWorkspace,
}) => {
  const suffix = randomUUID().slice(0, 8)
  const title = `Cached target ${suffix}`
  const response = await request.post('/api/v1/documents', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { title, content: '# Target', content_type: 'text/markdown' },
  })
  expect(response.ok(), await response.text()).toBeTruthy()
  await page.goto(`/documents/${seededWorkspace.documentId}`)
  await page.getByRole('radio', { name: 'Edit', exact: true }).click()
  await page.waitForLoadState('networkidle')
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/v1/documents?*', async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('limit') === '25') await gate
    await route.continue()
  })
  await page.locator('.cm-content').click()
  await page.keyboard.type(` [[${title}`)
  await expect(page.getByText('Searching documents', { exact: true })).toBeVisible()
  await page.getByLabel('Link to a document').hover()
  await expect(page.locator('.cm-tooltip-autocomplete li').filter({ hasText: title })).toBeVisible()
  release()
})

test('link completion reports offline and server errors and recovers on typing', async ({
  page,
  seededWorkspace,
}) => {
  await page.goto(`/documents/${seededWorkspace.documentId}`)
  await page.getByRole('radio', { name: 'Edit', exact: true }).click()
  await page.waitForLoadState('networkidle')
  let mode: 'offline' | 'error' | 'online' = 'offline'
  await page.route('**/api/v1/documents?*', async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('limit') !== '25') return route.continue()
    if (mode === 'offline') await route.abort('internetdisconnected')
    else if (mode === 'error') await route.fulfill({ status: 503, body: 'unavailable' })
    else await route.continue()
  })
  await page.locator('.cm-content').click()
  await page.keyboard.type(' [[no-such-document')
  await expect(page.getByText('Sangam could not be reached. Type to try again.')).toBeVisible()
  mode = 'error'
  await page.keyboard.type('x')
  await expect(page.getByText('Documents could not be searched. Type to try again.')).toBeVisible()
  mode = 'online'
  await page.keyboard.type('y')
  await expect(page.getByText('Documents could not be searched. Type to try again.')).toHaveCount(0)
  await expect(page.getByText('Searching documents', { exact: true })).toHaveCount(0)
})

test('link picker reports a failed document list and retries', async ({ page, request, seededWorkspace }) => {
  const title = `Retry target ${randomUUID().slice(0, 8)}`
  const response = await request.post('/api/v1/documents', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { title, content: '# Target', content_type: 'text/markdown' },
  })
  expect(response.ok(), await response.text()).toBeTruthy()
  await page.goto(`/documents/${seededWorkspace.documentId}`)
  await page.getByRole('radio', { name: 'Edit', exact: true }).click()
  await page.waitForLoadState('networkidle')
  let fail = true
  await page.route('**/api/v1/documents?*', async (route) => {
    if (fail) await route.fulfill({ status: 503, body: 'offline' })
    else await route.continue()
  })
  const picker = page.getByLabel('Link to a document')
  await picker.focus()
  await expect(page.getByRole('alert').filter({ hasText: 'Documents could not be loaded' })).toBeVisible()
  fail = false
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Documents could not be loaded' })).toHaveCount(0)
  await picker.focus()
  await expect(picker.locator('option', { hasText: title })).toHaveCount(1)
})

test('composing Enter keeps document titles in the editor', async ({ page, seededWorkspace, request }) => {
  const url = `/documents/${seededWorkspace.documentId}`
  await page.goto(url)
  const title = page.getByRole('textbox', { name: 'Document title' })
  await title.fill('日本語の文書')
  for (const event of [{ isComposing: true }, { isComposing: false, keyCode: 229 }]) {
    await title.dispatchEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...event })
    await expect(title).toBeFocused()
  }
  await title.press('Enter')
  await expect(title).not.toBeFocused()
  await expect
    .poll(async () => {
      const response = await request.get(`/api/v1${url}`)
      return z.object({ title: z.string() }).parse(await response.json()).title
    })
    .toBe('日本語の文書')
})

test('Escape closes a menu inside the inspector before closing the sheet', async ({
  page,
  seededWorkspace,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/documents/${seededWorkspace.documentId}`)
  const opener = page.getByRole('button', { name: 'Open document inspector' })
  await opener.click()
  const sheet = page.getByRole('dialog', { name: 'Document inspector' })
  const trigger = sheet.getByRole('button', { name: 'Workspace layouts' })
  await trigger.click()
  const menu = sheet.getByRole('menu', { name: 'Workspace layouts' })
  await expect(menu.getByRole('menuitem').first()).toBeFocused()
  await expectNoHorizontalOverflow(page)
  await capture(page, testInfo, 'inspector-menu')
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(sheet).toBeVisible()
  await expect(trigger).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(opener).toBeFocused()
})

test('brand and tree counts keep visible labels in accessible names', async ({ page, request }, testInfo) => {
  const folder = `Counted notes ${randomUUID().slice(0, 6)}`
  const createdFolder = await request.post('/api/v1/folders', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { path: folder },
  })
  expect(createdFolder.ok(), await createdFolder.text()).toBeTruthy()
  for (const index of [1, 2]) {
    const response = await request.post('/api/v1/documents', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { title: `Counted note ${index}`, content: '# Counted note', path: `${folder}/${index}.md` },
    })
    expect(response.ok(), await response.text()).toBeTruthy()
  }
  const draft = await request.post('/api/v1/documents', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { title: `Counted draft ${randomUUID()}`, content: '# Draft' },
  })
  expect(draft.ok(), await draft.text()).toBeTruthy()

  await page.goto('/')
  await revealSidebar(page)
  await expect(page.getByRole('link', { name: 'Sangam', exact: true })).toBeVisible()
  const tree = page.locator('.sangam-file-tree')
  const row = tree.getByRole('treeitem', { name: folder })
  const drafts = tree.getByRole('treeitem', { name: /^Drafts\b/ })
  await expect(drafts).toBeVisible()
  if ((await drafts.getAttribute('aria-expanded')) === 'true') await drafts.click()
  await expect(row).toBeVisible()
  const checkNames = async () => {
    await expect(row).toHaveAccessibleName(folder)
    await expect(drafts).toHaveAccessibleName('Drafts')
    await expect
      .poll(() => row.evaluate(() => document.getAnimations().length), 'the sidebar has finished opening')
      .toBe(0)
    const results = await new AxeBuilder({ page }).withRules(['label-content-name-mismatch']).analyze()
    expect(results.violations).toEqual([])
    await expectNoHorizontalOverflow(page)
  }
  await checkNames()
  await row.click()
  await row.click()
  await checkNames()
  await capture(page, testInfo, 'accessible-counts-workspace')

  const added = await request.post('/api/v1/documents', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { title: 'Another counted note', content: '# Another note', path: `${folder}/3.md` },
  })
  expect(added.ok(), await added.text()).toBeTruthy()
  await page.reload()
  await revealSidebar(page)
  await checkNames()

  if (testInfo.project.name === 'chromium-desktop') {
    for (const width of [1101, 1099, 320]) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/')
      await revealSidebar(page)
      await checkNames()
      await capture(page, testInfo, `accessible-counts-${width}`)
    }
    await page.setViewportSize({ width: 1440, height: 900 })
  }

  await page.goto('/settings')
  await revealSidebar(page)
  await expect(page.getByRole('link', { name: 'Sangam', exact: true })).toBeVisible()
  const settingsResults = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(settingsResults.violations).toEqual([])
  await capture(page, testInfo, 'accessible-brand-settings')
})

test('long tree names end in one line and Tab reaches a scrolled tree', async ({
  page,
  request,
}, testInfo) => {
  const suffix = randomUUID().slice(0, 6)
  const folder = `Long folder ${suffix} with a name that cannot fit inside the workspace sidebar`
  const filename = `Long note ${suffix} with a name that cannot fit inside the workspace sidebar.md`
  const createdFolder = await request.post('/api/v1/folders', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { path: folder },
  })
  expect(createdFolder.ok(), await createdFolder.text()).toBeTruthy()
  const create = async (title: string, path: string) => {
    const response = await request.post('/api/v1/documents', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { title, path, content: `# ${title}` },
    })
    expect(response.ok(), await response.text()).toBeTruthy()
    return documentIdentity.parse(await response.json())
  }
  const selected = await create('Selected long note', `${folder}/${filename}`)
  for (let index = 0; index < 60; index += 1) {
    await create(`Filler ${index}`, `${folder}/filler-${suffix}-${index}.md`)
  }

  await page.goto(`/documents/${selected.document_id}`)
  await revealSidebar(page)
  const tree = page.locator('.sangam-file-tree')
  const row = tree.getByRole('treeitem', { name: filename, exact: true })
  const folderRow = tree.getByRole('treeitem', { name: folder, exact: true })
  await expect(row).toBeInViewport()
  const unusedWidth = await row.evaluate((element) => {
    const options = element.querySelector('.file-tree-options')!.getBoundingClientRect()
    const edge = options.width ? options.left : element.getBoundingClientRect().right
    return edge - element.querySelector('.file-tree-name')!.getBoundingClientRect().right
  })
  expect(unusedWidth).toBeLessThanOrEqual(8)
  const sort = page.getByRole('button', { name: /^Sort:/ })
  const expectTabToReachTree = async () => {
    await sort.focus()
    await page.keyboard.press('Tab')
    await expect(tree.locator('[role="treeitem"]:focus')).toBeInViewport()
  }
  await expect(folderRow).toHaveCount(0)
  await expectTabToReachTree()

  await tree.evaluate((element) => element.scrollTo(0, element.scrollHeight))
  await row.focus()
  await tree.evaluate((element) => element.scrollTo(0, 0))
  await expect(folderRow).toBeInViewport()
  await expect(row).not.toBeInViewport()
  await expectTabToReachTree()

  await tree.evaluate((element) => element.scrollTo(0, 0))
  const layout = await folderRow.evaluate((element) => {
    const name = element.querySelector('.file-tree-name')!
    const walker = document.createTreeWalker(name, NodeFilter.SHOW_TEXT)
    const characters: DOMRect[] = []
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      for (let index = 0; index < text.textContent!.length; index += 1) {
        const range = document.createRange()
        range.setStart(text, index)
        range.setEnd(text, index + 1)
        characters.push(range.getBoundingClientRect())
      }
    }
    const box = name.getBoundingClientRect()
    return {
      overflow: getComputedStyle(name).textOverflow,
      startVisible: characters[0]!.left >= box.left - 1,
      direction: getComputedStyle(name).direction,
      clipped: name.scrollWidth > name.clientWidth,
      lines: new Set(characters.map((rect) => Math.round(rect.top))).size,
    }
  })
  expect(layout).toMatchObject({
    overflow: 'ellipsis',
    direction: 'ltr',
    startVisible: true,
    clipped: true,
    lines: 1,
  })
  await capture(page, testInfo, 'long-tree-names')

  await folderRow.focus()
  await folderRow.press('F2')
  const rename = tree.getByRole('textbox')
  await expect(rename).toBeFocused()
  await expect(rename).toHaveValue(folder)
  await expect(rename).toBeInViewport({ ratio: 0.9 })
  expect((await rename.boundingBox())!.width).toBeGreaterThan(100)
  await rename.press('Escape')
  await expect(rename).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
})

test('HTML preview keeps collapsed source text compact and expanded text scrollable', async ({
  page,
  request,
  interactivePreviewTitle,
}, testInfo) => {
  const response = await request.post('/api/v1/documents', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { title: 'Workspace field notes', content: article, content_type: 'text/html' },
  })
  expect(response.ok(), await response.text()).toBeTruthy()
  const document = documentIdentity.parse(await response.json())
  await page.goto(`/documents/${document.document_id}`)
  const surface = page.locator('.editing-surface')
  const preview = surface.locator('.html-preview')
  const sourceText = surface.locator('.html-source-text')
  const summary = sourceText.locator('summary')
  await expect(preview).toBeVisible()
  await expect(preview).toHaveAttribute('title', interactivePreviewTitle)
  await expect(
    page.frameLocator('.html-preview').getByRole('heading', { name: 'Workspace field notes', exact: true }),
  ).toBeVisible()
  await expect(page.frameLocator('.html-preview').locator('body')).toHaveAttribute('data-scripted', 'true')
  await expect(sourceText).not.toHaveAttribute('open', '')
  await capture(page, testInfo, 'html-preview-collapsed')

  const collapsed = await sourceText.evaluate((element) => {
    const style = getComputedStyle(element)
    return {
      height: element.getBoundingClientRect().height,
      naturalHeight:
        element.querySelector('summary')!.getBoundingClientRect().height +
        Number.parseFloat(style.paddingTop) +
        Number.parseFloat(style.paddingBottom),
    }
  })
  expect(collapsed.height).toBeLessThanOrEqual(collapsed.naturalHeight + 2)
  expect((await preview.boundingBox())!.height).toBeGreaterThan((await surface.boundingBox())!.height * 0.7)

  await summary.click()
  await expect(sourceText).toHaveAttribute('open', '')
  await capture(page, testInfo, 'html-preview-expanded')
  expect((await preview.boundingBox())!.height).toBeGreaterThan((await surface.boundingBox())!.height * 0.5)
  expect(await sourceText.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeGreaterThan(
    0,
  )
  await sourceText.evaluate((element) => {
    element.scrollTop = element.scrollHeight
  })
  await expect(sourceText.locator('p').last()).toBeInViewport()
  await sourceText.evaluate((element) => {
    element.scrollTop = 0
  })
  await summary.click()
  await expect(sourceText).not.toHaveAttribute('open', '')
  await expectNoHorizontalOverflow(page)

  if (page.viewportSize()!.width > 900) {
    await page.getByRole('radio', { name: 'Split', exact: true }).click()
    await expect(surface.locator('.cm-editor')).toBeVisible()
    const editorBox = (await surface.locator('.editor').boundingBox())!
    const previewBox = (await preview.boundingBox())!
    expect(previewBox.y).toBeCloseTo(editorBox.y, 0)
    expect(previewBox.height).toBeCloseTo(editorBox.height, 0)
    const sourceBox = (await sourceText.boundingBox())!
    expect(sourceBox.y).toBeGreaterThanOrEqual(previewBox.y + previewBox.height - 1)
    expect(sourceBox.width).toBeCloseTo((await surface.boundingBox())!.width, 0)
    await capture(page, testInfo, 'html-split-collapsed')
    await page.getByRole('radio', { name: 'Preview', exact: true }).click()
    await expect(surface.locator('.cm-editor')).toHaveCount(0)
  }

  const sizes =
    testInfo.project.name === 'chromium-desktop'
      ? [
          { width: 901, height: 900 },
          { width: 899, height: 900 },
          { width: 320, height: 568 },
          { width: 844, height: 390 },
        ]
      : [{ width: 844, height: 390 }]
  for (const size of sizes) {
    await page.setViewportSize(size)
    await expect(preview).toBeVisible()
    await expect
      .poll(async () => {
        const box = (await sourceText.boundingBox())!
        return box.y + box.height
      })
      .toBeLessThanOrEqual(size.height + 1)
    const textBox = (await sourceText.boundingBox())!
    const frameBox = (await preview.boundingBox())!
    expect(textBox.y).toBeGreaterThanOrEqual(frameBox.y + frameBox.height - 1)
    expect(textBox.y + textBox.height).toBeLessThanOrEqual(size.height + 1)
    await expectNoHorizontalOverflow(page)
  }
})

test('Files has one search entry and Search returns cleanly to Files', async ({ page }, testInfo) => {
  await page.goto('/')
  await revealSidebar(page)
  await expect(page.getByRole('tab', { name: 'Files', exact: true })).toHaveAttribute('aria-selected', 'true')
  await capture(page, testInfo, 'sidebar-files')
  await expect(page.getByRole('button', { name: 'Search workspace', exact: true })).toHaveCount(0)
  await page.getByRole('tab', { name: 'Search', exact: true }).click()
  await expect(page.getByRole('searchbox', { name: 'Search documents', exact: true })).toBeFocused()
  await page.getByRole('tab', { name: 'Files', exact: true }).click()
  await expect(page.getByRole('button', { name: 'New document in workspace', exact: true })).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

for (const destination of [
  { route: '/reconciliation', action: 'External file changes', heading: 'External file changes' },
  { route: '/backups', action: 'Backups', heading: 'Backups' },
  { route: '/karakeep', action: 'Karakeep imports', heading: 'Karakeep imports' },
]) {
  test(`Operations keeps Settings navigation on ${destination.route} and returns to the workspace`, async ({
    page,
  }, testInfo) => {
    await page.goto('/publications')
    await revealSidebar(page)
    await page.getByRole('link', { name: 'Settings', exact: true }).click()
    await revealSidebar(page)
    const settingsNav = page.getByRole('navigation', { name: 'Settings pages' })
    await settingsNav.getByRole('button', { name: /^System/ }).click()
    const action = page.getByRole('link', { name: destination.action, exact: true })
    if (destination.route === '/karakeep' && !(await action.isVisible())) await page.goto(destination.route)
    else await action.click()
    await expect(page.getByRole('heading', { name: destination.heading, exact: true })).toBeVisible()
    await revealSidebar(page)
    await capture(page, testInfo, `operations-${destination.route.slice(1)}`)
    await expect(settingsNav).toBeVisible()
    await expect(settingsNav.getByRole('button', { name: /^System/ })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('tab', { name: 'Files', exact: true })).toHaveCount(0)
    await expectNoHorizontalOverflow(page)
    await page.reload()
    await revealSidebar(page)
    await expect(settingsNav.getByRole('button', { name: /^System/ })).toHaveAttribute('aria-current', 'page')
    await page.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    await expect(page).toHaveURL(/\/publications$/)
    await page.goto(destination.route)
    await page.locator('body').press('Escape')
    await expect(page).toHaveURL(/\/publications$/)
  })
}

test('Operations rail stays correct on both sides of the sidebar breakpoint', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-desktop', 'fine-pointer breakpoint coverage')
  for (const width of [1101, 1099, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/backups')
    await revealSidebar(page)
    await expect(page.getByRole('navigation', { name: 'Settings pages' })).toBeVisible()
    await expect(page.getByRole('button', { name: /^System/ })).toHaveAttribute('aria-current', 'page')
    await expectNoHorizontalOverflow(page)
  }
})

test('mobile treats split workbench as single surface switcher with companion bar (Issue 312)', async ({
  page,
  request,
  seededWorkspace,
}, testInfo) => {
  test.skip(page.viewportSize()?.width !== 390, 'narrow workbench')

  const sourcePath = `sources/findings-${randomUUID().slice(0, 8)}.md`
  const sourceResponse = await request.post('/api/v1/documents', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: {
      title: 'Research Source Note',
      content: '# Research Findings\n\nDirect evidence from the initial interview.',
      content_type: 'text/markdown',
      path: sourcePath,
    },
  })
  expect(sourceResponse.ok(), await sourceResponse.text()).toBeTruthy()
  // SAFETY: POST /api/v1/documents returns document entity containing document_id
  const sourceData = (await sourceResponse.json()) as { document_id: string }

  await page.addInitScript(
    ({ draftId, sourceId }) => {
      localStorage.setItem(
        'sangam.workbench.v1',
        JSON.stringify({
          schemaVersion: 1,
          activeGroupId: 'group-1',
          root: {
            kind: 'split',
            id: 'split-root',
            direction: 'horizontal',
            ratio: 50,
            first: {
              kind: 'group',
              id: 'group-1',
              activeTabId: draftId,
              tabs: [{ documentId: draftId, title: 'Crisp workspace', pinned: false }],
            },
            second: {
              kind: 'group',
              id: 'group-2',
              activeTabId: sourceId,
              tabs: [{ documentId: sourceId, title: 'Research Source Note', pinned: false }],
            },
          },
        }),
      )
    },
    { draftId: seededWorkspace.documentId, sourceId: sourceData.document_id },
  )

  await page.goto(`/documents/${seededWorkspace.documentId}`)

  await page.evaluate(() => {
    document.querySelector('.mobile-surface-switcher')?.setAttribute('style', 'display: none !important')
    document.querySelector('.mobile-companion-bar')?.setAttribute('style', 'display: none !important')
  })
  await capture(page, testInfo, 'mobile-312-simulated-controls-hidden')
  await page.evaluate(() => {
    document.querySelector('.mobile-surface-switcher')?.removeAttribute('style')
    document.querySelector('.mobile-companion-bar')?.removeAttribute('style')
  })

  const switcher = page.getByRole('tablist', { name: 'Working surfaces' })
  await expect(switcher).toBeVisible()

  const tabs = switcher.getByRole('tab')
  await expect(tabs).toHaveCount(2)
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true')
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'false')
  await expect(tabs.nth(1)).toHaveAttribute('tabindex', '-1')

  const companionBar = page.getByRole('region', { name: 'Switch document' })
  await expect(companionBar).toBeVisible()
  const companionButton = companionBar.getByRole('button')
  await expect(companionButton).toContainText('Switch to source')

  await capture(page, testInfo, 'mobile-312-after-draft')

  await tabs.nth(0).press('ArrowRight')
  await expect(page).toHaveURL(new RegExp(`/documents/${sourceData.document_id}`))
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
  await expect(tabs.nth(1)).toBeFocused()
  await expect(page.getByRole('tabpanel', { name: /Research Source Note/ })).toBeVisible()
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'false')

  await expect(companionBar.getByRole('button')).toContainText('Switch to draft')

  await capture(page, testInfo, 'mobile-312-after-source')

  await companionBar.getByRole('button').click()
  await expect(page).toHaveURL(new RegExp(`/documents/${seededWorkspace.documentId}`))
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true')
})

test('mobile screen polish: left sidebar, right inspector sheet, chat, and settings (Issue 312)', async ({
  page,
  seededWorkspace,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-touch-mobile', 'touch-mobile validation')

  await page.goto(`/documents/${seededWorkspace.documentId}`)
  const revealButton = page.getByRole('button', { name: 'Show workspace sidebar' })
  await expect(revealButton).toBeVisible()
  const revealBox = await revealButton.boundingBox()
  expect(revealBox).not.toBeNull()
  expect(revealBox!.width).toBeGreaterThanOrEqual(44)
  expect(revealBox!.height).toBeGreaterThanOrEqual(44)

  await revealButton.click()
  const sidebar = page.getByRole('dialog', { name: 'Workspace sidebar' })
  await expect(sidebar).toBeVisible()
  await capture(page, testInfo, 'mobile-left-sidebar')

  await sidebar.getByRole('button', { name: 'Hide workspace sidebar' }).click()
  await expect(sidebar).not.toBeVisible()

  const inspectorToggle = page.getByRole('button', { name: 'Open document inspector' })
  await expect(inspectorToggle).toBeVisible()
  await inspectorToggle.click()

  const inspector = page.getByRole('dialog', { name: 'Document inspector' })
  await expect(inspector).toBeVisible()
  const inspectorTablist = inspector.getByRole('tablist', { name: 'Document inspector' })
  await expect(inspectorTablist).toBeVisible()
  const inspectorTabs = inspectorTablist.getByRole('tab')
  await expect(inspectorTabs).toHaveCount(6)

  const firstTabBox = await inspectorTabs.nth(0).boundingBox()
  expect(firstTabBox).not.toBeNull()
  expect(firstTabBox!.height).toBeGreaterThanOrEqual(44)

  await capture(page, testInfo, 'mobile-right-inspector')

  await inspector.getByRole('button', { name: 'Collapse document inspector' }).click()
  await expect(inspector).not.toBeVisible()

  await page.goto('/chat')
  const chatHeader = page.locator('.workspace-chat-header')
  await expect(chatHeader).toBeVisible()
  await expect(chatHeader.getByRole('heading', { name: 'Chat' })).toBeVisible()
  await capture(page, testInfo, 'mobile-chat')

  await page.goto('/settings')
  const revealSettingsSidebar = page.getByRole('button', { name: 'Show settings sidebar' })
  await expect(revealSettingsSidebar).toBeVisible()
  await revealSettingsSidebar.click()

  const settingsSidebar = page.getByRole('dialog', { name: 'Settings sidebar' })
  await expect(settingsSidebar).toBeVisible()

  await settingsSidebar.getByRole('button', { name: /^AI$/ }).click()
  await expect(page).toHaveURL(/category=models/)
  await expect(page.getByRole('heading', { level: 1, name: 'AI' })).toBeVisible()

  await capture(page, testInfo, 'mobile-settings')
})
