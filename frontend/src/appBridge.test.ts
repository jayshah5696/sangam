// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AppInvocationResponse } from './api'
import { attachAppBridge } from './appBridge'

type BridgeTestMessage = {
  type: string
  version: number
  requestId: string
  input: Record<string, string | number | boolean | string[]>
}

function iframeTarget() {
  const iframe = document.createElement('iframe')
  document.body.appendChild(iframe)
  const target = iframe.contentWindow
  if (!target) throw new Error('iframe did not create a content window')
  return { iframe, target }
}

function message(data: BridgeTestMessage, source: Window) {
  return new MessageEvent('message', {
    data,
    origin: 'null',
    source,
  })
}

function invokeMessage(requestId: string, input: BridgeTestMessage['input']) {
  return {
    type: 'sangam.appBridge/invoke',
    version: 1,
    requestId,
    input,
  }
}

function response(): AppInvocationResponse {
  return {
    kind: 'openrouter_decisions',
    model: 'openai/gpt-6-luna-decisions',
    answers: {
      coverage: {
        type: 'choice',
        choice: 'covered',
        probabilities: { covered: 0.9 },
      },
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('attachAppBridge', () => {
  it('ignores invoke messages from another source', () => {
    const { iframe } = iframeTarget()
    const invokeApp = vi.fn()
    const cleanup = attachAppBridge({ iframe, slug: 'lsa', invokeApp })

    window.dispatchEvent(message(invokeMessage('request-1', {}), window))
    expect(invokeApp).not.toHaveBeenCalled()
    cleanup()
  })

  it('forwards a valid invoke and correlates the result', async () => {
    const { iframe, target } = iframeTarget()
    const postMessage = vi.spyOn(target, 'postMessage')
    const invokeApp = vi.fn().mockResolvedValue(response())
    const cleanup = attachAppBridge({ iframe, slug: 'lsa', publicationToken: 'token', invokeApp })

    window.dispatchEvent(message(invokeMessage('request-1', { purchase_text: 'running shoes' }), target))
    await vi.waitFor(() => expect(invokeApp).toHaveBeenCalledOnce())
    expect(invokeApp).toHaveBeenCalledWith(
      'lsa',
      { purchase_text: 'running shoes' },
      'token',
      expect.any(AbortSignal),
    )
    await vi.waitFor(() => {
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'sangam.appBridge/result',
          requestId: 'request-1',
          ok: true,
        }),
        '*',
      )
    })
    cleanup()
  })

  it('rejects a duplicate active request ID', async () => {
    const { iframe, target } = iframeTarget()
    const postMessage = vi.spyOn(target, 'postMessage')
    const invokeApp = vi.fn().mockReturnValue(new Promise(() => {}))
    const cleanup = attachAppBridge({ iframe, slug: 'lsa', invokeApp })
    const first = message(invokeMessage('request-1', {}), target)
    const duplicate = message(invokeMessage('request-1', {}), target)

    window.dispatchEvent(first)
    window.dispatchEvent(duplicate)
    await vi.waitFor(() => {
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: 'validation_error' }),
        }),
        '*',
      )
    })
    expect(invokeApp).toHaveBeenCalledTimes(1)
    cleanup()
  })

  it('returns a validation error for invalid input', async () => {
    const { iframe, target } = iframeTarget()
    const postMessage = vi.spyOn(target, 'postMessage')
    const invokeApp = vi.fn()
    const cleanup = attachAppBridge({ iframe, slug: 'lsa', invokeApp })

    window.dispatchEvent(message(invokeMessage('request-1', { purchase_text: ['nested'] }), target))
    await vi.waitFor(() => {
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: 'validation_error' }),
        }),
        '*',
      )
    })
    expect(invokeApp).not.toHaveBeenCalled()
    cleanup()
  })

  it('ignores null-source messages even when the origin is null', () => {
    const { iframe } = iframeTarget()
    const invokeApp = vi.fn()
    const cleanup = attachAppBridge({ iframe, slug: 'lsa', invokeApp })

    window.dispatchEvent(
      new MessageEvent('message', {
        data: invokeMessage('request-1', {}),
        origin: 'null',
        source: null,
      }),
    )
    expect(invokeApp).not.toHaveBeenCalled()
    cleanup()
  })

  it('rejects oversized input before calling the API', async () => {
    const { iframe, target } = iframeTarget()
    const postMessage = vi.spyOn(target, 'postMessage')
    const invokeApp = vi.fn()
    const cleanup = attachAppBridge({ iframe, slug: 'lsa', invokeApp })

    window.dispatchEvent(message(invokeMessage('request-1', { purchase_text: 'x'.repeat(17_000) }), target))
    await vi.waitFor(() => {
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: 'validation_error' }),
        }),
        '*',
      )
    })
    expect(invokeApp).not.toHaveBeenCalled()
    cleanup()
  })
})
