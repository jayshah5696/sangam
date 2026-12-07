import { randomUUID } from 'node:crypto'

import type { APIRequestContext } from '@playwright/test'

import { expect, test } from './fixtures'

const manifest = {
  schema_version: 1,
  kind: 'openrouter_decisions',
  model: 'openai/gpt-6-luna-decisions',
  input_state_key: 'untrusted_input',
  input: {
    fields: {
      purchase_text: {
        type: 'string',
        required: true,
        min_length: 1,
        max_length: 1000,
      },
    },
  },
  state: { rules: { covered_examples: ['running shoes'] } },
  questions: {
    coverage: {
      type: 'choice',
      instructions: 'Decide coverage using only state.',
      criteria: {
        covered: 'Clearly covered',
        not_covered: 'Clearly not covered',
        unsure: 'Ambiguous',
      },
    },
  },
  output: { answers: ['coverage'], max_bytes: 8192 },
  limits: {
    max_input_bytes: 4096,
    subject_per_minute: 10,
    subject_per_day: 30,
    publication_per_day: 100,
  },
}

const appHtml = `<!doctype html>
<html><body><button id="check">Check coverage</button><output id="verdict"></output>
<script>
document.getElementById('check').addEventListener('click', async () => {
  const result = await window.sangamApp.invoke({purchase_text: 'running shoes'});
  document.getElementById('verdict').textContent = result.answers.coverage.choice;
});
</script></body></html>`

test('published mini-app invokes a pinned decision through the sandbox bridge', async ({ page, request }) => {
  const slug = `app-invocation-${randomUUID().slice(0, 8)}`
  const manifestDocument = await createDocument(request, {
    title: 'Mini-app manifest fixture',
    content: JSON.stringify(manifest),
    content_type: 'text/markdown',
    path: `apps/${slug}-manifest.md`,
  })
  const appDocument = await createDocument(request, {
    title: 'Mini-app HTML fixture',
    content: appHtml,
    content_type: 'text/html',
    path: `apps/${slug}.html`,
  })
  const publication = await request.post('/api/v1/publications', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: {
      document_id: appDocument.document_id,
      slug,
      access_policy: 'public',
      app_manifest: {
        document_id: manifestDocument.document_id,
        revision_id: manifestDocument.current_revision_id,
      },
    },
  })
  expect(publication.ok(), await publication.text()).toBeTruthy()

  const invocationBodies: unknown[] = []
  await page.route('**/api/v1/apps/*/invoke', async (route) => {
    expect(route.request().headers()['x-sangam-app-invoke']).toBe('1')
    invocationBodies.push(route.request().postDataJSON())
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        kind: 'openrouter_decisions',
        model: 'openai/gpt-6-luna-decisions-fake',
        answers: {
          coverage: {
            type: 'choice',
            choice: 'covered',
            confidence: 0.95,
            probabilities: { covered: 0.95, not_covered: 0.02, unsure: 0.03 },
          },
        },
      }),
    })
  })

  await page.goto(`/p/${slug}`)
  const frame = page.frameLocator('iframe[title="Interactive HTML publication"]')
  await expect(page.locator('iframe[title="Interactive HTML publication"]')).toHaveAttribute(
    'sandbox',
    'allow-scripts',
  )
  await frame.locator('#check').click()
  await expect(frame.locator('#verdict')).toHaveText('covered')
  expect(invocationBodies).toEqual([{ input: { purchase_text: 'running shoes' } }])
})

async function createDocument(
  request: APIRequestContext,
  data: {
    title: string
    content: string
    content_type: 'text/markdown' | 'text/html'
    path: string
  },
) {
  const response = await request.post('/api/v1/documents', {
    headers: { 'Idempotency-Key': randomUUID() },
    data,
  })
  expect(response.ok(), await response.text()).toBeTruthy()
  // SAFETY: POST /api/v1/documents returns document entity with document_id and current_revision_id
  return (await response.json()) as { document_id: string; current_revision_id: string }
}
