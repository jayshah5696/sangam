// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { DebouncedStorageWriter } from './debouncedStorage'

afterEach(() => vi.useRealTimers())

describe('DebouncedStorageWriter', () => {
  it('coalesces rapid layout updates and flushes the latest state', async () => {
    vi.useFakeTimers()
    const storage = { setItem: vi.fn() }
    const writer = new DebouncedStorageWriter(storage, 'layout', 100)

    writer.schedule({ ratio: 40 })
    writer.schedule({ ratio: 45 })
    writer.schedule({ ratio: 50 })
    await vi.advanceTimersByTimeAsync(99)
    expect(storage.setItem).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(storage.setItem).toHaveBeenCalledOnce()
    expect(storage.setItem).toHaveBeenCalledWith('layout', JSON.stringify({ ratio: 50 }))
  })

  it('flushes a pending update synchronously when disposed', () => {
    vi.useFakeTimers()
    const storage = { setItem: vi.fn() }
    const writer = new DebouncedStorageWriter(storage, 'layout')
    writer.schedule({ activeGroupId: 'group-2' })
    writer.dispose()
    expect(storage.setItem).toHaveBeenCalledOnce()
  })

  it('reports a refused write and tries it again on the next flush', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const quota = new DOMException('full', 'QuotaExceededError')
    const storage = {
      setItem: vi.fn().mockImplementationOnce(() => {
        throw quota
      }),
    }
    const writer = new DebouncedStorageWriter(storage, 'layout', 100)
    writer.schedule({ ratio: 40 })
    await vi.advanceTimersByTimeAsync(100)
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('layout'), quota)

    writer.flush()
    writer.flush()
    expect(storage.setItem).toHaveBeenCalledTimes(2)
    expect(storage.setItem).toHaveBeenLastCalledWith('layout', JSON.stringify({ ratio: 40 }))
    warn.mockRestore()
  })
})
