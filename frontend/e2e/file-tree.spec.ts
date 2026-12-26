import AxeBuilder from '@axe-core/playwright'
import { randomUUID } from 'node:crypto'
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { z } from 'zod'

import { expect, test } from './fixtures'

const createdDocument = z.object({ document_id: z.string(), path: z.string().nullable() })

/** Two neighbouring folders: one with three notes, then one with only the requested filler. */
async function seed(request: APIRequestContext, filler = 0) {
  const suffix = randomUUID().slice(0, 7)
  const source = `tree-${suffix}-a`
  const target = `tree-${suffix}-b`
  const post = async (url: string, data: Record<string, string>) => {
    const response = await request.post(url, { headers: { 'Idempotency-Key': randomUUID() }, data })
    expect(response.ok(), await response.text()).toBeTruthy()
    return response
  }
  for (const path of [source, target]) await post('/api/v1/folders', { path })
  const names = [1, 2, 3].map((index) => `note-${index}-${suffix}.md`)
  const ids: string[] = []
  for (const name of names) {
    const response = await post('/api/v1/documents', {
      title: name,
      content: '# Note',
      path: `${source}/${name}`,
    })
    ids.push(createdDocument.parse(await response.json()).document_id)
  }
  for (let index = 0; index < filler; index += 1)
    await post('/api/v1/documents', { title: 'Filler', content: '# F', path: `${target}/filler-${index}.md` })
  const pathOf = async (id: string) =>
    createdDocument.parse(await (await request.get(`/api/v1/documents/${id}`)).json()).path
  return { source, target, names, ids, pathOf }
}

async function openTree(page: Page, documentId: string) {
  await page.addInitScript(() => localStorage.setItem('sangam.explorer.sort.v1', 'name-asc'))
  await page.goto(`/documents/${documentId}`)
  const files = page.locator('#workspace-tab-files')
  const reveal = page.getByRole('button', { name: 'Show workspace sidebar' })
  await expect(files.or(reveal)).toBeVisible()
  if (await reveal.isVisible()) await reveal.click()
  await files.click()
  const tree = page.getByRole('tree', { name: 'Files' })
  await expect(tree).toBeVisible()
  return tree
}

/** Scrolls until a row is drawn, then puts it at the top. Rows far from the viewport are not in the page. */
async function scrollToRow(tree: Locator, name: string) {
  await tree.evaluate((element) => element.scrollTo(0, 0))
  await expect(async () => {
    if (!(await item(tree, name).count()))
      await tree.evaluate((element) => element.scrollBy(0, element.clientHeight / 2))
    expect(await item(tree, name).count()).toBe(1)
  }).toPass({ intervals: [50] })
  await item(tree, name).evaluate((element) => element.scrollIntoView({ block: 'start' }))
}

const item = (tree: Locator, name: string) => tree.getByRole('treeitem', { name: new RegExp(`^${name}`) })

test('a scrolled tree keeps a Tab stop, and arrow keys, collapse and Escape work', async ({
  page,
  request,
}, testInfo) => {
  test.skip(testInfo.project.name.startsWith('webkit'), 'iPhone has no Tab key')
  const { source, names, ids } = await seed(request, 60)
  const tree = await openTree(page, ids[0]!)
  await tree.evaluate((element) => element.scrollTo(0, element.scrollHeight))
  await page.getByRole('button', { name: /^Sort:/ }).focus()
  await page.keyboard.press('Tab')
  await expect(tree.locator('[role="treeitem"]:focus')).toBeInViewport()

  await scrollToRow(tree, source)
  await item(tree, source).focus()
  await page.keyboard.press('ArrowLeft')
  await expect(item(tree, source)).toHaveAttribute('aria-expanded', 'false')
  await expect(item(tree, names[0]!)).toHaveCount(0)
  await openTree(page, ids[0]!)
  await scrollToRow(tree, source)
  await expect(item(tree, source)).toHaveAttribute('aria-expanded', 'false')
  await item(tree, source).focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect(tree.locator('[role="treeitem"]:focus')).toHaveAttribute('aria-level', '2')

  await page.keyboard.press('F2')
  await tree.getByRole('textbox').fill('discarded')
  await page.keyboard.press('Escape')
  await expect(tree.getByRole('textbox')).toHaveCount(0)
  await expect(tree.locator('[role="treeitem"]:focus')).toHaveAttribute('aria-level', '2')

  await page.keyboard.press('End')
  await expect(tree.locator('[role="treeitem"]:focus')).toBeInViewport()
  await page.keyboard.press('Home')
  await expect(tree.locator('[role="treeitem"]:focus')).toBeInViewport()
})

test('the tree has no WCAG violations in light and dark themes', async ({ page, request }) => {
  const { names, ids } = await seed(request)
  const tree = await openTree(page, ids[0]!)
  const check = async () => {
    const results = await new AxeBuilder({ page })
      .include('.sangam-file-tree')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze()
    expect(results.violations).toEqual([])
  }
  for (const theme of ['midnight', 'cobalt-light']) {
    await page.evaluate((name) => (document.documentElement.dataset.theme = name), theme)
    await check()
    await item(tree, names[0]!).focus()
    await page.keyboard.press('F2')
    await expect(tree.getByRole('textbox')).toBeFocused()
    await check()
    await page.keyboard.press('Escape')
    await expect(tree.getByRole('textbox')).toHaveCount(0)
  }
})

test('a mouse drag moves the whole selection, and Escape cancels a drag', async ({
  page,
  request,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-desktop', 'fine-pointer drag')
  const { source, target, names, ids, pathOf } = await seed(request)
  const tree = await openTree(page, ids[0]!)
  await scrollToRow(tree, source)
  await item(tree, names[1]!).click({ modifiers: ['ControlOrMeta'] })
  const drag = async () => {
    await item(tree, target).scrollIntoViewIfNeeded()
    const from = (await item(tree, names[0]!).boundingBox())!
    const to = (await item(tree, target).boundingBox())!
    await page.mouse.move(from.x + 80, from.y + 12)
    await page.mouse.down()
    await page.mouse.move(from.x + 80, from.y + 20, { steps: 3 })
    await page.mouse.move(to.x + 80, to.y + 12, { steps: 6 })
    await expect(item(tree, target)).toHaveAttribute('data-drop', 'true')
  }
  await drag()
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(page.locator('.file-tree-ghost')).toHaveCount(0)
  await expect(page.getByLabel('Selected item actions')).toContainText('2 selected')
  expect(await pathOf(ids[0]!)).not.toContain(target)

  await drag()
  await page.mouse.up()
  await expect.poll(() => pathOf(ids[0]!)).toBe(`${target}/${names[0]}`)
  await expect.poll(() => pathOf(ids[1]!)).toBe(`${target}/${names[1]}`)
  await expect(page.getByLabel('Selected item actions')).toContainText('2 selected')
})

test('a drag opens other folders only, rejects a subfolder, and reaches the root of a full tree', async ({
  page,
  request,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-desktop', 'fine-pointer drag')
  const { source, target, names, ids, pathOf } = await seed(request, 60)
  const inner = `inner-${source}`
  const created = await request.post('/api/v1/folders', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { path: `${source}/${inner}` },
  })
  expect(created.ok(), await created.text()).toBeTruthy()
  const tree = await openTree(page, ids[0]!)
  const press = async (name: string) => {
    const box = (await item(tree, name).boundingBox())!
    await page.mouse.move(box.x + 80, box.y + 12)
    await page.mouse.down()
    await page.mouse.move(box.x + 95, box.y + 12, { steps: 3 })
    await expect(page.locator('.file-tree-ghost')).toBeVisible()
  }
  const over = async (name: string) => {
    const box = (await item(tree, name).boundingBox())!
    await page.mouse.move(box.x + 95, box.y + 12, { steps: 6 })
  }
  const release = async () => {
    await page.mouse.up()
    await expect(page.locator('.file-tree-ghost')).toHaveCount(0)
  }

  await scrollToRow(tree, source)
  await item(tree, inner).focus()
  await page.keyboard.press('ArrowLeft')
  await expect(item(tree, inner)).toHaveAttribute('aria-expanded', 'false')
  await press(source)
  await over(target)
  await expect(item(tree, target)).toHaveAttribute('data-drop', 'true')
  await over(inner)
  await page.waitForTimeout(1000)
  await expect(item(tree, inner)).toHaveAttribute('aria-expanded', 'false')
  await expect(tree.locator('[data-drop]')).toHaveCount(0)
  await expect(tree).not.toHaveAttribute('data-drop-root')
  await release()
  expect(await pathOf(ids[0]!)).toBe(`${source}/${names[0]}`)

  await item(tree, source).focus()
  await page.keyboard.press('ArrowLeft')
  await expect(item(tree, source)).toHaveAttribute('aria-expanded', 'false')
  await press(source)
  await page.waitForTimeout(1000)
  await expect(item(tree, source)).toHaveAttribute('aria-expanded', 'false')
  await release()
  await item(tree, source).focus()
  await page.keyboard.press('ArrowRight')

  await item(tree, target).focus()
  await page.keyboard.press('ArrowLeft')
  await expect(item(tree, target)).toHaveAttribute('aria-expanded', 'false')
  await press(names[0]!)
  await over(target)
  await expect(item(tree, target)).toHaveAttribute('aria-expanded', 'true')
  const view = (await tree.boundingBox())!
  await page.mouse.move(view.x + 95, view.y + view.height - 6, { steps: 6 })
  await expect(tree).toHaveAttribute('data-drop-root', 'true', { timeout: 15_000 })
  await release()
  await expect.poll(() => pathOf(ids[0]!)).toBe(names[0])
})

test('range selection starts at the open document, then at the row the keyboard reached', async ({
  page,
  request,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-desktop', 'keyboard and fine pointer')
  const { source, names, ids } = await seed(request)
  const tree = await openTree(page, ids[0]!)
  await scrollToRow(tree, source)
  const selected = () =>
    tree
      .locator('[aria-selected="true"]')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')))
  await item(tree, names[2]!).click({ modifiers: ['Shift'] })
  expect(await selected()).toEqual(names)
  await item(tree, names[1]!).click({ modifiers: ['Shift'] })
  expect(await selected()).toEqual(names.slice(0, 2))

  await item(tree, names[0]!).click()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Shift+ArrowDown')
  expect(await selected()).toEqual(names.slice(1))

  await item(tree, names[0]!).click()
  await page.keyboard.type(names[1]!.slice(0, 6))
  await page.keyboard.press('Shift+ArrowDown')
  expect(await selected()).toEqual(names.slice(1))

  await page.getByRole('link', { name: 'Chat', exact: true }).click()
  await expect.poll(selected).toEqual([])
  await item(tree, names[2]!).click({ modifiers: ['Shift'] })
  expect(await selected()).toEqual(names.slice(2))
})

test('a drag released over a frame ends, and never swallows the next click', async ({
  page,
  request,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-desktop', 'fine-pointer drag')
  const { source, target, names, ids, pathOf } = await seed(request)
  const tree = await openTree(page, ids[0]!)
  await scrollToRow(tree, source)
  await page.evaluate(() => {
    const frame = document.createElement('iframe')
    frame.srcdoc = '<p>Frame</p>'
    frame.style.cssText = 'position:fixed;left:600px;top:200px;width:500px;height:400px;z-index:999'
    document.body.append(frame)
  })
  const ghost = page.locator('.file-tree-ghost')
  const row = (await item(tree, names[1]!).boundingBox())!
  const dragOverFrame = async () => {
    await page.mouse.move(row.x + 80, row.y + 12)
    await page.mouse.down()
    await page.mouse.move(row.x + 90, row.y + 12)
    const ghostBox = (await ghost.boundingBox())!
    expect(Math.abs(ghostBox.x - row.x - 102)).toBeLessThan(2)
    await page.mouse.move(800, 400, { steps: 5 })
  }
  await dragOverFrame()
  await page.mouse.up()
  await page.mouse.move(row.x + 80, row.y + 12)
  await expect(ghost).toHaveCount(0)
  await item(tree, target).click()
  expect(await pathOf(ids[1]!)).toBe(`${source}/${names[1]}`)

  await dragOverFrame()
  await page.keyboard.press('Escape')
  await expect(ghost).toHaveCount(0)
  await page.mouse.up()
  await item(tree, names[2]!).click()
  await expect(page).toHaveURL(new RegExp(ids[2]!))

  await item(tree, names[2]!).hover()
  const options = (await item(tree, names[2]!).getByRole('button').boundingBox())!
  await dragOverFrame()
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await page.mouse.move(options.x + 4, options.y + 10)
  await page.mouse.down()
  await page.mouse.move(options.x + 12, options.y + 10)
  await page.mouse.up()
  await expect(page.getByRole('menu', { name: `Actions for ${names[2]}` })).toBeVisible()
})

test('a long press on a draft opens its menu, and holding at the edge does not scroll', async ({
  page,
  request,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-touch-mobile', 'needs synthetic touch input')
  const { source, ids } = await seed(request, 30)
  const title = `Draft ${randomUUID().slice(0, 7)}`
  const created = await request.post('/api/v1/documents', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { title, content: '# Draft' },
  })
  expect(created.ok(), await created.text()).toBeTruthy()
  const tree = await openTree(page, ids[0]!)
  const client = await page.context().newCDPSession(page)
  const ghost = page.locator('.file-tree-ghost')
  const press = async (name: string) => {
    await scrollToRow(tree, name)
    const box = (await item(tree, name).boundingBox())!
    const before = await tree.evaluate((element) => element.scrollTop)
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: 120, y: box.y + 12 }],
    })
    await page.waitForTimeout(700)
    await expect(item(tree, name)).toHaveAttribute('data-held', 'true')
    await expect(ghost).toHaveCount(0)
    expect(await tree.evaluate((element) => element.scrollTop)).toBe(before)
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect(page.getByRole('menu', { name: `Actions for ${name}` })).toBeVisible()
    await page.waitForTimeout(350)
    await expect(page.getByRole('menu', { name: `Actions for ${name}` })).toBeVisible()
    await expect(page).toHaveURL(new RegExp(ids[0]!))
    await page.keyboard.press('Escape')
  }
  await press(title)
  await press(source)
})

test('touch scrolls with a swipe, opens the menu with a long press, and drags after one', async ({
  page,
  request,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-touch-mobile', 'needs synthetic touch input')
  const { source, target, names, ids, pathOf } = await seed(request, 30)
  const tree = await openTree(page, ids[0]!)
  const client = await page.context().newCDPSession(page)
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) =>
    client.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
  const slide = async (x: number, from: number, to: number) => {
    for (let step = 1; step <= 10; step += 1) await touch('touchMove', x, from + ((to - from) * step) / 10)
  }
  const top = () => tree.evaluate((element) => element.scrollTop)

  const box = (await tree.boundingBox())!
  const before = await top()
  await touch('touchStart', 120, box.y + box.height / 2)
  await slide(120, box.y + box.height / 2, box.y + box.height / 2 - 150)
  await touch('touchEnd')
  await expect.poll(top).toBeGreaterThan(before + 50)
  await expect(page.locator('.file-tree-ghost')).toHaveCount(0)

  const row = item(tree, names[1]!)
  await scrollToRow(tree, source)
  let from = (await row.boundingBox())!
  expect(from.height).toBe(44)
  await touch('touchStart', 120, from.y + 22)
  await page.waitForTimeout(700)
  await touch('touchEnd')
  const menu = page.getByRole('menu', { name: `Actions for ${names[1]}` })
  await expect(menu).toBeVisible()
  await menu.getByRole('menuitem', { name: 'Rename' }).tap()
  const rename = tree.getByRole('textbox')
  await expect(rename).toBeFocused()
  expect((await rename.boundingBox())!.height).toBe(44)
  await expect(rename).toHaveCSS('font-size', '16px')
  await expect(rename).toHaveCSS('outline-offset', '-2px')
  await rename.press('Escape')
  await expect(rename).toHaveCount(0)

  await scrollToRow(tree, source)
  from = (await row.boundingBox())!
  const to = (await item(tree, target).boundingBox())!
  await touch('touchStart', 120, from.y + 22)
  await page.waitForTimeout(500)
  await slide(120, from.y + 22, to.y + 22)
  await expect(page.locator('.file-tree-ghost')).toBeVisible()
  await expect(item(tree, target)).toHaveAttribute('data-drop', 'true')
  await touch('touchEnd')
  await expect.poll(() => pathOf(ids[1]!)).toBe(`${target}/${names[1]}`)
})
