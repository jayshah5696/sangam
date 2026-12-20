import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import path from 'node:path'

import { expect, test as base, type Locator } from '@playwright/test'

type SeededWorkspace = {
  documentId: string
  documentTitle: string
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      // SAFETY: a TCP server bound to a host and port reports AddressInfo, never a pipe name
      const { port } = server.address() as AddressInfo
      server.close(() => resolve(port))
    })
  })
}

async function waitForReadiness(origin: string, exited: () => string | undefined) {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    const failure = exited()
    if (failure) throw new Error(`E2E server exited before readiness: ${failure}`)
    const ready = await fetch(`${origin}/api/v1/readiness`).then(
      (response) => response.ok,
      () => false,
    )
    if (ready) return
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`E2E server at ${origin} was not ready within 120s`)
}

/**
 * One isolated Sangam server per Playwright worker. Each server gets its own port,
 * database, and workspace, so workers run in parallel without sharing state.
 */
export const test = base.extend<{ seededWorkspace: SeededWorkspace }, { backendOrigin: string }>({
  backendOrigin: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, provide, workerInfo) => {
      const port = await freePort()
      const origin = `http://127.0.0.1:${port}`
      const log = createWriteStream(
        path.join(workerInfo.project.outputDir, `e2e-server-${workerInfo.workerIndex}.log`),
      )
      const server = spawn('bash', ['scripts/run-e2e-server.sh'], {
        cwd: path.resolve(import.meta.dirname, '..'),
        env: { ...process.env, SANGAM_E2E_PORT: String(port) },
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      server.stdout.pipe(log)
      server.stderr.pipe(log)
      let exitReason: string | undefined
      server.once('exit', (code, signal) => (exitReason = `code ${code}, signal ${signal}`))
      await waitForReadiness(origin, () => exitReason)

      await provide(origin)

      if (!exitReason && server.pid) {
        const exited = new Promise((resolve) => server.once('exit', resolve))
        process.kill(-server.pid, 'SIGTERM')
        await exited
      }
      log.end()
    },
    { scope: 'worker', timeout: 150_000 },
  ],
  baseURL: async ({ backendOrigin }, provide) => provide(backendOrigin),
  seededWorkspace: async ({ request }, provide) => {
    const suffix = randomUUID().slice(0, 8)
    const documentTitle = `Crisp workspace ${suffix}`
    const document = await request.post('/api/v1/documents', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: {
        title: documentTitle,
        content:
          '# Product review\n\nSangam keeps document state, citations, and proposed changes visible.\n\n## Next decision\n\nReview the pending work before publishing.',
        content_type: 'text/markdown',
      },
    })
    expect(document.ok(), await document.text()).toBeTruthy()
    // SAFETY: POST /api/v1/documents returns document entity containing document_id
    const payload = (await document.json()) as { document_id: string }

    await provide({ documentId: payload.document_id, documentTitle })
  },
})

/**
 * Open something that may already be open. Wait until either its opener or its opened state
 * shows before deciding, so a slow first render is not mistaken for "already open".
 */
export async function openIfClosed(opener: Locator, opened: Locator) {
  await expect(opener.or(opened)).toBeVisible()
  if (await opener.isVisible()) await opener.click()
  await expect(opened).toBeVisible()
}

export { expect } from '@playwright/test'
