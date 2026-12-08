import { randomUUID } from 'node:crypto'
import path from 'node:path'

import { expect, test } from './fixtures'
import { documentSchema, type ChatEffect } from '../src/api'

async function createPublication(request: import('@playwright/test').APIRequestContext) {
  const suffix = randomUUID().slice(0, 8)
  const title = `Publication evidence ${suffix}`
  const slug = `evidence-${suffix}`
  const document = await request.post('/api/v1/documents', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: {
      title,
      content: '# Publication evidence\n',
      content_type: 'text/markdown',
      path: `published/evidence-${suffix}.md`,
    },
  })
  expect(document.ok(), await document.text()).toBeTruthy()
  // SAFETY: POST /api/v1/documents returns document entity with document_id
  const createdDocument = (await document.json()) as { document_id: string }
  const publication = await request.post('/api/v1/publications', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: {
      document_id: createdDocument.document_id,
      slug,
      access_policy: 'unlisted',
    },
  })
  expect(publication.ok(), await publication.text()).toBeTruthy()
  // SAFETY: POST /api/v1/publications returns publication entity with publication_id
  const issued = (await publication.json()) as { publication_id: string; document_id: string }
  return { ...issued, title, slug }
}

async function createChatThread(request: import('@playwright/test').APIRequestContext) {
  const response = await request.post('/api/v1/chatkit', {
    data: {
      type: 'threads.create',
      params: {
        input: {
          content: [{ type: 'input_text', text: 'Inspector history thread' }],
          attachments: [],
          inference_options: { model: 'openai/gpt-5.4-nano' },
        },
      },
    },
    headers: { 'X-Sangam-Workspace-Context': '1' },
  })
  expect(response.ok(), await response.text()).toBeTruthy()
  // SAFETY: ChatKit SSE event stream yields JSON payloads with type and thread
  const events = (await response.text())
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)) as { type: string; thread?: { id: string } })
  return events.find((event) => event.type === 'thread.created')!.thread!.id
}

test('workspace chat opens without a document and reports transport setup truthfully', async ({ page }) => {
  await page.goto('/')
  const chat = page.getByRole('link', { name: 'Workspace chat', exact: true })
  const reveal = page.getByRole('button', { name: 'Show workspace sidebar', exact: true })
  await expect(chat.or(reveal)).toBeVisible()
  if (await reveal.isVisible()) await reveal.click()
  await chat.click()
  await expect(page).toHaveURL(/\/chat$/)
  await expect(page.getByRole('heading', { name: 'Workspace chat' })).toBeVisible()
  const runtime = await page.request.get('/api/v1/chat/config')
  expect(runtime.ok(), await runtime.text()).toBeTruthy()
  // SAFETY: GET /api/v1/chat/config returns ChatConfig response
  const config = (await runtime.json()) as { transport_status: 'ready' | 'misconfigured' }
  if (config.transport_status === 'misconfigured') {
    await expect(page.getByRole('alert')).toContainText('ChatKit browser transport needs setup')
    await expect(page.locator('openai-chatkit')).toHaveCount(0)
  } else {
    await expect(page.getByLabel('Active chat context')).toContainText('Whole workspace')
    await expect(page.getByLabel('Active chat context')).toContainText('No document pinned')
  }
  const proposals = await page.request.get('/api/v1/chat/proposals')
  expect(proposals.ok(), await proposals.text()).toBeTruthy()

  const evidenceDir = process.env.SANGAM_EVIDENCE_DIR
  if (evidenceDir) await page.screenshot({ path: path.join(evidenceDir, 'workspace-chat.png') })
})

test('document chat hands exact context to the full-page route', async ({
  page,
  seededWorkspace,
}, testInfo) => {
  await page.goto(`/documents/${seededWorkspace.documentId}`)
  await expect(page.getByRole('heading', { name: seededWorkspace.documentTitle })).toBeVisible()
  const isMobileLayout = testInfo.project.name !== 'chromium-desktop'
  await page.getByRole('button', { name: 'Open document inspector' }).click()
  await page.getByRole('tab', { name: 'Chat', exact: true }).click()
  if (!isMobileLayout) {
    await expect(page.getByText('Document chat', { exact: true })).toBeVisible()
    await expect(page.locator('.inspector-chat-surface .chat-panel-compact')).toBeVisible()
    await page.getByRole('button', { name: 'Open full chat' }).click()
  }
  await expect(page).toHaveURL(/\/chat\?document=/)
  await expect(page.getByRole('heading', { name: 'Workspace chat' })).toBeVisible()
  await expect(page.getByLabel('Active chat context')).toContainText(seededWorkspace.documentTitle)
  await expect(page.getByRole('button', { name: 'Return to document' })).toBeVisible()
  if (isMobileLayout) {
    await expect(page.locator('.workspace-chat-page')).toHaveCSS('overflow', 'hidden')
    await expect(page.locator('.workspace-chat-surface')).toHaveCSS('overflow', 'hidden')
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 390)
    const back = page.getByRole('button', { name: 'Return to document' })
    await expect(back).toHaveCSS('min-height', '44px')
    if (testInfo.project.name === 'chromium-touch-mobile') await back.tap()
    else await back.click()
    await expect(page).toHaveURL(new RegExp(`/documents/${seededWorkspace.documentId}$`))
    await expect(page.getByRole('heading', { name: seededWorkspace.documentTitle })).toBeVisible()
  }
})

test('compact chat exposes shared new-chat and history controls', async ({
  page,
  request,
  seededWorkspace,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-desktop', 'desktop inspector only')
  const threadId = await createChatThread(request)
  const staleReview: ChatEffect = {
    effect_id: 'effect-stale-after-new-chat',
    thread_id: threadId,
    requested_by: 'human:jay',
    capability_id: 'create_document',
    capability_version: 3,
    argument_digest: 'e'.repeat(64),
    preview: {
      title: 'Stale review',
      content: '# This card must disappear',
      content_type: 'text/markdown',
      path: 'stale-review.md',
    },
    effect_class: 'write',
    risk: 'workspace',
    status: 'pending_approval',
    expires_at: '2099-08-23T12:00:00Z',
    resource_type: null,
    resource_id: null,
    result: null,
    failure: null,
    created_at: '2026-08-23T12:00:00Z',
    decided_at: null,
    completed_at: null,
  }
  await page.route('**/api/v1/chat/effects**', async (route) => {
    await route.fulfill({ json: [staleReview] })
  })
  await page.addInitScript((value) => localStorage.setItem('sangam.chat-thread.workspace', value), threadId)
  await page.goto(`/documents/${seededWorkspace.documentId}`)
  await page.getByRole('button', { name: 'Open document inspector' }).click()
  await page.getByRole('tab', { name: 'Chat', exact: true }).click()

  const compact = page.locator('.inspector-chat-surface')
  await expect(compact.getByRole('alertdialog', { name: /Create Markdown document/ })).toBeVisible()
  const newChat = compact.getByRole('button', { name: 'New chat' })
  const history = compact.getByRole('button', { name: 'Chat history' })
  await expect(newChat).toBeVisible()
  await expect(history).toBeVisible()
  await expect(newChat).toHaveAttribute('title', 'New chat')
  await expect(history).toHaveAttribute('title', 'Chat history')
  for (const control of [newChat, history]) {
    const bounds = await control.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds!.width).toBeGreaterThanOrEqual(32)
    expect(bounds!.height).toBeGreaterThanOrEqual(32)
    await control.focus()
    await expect(control).toBeFocused()
  }

  await page.getByRole('button', { name: 'Open full chat' }).click()
  await expect(page).toHaveURL(/\/chat\?document=/)
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('sangam.chat-thread.workspace')))
    .toBe(threadId)

  await page.getByRole('button', { name: 'Return to document' }).click()
  await page.getByRole('tab', { name: 'Chat', exact: true }).click()
  await newChat.click()
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('sangam.chat-thread.workspace')))
    .toBeNull()
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      }),
  )
  await expect(compact.getByRole('alertdialog')).toHaveCount(0)
  await history.click()
  await expect(compact).toBeVisible()

  const evidenceDir = process.env.SANGAM_EVIDENCE_DIR
  if (evidenceDir) {
    await compact.screenshot({ path: path.join(evidenceDir, 'issue-118-compact-chat-controls.png') })
  }
})

test('compact document chat stays contained across supported inspector widths and resize controls', async ({
  page,
  seededWorkspace,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-desktop', 'desktop inspector only')
  await page.goto(`/documents/${seededWorkspace.documentId}`)
  await page.getByRole('button', { name: 'Open document inspector' }).click()
  await page.getByRole('tab', { name: 'Chat', exact: true }).click()

  const chatSurface = page.locator('.inspector-chat-surface')
  const chatShell = page.locator('.chat-panel-compact .chatkit-shell')
  await expect(chatSurface).toBeVisible()
  await expect(chatShell).toBeVisible()

  const expectChatToFit = async () => {
    await expect
      .poll(() =>
        page.evaluate(() => {
          const surface = document.querySelector('.inspector-chat-surface')
          const shell = document.querySelector('.chat-panel-compact .chatkit-shell')
          if (!(surface instanceof HTMLElement) || !(shell instanceof HTMLElement)) return false
          const surfaceBox = surface.getBoundingClientRect()
          const shellBox = shell.getBoundingClientRect()
          return shellBox.right <= surfaceBox.right + 1.5 && shellBox.width <= surfaceBox.width + 1.5
        }),
      )
      .toBe(true)
  }

  const handle = page.locator('.resize-handle[aria-label="Resize right sidebar"]')
  await expect(handle).toBeVisible()

  const toolbar = page.locator('.inspector-chat-toolbar')
  const breakpoint = await chatSurface.evaluate((surface) => {
    const rail = surface.closest('.document-inspector')
    const rootFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize)
    return 22 * rootFontSize + Math.round((rail?.getBoundingClientRect().width ?? 0) - surface.clientWidth)
  })
  for (const width of [290, 320, breakpoint - 1, breakpoint + 1, 480, 510, 720]) {
    await page.evaluate((rightWidth) => {
      localStorage.setItem(
        'sangam.workspace-preferences.v1',
        JSON.stringify({ rightWidth, rightVisible: true, rightTab: 'chat' }),
      )
    }, width)
    await page.reload()
    await expect(handle).toHaveAttribute('aria-valuenow', String(width))
    await expectChatToFit()
    await expect(toolbar).toHaveCSS('flex-wrap', width < breakpoint ? 'wrap' : 'nowrap')
    await expect(chatSurface.getByRole('button', { name: 'Open full chat' })).toBeInViewport()
    if (width === 290) {
      await chatSurface.screenshot({
        path: testInfo.outputPath('compact-chat-290px.png'),
        animations: 'disabled',
      })
    }

    const overflows = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    )
    expect(overflows).toBe(false)
  }

  await handle.focus()
  await page.keyboard.press('Home')
  await expect(handle).toHaveAttribute('aria-valuenow', '290')
  await expectChatToFit()

  await page.keyboard.press('End')
  await expect(handle).toHaveAttribute('aria-valuenow', '720')
  await expectChatToFit()

  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Shift+ArrowLeft')
  await expectChatToFit()

  const overflows = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  )
  expect(overflows).toBe(false)
})

test('durable effect review restores exact pending and completed state', async ({
  page,
  request,
}, testInfo) => {
  const threadId = await createChatThread(request)
  const digest = 'a'.repeat(64)
  const baseEffect = {
    effect_id: 'effect-browser-review',
    thread_id: threadId,
    requested_by: 'human:jay',
    capability_id: 'create_document',
    capability_version: 2,
    argument_digest: digest,
    preview: {
      title: 'Reviewed browser draft',
      content: '# Exact source\n\nThis is the complete approved content.',
      content_type: 'text/markdown',
    },
    effect_class: 'write',
    risk: 'workspace',
    status: 'pending_approval',
    expires_at: '2099-08-23T12:00:00Z',
    resource_type: null,
    resource_id: null,
    result: null,
    failure: null,
    created_at: '2026-08-23T12:00:00Z',
    decided_at: null,
    completed_at: null,
  } as const
  let visibleEffect: typeof baseEffect | null = { ...baseEffect }
  let decisionBody: { decision?: string; reason?: string } | null = null
  await page.route('**/api/v1/chat/effects**', async (route) => {
    const request = route.request()
    if (request.method() === 'POST') {
      // SAFETY: Chat effect decision POST body contains JSON payload
      decisionBody = request.postDataJSON() as { decision?: string; reason?: string }
      const denied = {
        ...baseEffect,
        status: 'denied',
        decided_at: '2026-08-23T12:01:00Z',
        completed_at: '2026-08-23T12:01:00Z',
      }
      visibleEffect = null
      await route.fulfill({ json: { effect: denied, client_result: { approved: false, status: 'denied' } } })
      return
    }
    await route.fulfill({ json: visibleEffect ? [visibleEffect] : [] })
  })
  await page.addInitScript((value) => localStorage.setItem('sangam.chat-thread.workspace', value), threadId)
  await page.goto('/chat')
  const review = page.getByRole('alertdialog', { name: /Create Markdown document/ })
  await expect(review).toBeVisible()
  await expect(review.getByLabel('Document content to create')).toHaveText(
    '# Exact source\n\nThis is the complete approved content.',
  )
  const deny = review.getByRole('button', { name: 'Cancel' })
  await deny.focus()
  await expect(deny).toBeFocused()
  if (testInfo.project.name.includes('touch-mobile')) {
    const target = await deny.boundingBox()
    expect(target).not.toBeNull()
    expect(target!.height).toBeGreaterThanOrEqual(44)
    await deny.tap()
  } else {
    await deny.click()
  }
  await expect(review).toBeHidden()
  expect(decisionBody).toEqual({ verdict: 'deny', argument_digest: digest, reason: null })
  await page.reload()
  await expect(review).toHaveCount(0)

  visibleEffect = {
    ...baseEffect,
    status: 'completed',
    resource_type: 'document',
    resource_id: 'document-browser-review',
    result: { document_id: 'document-browser-review', title: 'Reviewed browser draft' },
    decided_at: '2026-08-23T12:01:00Z',
    completed_at: '2026-08-23T12:01:01Z',
  }
  await page.reload()
  await expect(page.getByText('1 document created', { exact: true })).toBeVisible()
  await expect(
    page.getByText('Completed effects are collapsed to keep the conversation visible.'),
  ).toBeVisible()
  await page.getByText('1 document created', { exact: true }).click()
  await expect(page.getByText('Document creation completed', { exact: true })).toBeVisible()
  await expect(page.getByText('Recorded effect effect-b', { exact: false })).toBeVisible()
  const evidenceDir = process.env.SANGAM_EVIDENCE_DIR
  if (evidenceDir) {
    await page.locator('.chat-panel').screenshot({
      path: path.join(evidenceDir, `issue-110-durable-effect-${testInfo.project.name}.png`),
    })
  }
})

test('sequential creation approvals clear permanently after both effects complete', async ({
  page,
  request,
}) => {
  const threadId = await createChatThread(request)
  const firstResponse = await request.post('/api/v1/documents', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: {
      title: 'Sequential alpha',
      content: '<h1>Alpha</h1>',
      content_type: 'text/html',
      path: `sequential-review-${randomUUID()}/alpha.html`,
    },
  })
  expect(firstResponse.ok(), await firstResponse.text()).toBeTruthy()
  const secondResponse = await request.post('/api/v1/documents', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: {
      title: 'Sequential beta',
      content: '<h1>Beta</h1>',
      content_type: 'text/html',
      path: `sequential-review-${randomUUID()}/beta.html`,
    },
  })
  expect(secondResponse.ok(), await secondResponse.text()).toBeTruthy()
  const firstDocument = documentSchema.parse(await firstResponse.json())
  const secondDocument = documentSchema.parse(await secondResponse.json())
  const effects: ChatEffect[] = [
    {
      effect_id: 'effect-sequential-alpha',
      thread_id: threadId,
      requested_by: 'human:jay',
      capability_id: 'create_document',
      capability_version: 3,
      argument_digest: 'c'.repeat(64),
      preview: {
        title: 'Sequential alpha',
        content: '<h1>Alpha</h1>',
        content_type: 'text/html',
        path: 'sequential/alpha.html',
      },
      effect_class: 'write',
      risk: 'workspace',
      status: 'pending_approval',
      expires_at: '2099-08-23T12:00:00Z',
      resource_type: null,
      resource_id: null,
      result: null,
      failure: null,
      created_at: '2026-08-23T12:00:00Z',
      decided_at: null,
      completed_at: null,
    },
    {
      effect_id: 'effect-sequential-beta',
      thread_id: threadId,
      requested_by: 'human:jay',
      capability_id: 'create_document',
      capability_version: 3,
      argument_digest: 'd'.repeat(64),
      preview: {
        title: 'Sequential beta',
        content: '<h1>Beta</h1>',
        content_type: 'text/html',
        path: 'sequential/beta.html',
      },
      effect_class: 'write',
      risk: 'workspace',
      status: 'pending_approval',
      expires_at: '2099-08-23T12:00:01Z',
      resource_type: null,
      resource_id: null,
      result: null,
      failure: null,
      created_at: '2026-08-23T12:00:01Z',
      decided_at: null,
      completed_at: null,
    },
  ]
  const results = new Map([
    ['effect-sequential-alpha', firstDocument],
    ['effect-sequential-beta', secondDocument],
  ])
  await page.route('**/api/v1/chat/effects**', async (route) => {
    const effectId = new URL(route.request().url()).pathname.split('/').at(-2)
    if (route.request().method() === 'POST' && effectId) {
      const effect = effects.find((item) => item.effect_id === effectId)!
      const result = results.get(effectId)!
      effect.status = 'completed'
      effect.resource_type = 'document'
      effect.resource_id = result.document_id
      effect.result = result
      effect.decided_at = '2026-08-23T12:01:00Z'
      effect.completed_at = '2026-08-23T12:01:01Z'
      await route.fulfill({ json: { effect, client_result: result } })
      return
    }
    await route.fulfill({ json: effects })
  })
  await page.addInitScript((value) => localStorage.setItem('sangam.chat-thread.workspace', value), threadId)
  await page.goto('/chat')

  const firstReview = page.getByRole('alertdialog', { name: 'Create HTML document "Sequential alpha"?' })
  await expect(firstReview).toBeVisible()
  await firstReview.getByRole('button', { name: 'Approve HTML document creation' }).click()
  const secondReview = page.getByRole('alertdialog', { name: 'Create HTML document "Sequential beta"?' })
  await expect(secondReview).toBeVisible()
  await secondReview.getByRole('button', { name: 'Approve HTML document creation' }).click()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)

  await page.reload()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect(page.getByText('2 documents created', { exact: true })).toBeVisible()
})

test('completed effects stay grouped and organization review shows exact operations', async ({
  page,
  request,
}, testInfo) => {
  const threadId = await createChatThread(request)
  const completed = Array.from({ length: 14 }, (_, index) => ({
    effect_id: `effect-grouped-${index}`,
    thread_id: threadId,
    requested_by: 'human:jay',
    capability_id: 'create_document',
    capability_version: 2,
    argument_digest: String(index).padStart(64, 'a').slice(-64),
    preview: {
      title: `Grouped document ${index + 1}`,
      content: '# Exact source',
      content_type: 'text/markdown',
    },
    effect_class: 'write',
    risk: 'workspace',
    status: 'completed',
    expires_at: '2099-08-23T12:00:00Z',
    resource_type: 'document',
    resource_id: `document-grouped-${index}`,
    result: { document_id: `document-grouped-${index}`, title: `Grouped document ${index + 1}` },
    failure: null,
    created_at: '2026-08-23T12:00:00Z',
    decided_at: '2026-08-23T12:01:00Z',
    completed_at: '2026-08-23T12:01:01Z',
  }))
  const organization = {
    effect_id: 'effect-organization-review',
    thread_id: threadId,
    requested_by: 'human:jay',
    capability_id: 'apply_workspace_organization_plan',
    capability_version: 1,
    argument_digest: 'b'.repeat(64),
    preview: {
      operations: [
        {
          kind: 'create_folder',
          path: 'archive',
          category: null,
          tag_ids: [],
        },
        {
          kind: 'move_document',
          document_id: 'document-review',
          expected_revision_id: 'revision-review',
          expected_source_path: 'inbox/review.md',
          destination_path: 'archive/review.md',
        },
      ],
      summary: '1 create folder, 1 move document',
    },
    effect_class: 'write',
    risk: 'workspace',
    status: 'pending_approval',
    expires_at: '2099-08-23T12:00:00Z',
    resource_type: null,
    resource_id: null,
    result: null,
    failure: null,
    created_at: '2026-08-23T12:00:00Z',
    decided_at: null,
    completed_at: null,
  }
  await page.route('**/api/v1/chat/effects**', async (route) => {
    await route.fulfill({ json: [...completed, organization] })
  })
  await page.addInitScript((value) => localStorage.setItem('sangam.chat-thread.workspace', value), threadId)
  await page.goto('/chat')

  const stack = page.locator('.chat-effect-stack')
  await expect(stack).toHaveCount(1)
  await expect(stack.getByText('14 documents created', { exact: true })).toBeVisible()
  await expect(stack.locator('.chat-effect-complete')).toHaveCount(14)
  await expect(stack.locator('.chat-effect-complete').first()).toBeHidden()
  const stackBounds = await stack.boundingBox()
  expect(stackBounds).not.toBeNull()
  expect(stackBounds!.height).toBeLessThan(100)

  const review = page.getByRole('alertdialog', { name: 'Review 2 organization changes' })
  await expect(review).toBeVisible()
  await expect(review.getByText('Inspect exact plan')).toBeVisible()
  await expect(review.getByText('Create folder archive')).toBeVisible()
  await expect(review.getByText('inbox/review.md → archive/review.md', { exact: false })).toBeVisible()
  await expect(review.getByRole('button', { name: 'Approve exact plan' })).toBeVisible()
  await expect(review.getByRole('button', { name: 'Cancel task' })).toBeVisible()

  const evidenceDir = process.env.SANGAM_EVIDENCE_DIR
  if (evidenceDir) {
    await page.locator('.chat-panel').screenshot({
      path: path.join(evidenceDir, `grouped-effects-and-organization-${testInfo.project.name}.png`),
    })
  }
})

function pendingEffect(
  threadId: string,
  capabilityId: ChatEffect['capability_id'],
  preview: ChatEffect['preview'],
): ChatEffect {
  return {
    effect_id: `effect-${capabilityId}`,
    thread_id: threadId,
    requested_by: 'human:jay',
    capability_id: capabilityId,
    capability_version: 1,
    argument_digest: 'c'.repeat(64),
    preview,
    effect_class: 'write',
    risk: 'workspace',
    status: 'pending_approval',
    expires_at: '2099-08-23T12:00:00Z',
    resource_type: null,
    resource_id: null,
    result: null,
    failure: null,
    created_at: '2026-08-23T12:00:00Z',
    decided_at: null,
    completed_at: null,
  }
}

async function openWorkspaceChatWithPendingEffect(
  page: import('@playwright/test').Page,
  request: import('@playwright/test').APIRequestContext,
  build: (threadId: string) => ChatEffect,
) {
  const threadId = await createChatThread(request)
  const effect = build(threadId)
  await page.route('**/api/v1/chat/effects**', async (route) => {
    await route.fulfill({ json: [effect] })
  })
  await page.addInitScript((value) => localStorage.setItem('sangam.chat-thread.workspace', value), threadId)
  await page.goto('/chat')
}

test('project change review shows the exact change and its reviewer actions', async ({ page, request }) => {
  await openWorkspaceChatWithPendingEffect(page, request, (threadId) =>
    pendingEffect(threadId, 'update_project', {
      change: {
        kind: 'add_document',
        project_id: 'project-aaaa-bbbb',
        document_id: 'document-aaaa-cccc',
        role: 'draft',
        pinned_page: 4,
      },
    }),
  )

  const review = page.getByRole('alertdialog', {
    name: /Add document document…cccc to project project-…bbbb/,
  })
  await expect(review).toBeVisible()
  await expect(review).toContainText('Role draft · pinned to page 4')
  await expect(review.getByRole('button', { name: 'Approve project change' })).toBeVisible()
  await expect(review.getByRole('button', { name: 'Cancel task' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
})

test('organization review names restore and duplicate operations exactly', async ({ page, request }) => {
  await openWorkspaceChatWithPendingEffect(page, request, (threadId) =>
    pendingEffect(threadId, 'apply_workspace_organization_plan', {
      operations: [
        {
          kind: 'restore_document',
          document_id: 'document-aaaa-cccc',
          expected_revision_id: 'revision-current-0001',
          revision_id: 'revision-earlier-0009',
        },
        {
          kind: 'duplicate_document',
          document_id: 'document-aaaa-cccc',
          expected_revision_id: 'revision-current-0001',
          title: 'Copy of notes',
          destination_path: 'notes/copy.md',
        },
      ],
    }),
  )

  const review = page.getByRole('alertdialog', { name: 'Review 2 organization changes' })
  await expect(review.getByText('Restore document document…cccc')).toBeVisible()
  await expect(review.getByText('Content of revision revision…0009', { exact: false })).toBeVisible()
  await expect(review.getByText('Duplicate document document…cccc')).toBeVisible()
  await expect(review.getByText('notes/copy.md titled "Copy of notes"', { exact: false })).toBeVisible()
})

test('failed chat effects are recoverable, dismissible, bounded, and save evidence', async ({
  page,
  request,
}, testInfo) => {
  const threadId = await createChatThread(request)
  const digest = 'b'.repeat(64)

  const retryableEffect = {
    effect_id: 'eff-retryable',
    thread_id: threadId,
    requested_by: 'human:jay',
    capability_id: 'publish_document',
    capability_version: 1,
    argument_digest: digest,
    preview: { document_id: 'doc-1', access_policy: 'unlisted', slug: 'demo' },
    effect_class: 'external',
    risk: 'external',
    status: 'failed',
    expires_at: '2099-08-23T12:00:00Z',
    resource_type: null,
    resource_id: null,
    result: null,
    failure: {
      code: 'integration_error',
      message: 'The publishing service timed out.',
      retry_safe: true,
    },
    created_at: '2026-08-23T12:00:00Z',
    decided_at: '2026-08-23T12:01:00Z',
    completed_at: null,
    acknowledged_at: null,
    acknowledged_by: null,
  } as const

  const terminalEffect1 = {
    effect_id: 'eff-terminal-1',
    thread_id: threadId,
    requested_by: 'human:jay',
    capability_id: 'apply_workspace_organization_plan',
    capability_version: 1,
    argument_digest: 'c'.repeat(64),
    preview: { operations: [] },
    effect_class: 'write',
    risk: 'workspace',
    status: 'failed',
    expires_at: '2099-08-23T12:00:00Z',
    resource_type: null,
    resource_id: null,
    result: null,
    failure: {
      code: 'conflict',
      message: 'The destination folder already contains documents.',
      retry_safe: false,
    },
    created_at: '2026-08-23T12:02:00Z',
    decided_at: '2026-08-23T12:03:00Z',
    completed_at: null,
    acknowledged_at: null,
    acknowledged_by: null,
  } as const

  const terminalEffect2 = {
    effect_id: 'eff-terminal-2',
    thread_id: threadId,
    requested_by: 'human:jay',
    capability_id: 'create_document',
    capability_version: 1,
    argument_digest: 'd'.repeat(64),
    preview: { title: 'Collision Doc' },
    effect_class: 'write',
    risk: 'workspace',
    status: 'failed',
    expires_at: '2099-08-23T12:00:00Z',
    resource_type: null,
    resource_id: null,
    result: null,
    failure: {
      code: 'conflict',
      message: 'The document already exists at that path.',
      retry_safe: false,
    },
    created_at: '2026-08-23T12:04:00Z',
    decided_at: '2026-08-23T12:04:30Z',
    completed_at: null,
    acknowledged_at: null,
    acknowledged_by: null,
  } as const

  let visibleEffects: Array<typeof retryableEffect | typeof terminalEffect1 | typeof terminalEffect2> = [
    retryableEffect,
    terminalEffect1,
    terminalEffect2,
  ]
  const acknowledgedIds: string[] = []

  await page.route('**/api/v1/chat/effects/acknowledge', async (route) => {
    // SAFETY: acknowledge request contains effect_ids array
    const body = route.request().postDataJSON() as { effect_ids: string[] }
    acknowledgedIds.push(...body.effect_ids)
    visibleEffects = visibleEffects.filter((e) => !body.effect_ids.includes(e.effect_id))
    await route.fulfill({
      json: {
        acknowledged_ids: body.effect_ids,
        acknowledged_at: '2026-08-23T12:05:00Z',
        effects: [],
      },
    })
  })

  await page.route('**/api/v1/chat/effects/summary*', async (route) => {
    const retryableCount = visibleEffects.filter((e) => e.failure?.retry_safe).length
    const terminalCount = visibleEffects.filter((e) => !e.failure?.retry_safe).length
    await route.fulfill({
      json: {
        thread_id: threadId,
        total_attention: visibleEffects.length,
        recovering_active: 0,
        retryable_failures: retryableCount,
        terminal_failures: terminalCount,
        total_history: acknowledgedIds.length,
      },
    })
  })

  await page.route('**/api/v1/chat/effects?*', async (route) => {
    await route.fulfill({ json: visibleEffects })
  })

  await page.addInitScript((value) => localStorage.setItem('sangam.chat-thread.workspace', value), threadId)
  await page.goto('/chat')

  const tray = page.locator('.chat-effect-tray')
  await expect(tray).toBeVisible()
  const disclosure = tray.getByRole('button', { name: /Attention required/i })
  await expect(disclosure).toBeVisible()
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false')
  await expect(disclosure).toContainText('1 retry available, 2 failed plans')

  await disclosure.click()
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true')

  const scrollContainer = tray.locator('.chat-effect-tray-scroll')
  await expect(scrollContainer).toBeVisible()

  const retryableCard = scrollContainer.locator('[data-effect-id="eff-retryable"]')
  const terminalCard1 = scrollContainer.locator('[data-effect-id="eff-terminal-1"]')
  const terminalCard2 = scrollContainer.locator('[data-effect-id="eff-terminal-2"]')
  await expect(retryableCard).toBeVisible()
  await expect(terminalCard1).toBeVisible()
  await expect(terminalCard2).toBeVisible()

  await expect(retryableCard.getByText('Publication failed')).toBeVisible()
  await expect(retryableCard.getByText(/The publishing service timed out/)).toBeVisible()
  await expect(retryableCard.getByRole('button', { name: 'Retry safely' })).toBeVisible()
  await expect(retryableCard.getByRole('button', { name: 'Dismiss' })).toBeVisible()

  await expect(terminalCard1.getByText('Organization plan failed')).toBeVisible()
  await expect(terminalCard1.getByText(/The destination folder already contains documents/)).toBeVisible()
  await expect(terminalCard1.getByRole('button', { name: 'Retry safely' })).toHaveCount(0)
  await expect(terminalCard1.getByRole('button', { name: 'Dismiss' })).toBeVisible()

  await expect(terminalCard2.getByText('Document creation failed')).toBeVisible()
  await expect(terminalCard2.getByRole('button', { name: 'Dismiss' })).toBeVisible()

  const clearBtn = tray.getByRole('button', { name: 'Clear resolved failures' })
  await expect(clearBtn).toBeVisible()

  if (testInfo.project.name.includes('touch-mobile')) {
    const retryBox = await retryableCard.getByRole('button', { name: 'Dismiss' }).boundingBox()
    expect(retryBox).not.toBeNull()
    expect(retryBox!.height).toBeGreaterThanOrEqual(44)

    const clearBox = await clearBtn.boundingBox()
    expect(clearBox).not.toBeNull()
    expect(clearBox!.height).toBeGreaterThanOrEqual(44)
  }

  const evidenceDir = process.env.SANGAM_EVIDENCE_DIR
  if (evidenceDir) {
    await page.locator('.chat-panel').screenshot({
      path: path.join(evidenceDir, `chat-effect-tray-expanded-${testInfo.project.name}.png`),
    })
  }

  await retryableCard.getByRole('button', { name: 'Dismiss' }).click()
  expect(acknowledgedIds).toContain('eff-retryable')

  await expect(clearBtn).toBeVisible()
  await clearBtn.click()
  expect(acknowledgedIds).toContain('eff-terminal-1')
  expect(acknowledgedIds).toContain('eff-terminal-2')

  await expect(page.locator('.chat-effect-tray')).toHaveCount(0)
})

test('publication dashboard filters and manages workspace publications', async ({ page, request }) => {
  const published = await createPublication(request)
  const other = await createPublication(request)
  await page.goto('/publications')
  const card = page.locator('.publication-card').filter({ hasText: published.title })
  await expect(card).toBeVisible()
  await expect(card).toContainText('unlisted')
  await expect(card).toContainText('Live')
  await expect(card).toContainText('Token active')

  await page.getByLabel('Publication access policy').selectOption('public')
  await expect(card).toBeHidden()
  await page.getByLabel('Publication access policy').selectOption('unlisted')
  await card.getByRole('button', { name: 'Edit' }).click()
  const dialog = page.getByRole('dialog', { name: /Edit Publication evidence/ })
  await expect(dialog).toBeVisible()
  const slug = dialog.getByRole('textbox', { name: 'Slug' })
  await slug.fill('invalid slug')
  await dialog.getByRole('button', { name: 'Save publication' }).click()
  await expect(slug).toBeFocused()
  await expect(slug).toHaveAccessibleDescription(/Use 1 to 64 lowercase letters/)
  await slug.fill(other.slug)
  await dialog.getByRole('button', { name: 'Save publication' }).click()
  await expect(slug).toBeFocused()
  await expect(slug).toHaveAccessibleDescription('That publication slug is already in use')
  await slug.fill(published.slug)
  await expect(slug).toHaveAttribute('aria-invalid', 'false')
  await dialog.getByLabel('Access policy').selectOption('private')
  await dialog.getByRole('button', { name: 'Save publication' }).click()
  await expect(dialog).toBeHidden()
  await expect(card).toBeHidden()
  await page.getByLabel('Publication access policy').selectOption('private')
  await expect(card).toContainText('private')

  const evidenceDir = process.env.SANGAM_EVIDENCE_DIR
  if (evidenceDir) await page.screenshot({ path: path.join(evidenceDir, 'publications.png') })
})
