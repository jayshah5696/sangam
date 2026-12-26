// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { Client, type McpSubscription } from '@modelcontextprotocol/client'
import { AppBridge } from '@modelcontextprotocol/ext-apps/app-bridge'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Workspace } from './contracts'
import { deferred, failure, makeDocument, makeWorkspace, reply } from './testing'

let unmount = () => {}
beforeEach(() => {
  vi.resetModules()
  const stored = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  })
  window.history.replaceState(null, '', '/')
  Object.defineProperty(HTMLIFrameElement.prototype, 'sandbox', {
    configurable: true,
    value: { add: () => {} },
  })
})
afterEach(() => {
  act(() => unmount())
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const flush = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
const frame = () => document.querySelector('iframe')
async function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
  await flush()
}

function makeWatch() {
  const closed = deferred<'local'>()
  const close = vi.fn(async () => closed.resolve('local'))
  return { honoredFilter: {}, closed: closed.promise, close } satisfies McpSubscription
}

const first = makeWorkspace()
const second = makeWorkspace({ workspace_id: 'w2', document: makeDocument('d2', 'Second', 'Second text') })

/** Connects the host and opens the first workspace from its layout link. */
async function setup() {
  const watches: ReturnType<typeof makeWatch>[] = []
  const present = vi.fn(async () => reply(first))
  const interact = vi.fn(async () => reply(first))
  const listen = vi.spyOn(Client.prototype, 'listen').mockImplementation(async () => {
    const watch = makeWatch()
    watches.push(watch)
    return watch
  })
  const readResource = vi.spyOn(Client.prototype, 'readResource')
  readResource.mockResolvedValue({
    contents: [{ uri: 'ui://sangam/document-workspace.html', text: '<html><head></head></html>' }],
    ttlMs: 0,
    cacheScope: 'private',
  })
  vi.spyOn(Client.prototype, 'connect').mockResolvedValue()
  vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [], ttlMs: 0, cacheScope: 'private' })
  vi.spyOn(Client.prototype, 'getServerCapabilities').mockReturnValue({ resources: { subscribe: true } })
  vi.spyOn(Client.prototype, 'callTool').mockImplementation(({ name }) =>
    name === 'present' ? present() : interact(),
  )
  const closeClient = vi.spyOn(Client.prototype, 'close').mockResolvedValue()
  const teardown = vi.spyOn(AppBridge.prototype, 'teardownResource').mockResolvedValue({})
  const connectBridge = vi.spyOn(AppBridge.prototype, 'connect').mockResolvedValue()
  const closeBridge = vi.spyOn(AppBridge.prototype, 'close').mockResolvedValue()

  window.history.replaceState(null, '', '/?layout=l1')
  document.body.innerHTML = '<div id="root"></div>'
  await act(async () => {
    const module = await import('./host')
    unmount = () => module.hostRoot.unmount()
  })
  fireEvent.change(screen.getByLabelText('Sangam API key'), { target: { value: 'key' } })
  await click('Connect')
  /** Sends a tool call from the App frame that was opened at the given position. */
  async function callFrom(index: number, workspace: Workspace) {
    interact.mockResolvedValueOnce(reply(workspace))
    const bridge = connectBridge.mock.contexts[index]
    if (!(bridge instanceof AppBridge) || !bridge.oncalltool)
      throw new Error('The bridge has no tool handler.')
    // SAFETY: The host handler reads only the call parameters.
    await bridge.oncalltool({ name: 'mcp_app' }, {} as Parameters<typeof bridge.oncalltool>[1])
    await flush()
  }
  return { watches, present, listen, readResource, teardown, closeBridge, closeClient, callFrom }
}

const openWorkspace = () => new URL(location.href).searchParams.get('workspace')

it('keeps the live subscription and frame when the App refuses teardown', async () => {
  const host = await setup()
  const opened = frame()
  host.teardown.mockRejectedValueOnce(new Error('Finish the new document first.'))
  await click('Reopen app')
  expect(screen.getByText('Finish the new document first.')).toBeTruthy()
  expect(host.watches).toHaveLength(1)
  expect(host.watches[0]?.close).not.toHaveBeenCalled()
  expect(frame()).toBe(opened)
  expect(host.present).toHaveBeenCalledOnce()

  await host.callFrom(0, second)
  expect(openWorkspace()).toBe('w2')
})

it.each(['present', 'resource'] as const)(
  'removes the frozen frame when the %s request fails after teardown, then reopens',
  async (step) => {
    const host = await setup()
    if (step === 'present') host.present.mockResolvedValueOnce(failure('unavailable', 'Load failed.'))
    else host.readResource.mockRejectedValueOnce(new Error('Load failed.'))
    await click('Reopen app')
    expect(screen.getByText('Load failed.')).toBeTruthy()
    expect(frame()).toBeNull()
    expect(screen.getByText('Open a document')).toBeTruthy()
    expect(host.watches[0]?.close).toHaveBeenCalledOnce()
    expect(host.closeBridge).toHaveBeenCalledOnce()

    await click('Reopen app')
    expect(host.teardown).toHaveBeenCalledOnce()
    expect(frame()).not.toBeNull()
    expect(screen.queryByText('Open a document')).toBeNull()
  },
)

it('keeps the outgoing frame visible until its replacement is ready', async () => {
  const host = await setup()
  const opened = frame()
  const presenting = deferred<ReturnType<typeof reply>>()
  host.present.mockReturnValueOnce(presenting.promise)
  await click('Reopen app')
  expect(frame()).toBe(opened)
  expect(screen.queryByText('Open a document')).toBeNull()
  presenting.resolve(reply(first))
  await flush()
  expect(frame()).not.toBe(opened)
})

it('closes a subscription that loses the race to a newer workspace', async () => {
  const host = await setup()
  const slow = deferred<McpSubscription>()
  host.listen.mockReturnValueOnce(slow.promise)
  await host.callFrom(0, second)
  await host.callFrom(0, first)
  await host.callFrom(0, second)
  const loser = makeWatch()
  slow.resolve(loser)
  await flush()
  expect(loser.close).toHaveBeenCalledOnce()
  const live = host.watches.filter((watch) => watch.close.mock.calls.length === 0)
  expect(live).toEqual([host.watches.at(-1)])
})

it('ignores a late reply from a replaced App', async () => {
  const host = await setup()
  await click('Reopen app')
  await host.callFrom(0, second)
  expect(openWorkspace()).toBe('w1')
  await host.callFrom(1, second)
  expect(openWorkspace()).toBe('w2')
})

it('closes the subscription, bridge, and client on unmount', async () => {
  const host = await setup()
  act(() => unmount())
  await flush()
  expect(host.watches[0]?.close).toHaveBeenCalledOnce()
  expect(host.closeBridge).toHaveBeenCalledOnce()
  expect(host.closeClient).toHaveBeenCalledOnce()
})
