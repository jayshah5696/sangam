import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { IndexedDbDraftStorage } from './draftStorage'

type Listener = (() => void) | null

class FakeTransaction {
  readonly error = null
  oncomplete: Listener = null
  constructor() {
    queueMicrotask(() => this.oncomplete?.())
  }
  objectStore() {
    const request = { result: undefined, error: null, onerror: null }
    return { get: () => request, put: () => request, delete: () => request }
  }
}

class FakeConnection {
  onclose: Listener = null
  onversionchange: Listener = null
  close = vi.fn()
  transaction = () => new FakeTransaction()
}

class FakeOpenRequest {
  readonly result = new FakeConnection()
  readonly error = null
  onsuccess: Listener = null
  onerror: Listener = null
  onblocked: Listener = null
  onupgradeneeded: Listener = null
}

let requests: FakeOpenRequest[]
let outcome: 'success' | 'blocked'
let storage: IndexedDbDraftStorage

beforeEach(async () => {
  requests = []
  outcome = 'success'
  vi.resetModules()
  vi.stubGlobal('indexedDB', {
    open: () => {
      const request = new FakeOpenRequest()
      requests.push(request)
      const blocked = outcome === 'blocked'
      queueMicrotask(() => (blocked ? request.onblocked?.() : request.onsuccess?.()))
      return request
    },
  })
  const module = await import('./draftStorage')
  storage = new module.IndexedDbDraftStorage()
})

afterEach(() => vi.unstubAllGlobals())

function requestAt(index: number) {
  const request = requests[index]
  if (!request) throw new Error(`Connection ${index} was not opened`)
  return request
}

it('shares one connection', async () => {
  await storage.delete('doc-1')
  await storage.get('doc-1')
  expect(requests).toHaveLength(1)
})

it('opens a new connection after the browser closes the old one', async () => {
  await storage.delete('doc-1')
  requestAt(0).result.onclose?.()
  await storage.delete('doc-1')
  expect(requests).toHaveLength(2)
})

it('gives way to an upgrade in another tab', async () => {
  await storage.delete('doc-1')
  requestAt(0).result.onversionchange?.()
  expect(requestAt(0).result.close).toHaveBeenCalledOnce()
  await storage.delete('doc-1')
  expect(requests).toHaveLength(2)
})

it('fails when another tab blocks it, and a retry opens again', async () => {
  outcome = 'blocked'
  await expect(storage.delete('doc-1')).rejects.toThrow('blocking browser draft storage')
  requestAt(0).onsuccess?.()
  expect(requestAt(0).result.close).toHaveBeenCalledOnce()

  outcome = 'success'
  await expect(storage.delete('doc-1')).resolves.toBeUndefined()
})
