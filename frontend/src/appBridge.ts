import { z } from 'zod'

import {
  api,
  ApiError,
  appInvocationInputSchema,
  type AppInvocationInput,
  type AppInvocationResponse,
} from './api'

const invokeMessageSchema = z
  .object({
    type: z.literal('sangam.appBridge/invoke'),
    version: z.literal(1),
    requestId: z.string().min(8).max(120),
    input: z.unknown(),
  })
  .strict()

export type InvokeApp = (
  slug: string,
  input: AppInvocationInput,
  token?: string,
  signal?: AbortSignal,
) => Promise<AppInvocationResponse>

function validInputSize(input: AppInvocationInput): boolean {
  return Object.keys(input).length <= 16 && new TextEncoder().encode(JSON.stringify(input)).length <= 16_384
}

function postResult(
  iframe: HTMLIFrameElement,
  requestId: string,
  result:
    { ok: true; response: AppInvocationResponse } | { ok: false; error: { code: string; message: string } },
): void {
  iframe.contentWindow?.postMessage(
    {
      type: 'sangam.appBridge/result',
      version: 1,
      requestId,
      ...result,
    },
    '*',
  )
}

export function attachAppBridge({
  iframe,
  slug,
  publicationToken,
  invokeApp = api.invokeApp,
}: {
  iframe: HTMLIFrameElement
  slug: string
  publicationToken?: string
  invokeApp?: InvokeApp
}): () => void {
  let disposed = false
  const pending = new Map<string, { controller: AbortController; timeout: number }>()

  const finish = (requestId: string) => {
    const item = pending.get(requestId)
    if (item) {
      window.clearTimeout(item.timeout)
      pending.delete(requestId)
    }
  }

  const listener = (event: MessageEvent) => {
    if (disposed || !iframe.contentWindow || event.source !== iframe.contentWindow || event.origin !== 'null')
      return
    const invoke = invokeMessageSchema.safeParse(event.data)
    if (!invoke.success) return
    const { requestId } = invoke.data
    if (pending.has(requestId)) {
      postResult(iframe, requestId, {
        ok: false,
        error: { code: 'validation_error', message: 'Mini-app request ID is already active.' },
      })
      return
    }
    const inputResult = appInvocationInputSchema.safeParse(invoke.data.input)
    if (!inputResult.success) {
      postResult(iframe, requestId, {
        ok: false,
        error: { code: 'validation_error', message: 'Mini-app input is invalid.' },
      })
      return
    }
    const input = inputResult.data
    if (!validInputSize(input)) {
      postResult(iframe, requestId, {
        ok: false,
        error: { code: 'validation_error', message: 'Mini-app input is too large.' },
      })
      return
    }
    if (pending.size >= 4) {
      postResult(iframe, requestId, {
        ok: false,
        error: { code: 'rate_limited', message: 'Too many mini-app requests are active.' },
      })
      return
    }
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 35_000)
    pending.set(requestId, { controller, timeout })
    void invokeApp(slug, input, publicationToken, controller.signal)
      .then((response) => {
        if (!disposed) postResult(iframe, requestId, { ok: true, response })
      })
      .catch((error) => {
        if (disposed) return
        const code = error instanceof ApiError ? error.code : 'request_failed'
        const message = error instanceof Error ? error.message : 'Mini-app invocation failed.'
        postResult(iframe, requestId, {
          ok: false,
          error: { code, message },
        })
      })
      .finally(() => finish(requestId))
  }

  window.addEventListener('message', listener)
  return () => {
    disposed = true
    window.removeEventListener('message', listener)
    for (const item of pending.values()) {
      window.clearTimeout(item.timeout)
      item.controller.abort()
    }
    pending.clear()
  }
}
