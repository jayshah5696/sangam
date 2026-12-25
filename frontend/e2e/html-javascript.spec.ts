import { randomUUID } from 'node:crypto'

import type { APIRequestContext } from '@playwright/test'
import { z } from 'zod'

import { expect, test } from './fixtures'

const interactiveHtml = `<!doctype html>
<html><head><style>body{font-family:system-ui;padding:24px}#result{font-weight:700}</style></head>
<body><h1>Interactive HTML fixture</h1><p id="result">not run</p>
<script>
  document.getElementById('result').textContent = 'JavaScript ran';
  let parentBlocked = false;
  let storageBlocked = false;
  try { void parent.document.body; } catch { parentBlocked = true; }
  try { void localStorage.length; } catch { storageBlocked = true; }
  document.body.dataset.parentBlocked = String(parentBlocked);
  document.body.dataset.storageBlocked = String(storageBlocked);
  fetch('/api/v1/trusted-previews/content').then(() => 'false', () => 'true')
    .then(blocked => { document.body.dataset.networkBlocked = blocked; });
</script></body></html>`

const probingHtml = `<!doctype html>
<html><body><p id="result">not run</p><script>
  const attempts = {
    variable: () => typeof token === 'undefined' ? '' : token,
    globals: () => Object.getOwnPropertyNames(window).map(name => {
      try { return typeof window[name] === 'string' ? window[name] : ''; } catch { return ''; }
    }).join(' '),
    addresses: () => [location.href, document.URL, document.baseURI, document.referrer].join(' '),
    history: () => JSON.stringify(history.state) + (window.navigation?.currentEntry?.url ?? ''),
    navigation: () => JSON.stringify(performance.getEntriesByType('navigation')),
    entries: () => JSON.stringify(performance.getEntries()),
  };
  const seen = {};
  for (const [name, read] of Object.entries(attempts)) {
    try { seen[name] = String(read()); } catch (error) { seen[name] = 'blocked: ' + error.name; }
  }
  seen.messages = '';
  addEventListener('message', event => { seen.messages += JSON.stringify(event.data) ?? ''; });
  setTimeout(() => {
    document.body.dataset.seen = JSON.stringify(seen);
    document.getElementById('result').textContent = 'JavaScript ran';
  }, 1000);
</script></body></html>`

test('a previewed script cannot read the preview token', async ({ page, request }) => {
  await enableHtmlJavascript(request)
  const document = await createHtml(request, probingHtml)
  const grant = page.waitForResponse((response) => response.url().includes('/trusted-preview?'))
  await page.goto(`/documents/${document.document_id}`)
  const { token } = z.object({ token: z.string().min(20) }).parse(await (await grant).json())
  const frame = page.frameLocator('iframe[title="Interactive HTML preview"]')
  await expect(frame.locator('#result')).toHaveText('JavaScript ran')
  const seen = z
    .record(z.string(), z.string())
    .parse(JSON.parse((await frame.locator('body').getAttribute('data-seen')) ?? '{}'))
  expect(Object.keys(seen)).toHaveLength(7)
  expect(Object.keys(seen).filter((name) => decodeURIComponent(seen[name]!).includes(token))).toEqual([])
})

test('HTML JavaScript runs in the isolated workbench preview and can be disabled', async ({
  page,
  request,
}, testInfo) => {
  await enableHtmlJavascript(request)
  const document = await createHtml(request)
  await page.goto(`/documents/${document.document_id}`)
  await page.screenshot({ path: testInfo.outputPath('html-javascript-enabled.png') })

  const interactiveFrame = page.frameLocator('iframe[title="Interactive HTML preview"]')
  await expect(interactiveFrame.locator('#result')).toHaveText('JavaScript ran')
  await expect(page.locator('iframe[title="Interactive HTML preview"]')).toHaveAttribute(
    'sandbox',
    'allow-scripts',
  )
  await expect(interactiveFrame.locator('body')).toHaveAttribute('data-parent-blocked', 'true')
  await expect(interactiveFrame.locator('body')).toHaveAttribute('data-storage-blocked', 'true')
  await expect(interactiveFrame.locator('body')).toHaveAttribute('data-network-blocked', 'true')

  await page.goto('/settings')
  const revealSettings = page.getByRole('button', { name: 'Show settings sidebar' })
  if (await revealSettings.isVisible()) await revealSettings.click()
  const search = page.getByRole('searchbox', { name: 'Search settings' })
  await search.fill('HTML JavaScript')
  await search.press('Enter')
  await expect(page.locator('#html-javascript')).toBeFocused()
  const toggle = page.getByRole('checkbox', { name: 'Enable HTML JavaScript' })
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await expect(page.getByText('Disabled', { exact: true })).toBeVisible()

  await page.goto(`/documents/${document.document_id}`)
  const safeFrame = page.frameLocator('iframe[title="Safe HTML preview"]')
  await expect(safeFrame.locator('#result')).toHaveText('not run')
  await expect(page.locator('iframe[title="Safe HTML preview"]')).toHaveAttribute('sandbox', '')
  await expect(safeFrame.locator('script')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('html-javascript-disabled.png') })
})

test('interactive HTML publications use the isolated runtime', async ({ page, request }) => {
  await enableHtmlJavascript(request)
  const document = await createHtml(request)
  const slug = `html-javascript-${randomUUID().slice(0, 8)}`
  const publication = await request.post('/api/v1/publications', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { document_id: document.document_id, slug, access_policy: 'public' },
  })
  expect(publication.ok(), await publication.text()).toBeTruthy()

  await page.goto(`/p/${slug}`)
  const frame = page.frameLocator('iframe[title="Interactive HTML publication"]')
  await expect(frame.locator('#result')).toHaveText('JavaScript ran')
  await expect(page.locator('iframe[title="Interactive HTML publication"]')).toHaveAttribute(
    'sandbox',
    'allow-scripts',
  )
})

test('a preview still renders when a page asset is refused', async ({ page, request }) => {
  await enableHtmlJavascript(request)
  const document = await createHtml(
    request,
    `<img src="missing.png"><iframe src="draft.md"></iframe>${interactiveHtml}`,
  )
  await page.goto(`/documents/${document.document_id}`)
  const frame = page.frameLocator('iframe[title="Interactive HTML preview"]')
  await expect(frame.locator('#result')).toHaveText('JavaScript ran')
})

test('published HTML pages fill the full viewport without half-height clipping', async ({
  page,
  request,
}, testInfo) => {
  const document = await createHtml(request)
  const slug = `html-full-viewport-${randomUUID().slice(0, 8)}`
  const publication = await request.post('/api/v1/publications', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { document_id: document.document_id, slug, access_policy: 'public' },
  })
  expect(publication.ok(), await publication.text()).toBeTruthy()

  await page.goto(`/p/${slug}`)
  const pageContainer = page.locator('.html-publication-page')
  await expect(pageContainer).toBeVisible()

  const header = page.locator('.html-publication-page > header')
  const iframe = page.locator('.html-publication-page .html-preview')
  await expect(header).toBeVisible()
  await expect(iframe).toBeVisible()

  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)

  const { headerBox, iframeBox, pageBox } = await page.evaluate(() => {
    const pageEl = document.querySelector('.html-publication-page')!
    const headerEl = pageEl.querySelector('header')!
    const iframeEl = pageEl.querySelector('.html-preview')!
    return {
      headerBox: headerEl.getBoundingClientRect(),
      iframeBox: iframeEl.getBoundingClientRect(),
      pageBox: pageEl.getBoundingClientRect(),
    }
  })

  if (testInfo.project.name === 'chromium-desktop') {
    expect(iframeBox.height).toBeGreaterThan(700)
  } else if (testInfo.project.name === 'chromium-touch-mobile') {
    expect(iframeBox.height).toBeGreaterThan(600)
  }

  expect(Math.abs(iframeBox.y - (headerBox.y + headerBox.height))).toBeLessThanOrEqual(2)

  expect(Math.abs(iframeBox.y + iframeBox.height - (pageBox.y + pageBox.height))).toBeLessThanOrEqual(4)

  expect(Math.abs(headerBox.height + iframeBox.height - pageBox.height)).toBeLessThanOrEqual(4)

  const horizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  )
  expect(horizontalOverflow).toBeLessThanOrEqual(1)

  await page.screenshot({ path: testInfo.outputPath('published-html-full-viewport.png') })
})

test('HTML JavaScript setting remains usable without horizontal overflow on touch mobile', async ({
  page,
  request,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-touch-mobile', 'touch-mobile project only')
  await enableHtmlJavascript(request)
  await page.goto('/settings?category=workbench&destination=html-javascript')
  await expect(page.locator('#html-javascript')).toBeFocused()
  await expect(page.getByRole('checkbox', { name: 'Enable HTML JavaScript' })).toBeVisible()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow).toBeLessThanOrEqual(1)
})

async function enableHtmlJavascript(request: APIRequestContext) {
  const response = await request.get('/api/v1/settings/html-javascript')
  expect(response.ok(), await response.text()).toBeTruthy()
  // SAFETY: GET /api/v1/settings/html-javascript returns settings payload with enabled and version
  const settings = (await response.json()) as { enabled: boolean; version: number }
  if (settings.enabled) return
  const enabled = await request.put('/api/v1/settings/html-javascript', {
    data: { expected_version: settings.version, enabled: true },
  })
  expect(enabled.ok(), await enabled.text()).toBeTruthy()
}

async function createHtml(request: APIRequestContext, content = interactiveHtml) {
  const response = await request.post('/api/v1/documents', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: {
      title: `Interactive HTML ${randomUUID().slice(0, 8)}`,
      content,
      content_type: 'text/html',
    },
  })
  expect(response.ok(), await response.text()).toBeTruthy()
  // SAFETY: POST /api/v1/documents returns document entity with document_id and current_revision_id
  return (await response.json()) as { document_id: string; current_revision_id: string }
}
