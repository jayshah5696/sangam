import { randomUUID } from 'node:crypto'
import { type APIRequestContext, type Page } from '@playwright/test'
import { expect, test } from './fixtures'

const CHATKIT_SCRIPT = 'https://cdn.platform.openai.com/deployments/chatkit/chatkit.js'

/** A ChatKit stand-in that runs one client tool, returns its result, and ends the answer. */
const toolRunningChatKit = `
customElements.define('openai-chatkit', class extends HTMLElement {
  connectedCallback() { if (!this.shadowRoot) this.attachShadow({ mode: 'open' }).append(document.createElement('textarea')) }
  setOptions(options) {
    this.options = options
    queueMicrotask(() => this.dispatchEvent(new CustomEvent('chatkit.ready', { detail: {} })))
  }
  async setComposerValue() {}
  async focusComposer() {}
  async setThreadId() {}
  async run(params) {
    const result = await this.options.onClientTool({ name: 'control_screen', params })
    this.dispatchEvent(new CustomEvent('chatkit.response.end', { detail: {} }))
    await new Promise((resolve) => setTimeout(resolve, 100))
    const pageBeforeResume = location.pathname
    await this.options.api.fetch(this.options.api.url, {
      method: 'POST',
      body: JSON.stringify({ type: 'threads.add_client_tool_output', params: { thread_id: 't', result } }),
    })
    this.dispatchEvent(new CustomEvent('chatkit.response.end', { detail: {} }))
    return { result, pageBeforeResume }
  }
})`

async function createTable(request: APIRequestContext, title: string, content: string) {
  const response = await request.post('/api/v1/documents', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { title, content, content_type: 'text/csv', path: `tables/${randomUUID()}.csv` },
  })
  expect(response.ok(), await response.text()).toBeTruthy()
  return response.json()
}

async function openAgentChat(page: Page, request: APIRequestContext) {
  await page.route(CHATKIT_SCRIPT, (route) =>
    route.fulfill({ body: toolRunningChatKit, contentType: 'application/javascript' }),
  )
  const config = await (await request.get('/api/v1/chat/config')).json()
  await page.route('**/api/v1/chat/config', (route) =>
    route.fulfill({
      json: {
        ...config,
        status: 'ready',
        inference_enabled: true,
        chat_enabled: true,
        workspace_agent: true,
      },
    }),
  )
  await page.route('**/api/v1/chatkit', (route) => route.fulfill({ body: '' }))
  await page.goto('/chat')
  const chat = page.locator('openai-chatkit')
  await expect(chat).toBeAttached()
  await page.waitForFunction(() => 'options' in (document.querySelector('openai-chatkit') ?? {}))
  return chat
}

test('the agent changes the theme at once and opens a page only after its answer', async ({
  page,
  request,
}) => {
  const chat = await openAgentChat(page, request)

  const outcome = await chat.evaluate((element) => {
    // SAFETY: the stand-in above defines run
    const driver = element as HTMLElement & {
      run: (params: {
        theme: string
        open_path: string
      }) => Promise<{ result: { ok: boolean; theme: string }; pageBeforeResume: string }>
    }
    return driver.run({ theme: 'parchment', open_path: '/trash' })
  })

  expect(outcome.result).toMatchObject({ ok: true, theme: 'parchment' })
  expect(outcome.pageBeforeResume).toBe('/chat')
  await expect(page).toHaveURL(/\/trash$/)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'parchment')
})

test('a chat link with one mistyped digit still opens its document', async ({ page, request }) => {
  const table = await createTable(request, `Linked ${randomUUID().slice(0, 6)}`, 'A\n1\n')
  const id: string = table.document_id
  const mistyped = `${id.slice(0, -1)}${id.endsWith('0') ? '1' : '0'}`
  await openAgentChat(page, request)
  await page.locator('openai-chatkit').evaluate((element, documentId) => {
    const detail = { name: 'document', data: { document_id: documentId } }
    element.dispatchEvent(new CustomEvent('chatkit.deeplink', { detail }))
  }, mistyped)
  await expect(page).toHaveURL(new RegExp(`/documents/${id}`))
  await expect(page.getByRole('columnheader', { name: 'A', exact: true })).toBeVisible()
})

test('agent settings save on their own and say what is missing', async ({ page, request }) => {
  await page.goto('/settings?category=models')
  const toggle = page.getByRole('checkbox', { name: 'Workspace agent' })
  await toggle.scrollIntoViewIfNeeded()
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await expect(toggle).toBeChecked()
  await expect(page.getByText('The workspace agent starts after you choose Never ask')).toBeVisible()
  await page.getByRole('combobox', { name: 'Reasoning effort' }).selectOption('high')
  await expect
    .poll(async () => (await request.get('/api/v1/chat/agent-settings')).json())
    .toMatchObject({ workspace_agent: true, reasoning_effort: 'high', workspace_agent_active: false })
  const { version } = await (await request.get('/api/v1/chat/agent-settings')).json()
  const reset = await request.put('/api/v1/chat/agent-settings', {
    data: { expected_version: version, workspace_agent: false },
  })
  expect(reset.ok()).toBeTruthy()
})

test('a table reads as a table, scrolls in its own box, and round-trips through Excel', async ({
  page,
  request,
}) => {
  const columns = Array.from({ length: 14 }, (_, index) => `Column number ${index + 1}`)
  const cells = columns.map((_, index) => (index === 0 ? '"Desk, oak"' : String(index * 100)))
  const title = `Costs ${randomUUID().slice(0, 6)}`
  const table = await createTable(request, title, `${columns.join(',')}\n${cells.join(',')}\n`)
  await page.goto(`/documents/${table.document_id}`)

  await expect(page.getByRole('columnheader', { name: 'Column number 14' })).toBeAttached()
  await expect(page.getByRole('cell', { name: 'Desk, oak' })).toBeVisible()
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(0)
  const link = page.getByRole('link', { name: 'Download Excel' })
  const workbook = await request.get((await link.getAttribute('href')) ?? '')
  expect(workbook.ok()).toBeTruthy()

  await page.goto('/')
  await page
    .getByRole('button', { name: /^Capture/ })
    .first()
    .click()
  const imported = `Imported ${randomUUID().slice(0, 6)}`
  await page
    .getByRole('dialog')
    .locator('input[type="file"]')
    .setInputFiles({ name: `${imported}.xlsx`, mimeType: '', buffer: await workbook.body() })
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^(Save|Capture|Add)/ })
    .last()
    .click()
  await expect
    .poll(async () => {
      const found = await request.get(
        `/api/v1/search?q=${encodeURIComponent(imported)}&content_type=text/csv`,
      )
      return (await found.json()).length
    })
    .toBe(1)
})
