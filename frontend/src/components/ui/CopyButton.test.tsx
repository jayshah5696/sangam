// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CopyButton } from './CopyButton'

const writeText = vi.fn<(text: string) => Promise<void>>()

beforeEach(() => {
  vi.useFakeTimers()
  writeText.mockReset().mockResolvedValue()
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const button = () => screen.getByRole('button', { name: 'Copy link' })
const press = () => act(async () => void fireEvent.click(button()))

describe('CopyButton', () => {
  it('confirms a copy, then returns to its first state so the next copy is announced again', async () => {
    render(<CopyButton label="Copy link" value="one" />)
    await press()
    expect(writeText).toHaveBeenCalledWith('one')
    expect(screen.getByRole('status').textContent).toBe('Copied')
    act(() => void vi.advanceTimersByTime(2000))
    expect(screen.queryByRole('status')).toBeNull()
    expect(button().textContent).toBe('Copy')
  })

  it('does not claim that a new value was copied', async () => {
    const { rerender } = render(<CopyButton label="Copy link" value="one" />)
    await press()
    rerender(<CopyButton label="Copy link" value="two" />)
    expect(button().textContent).toBe('Copy')
  })

  it('reports a failed copy', async () => {
    writeText.mockRejectedValue(new Error('denied'))
    render(<CopyButton label="Copy link" value="one" />)
    await press()
    expect(screen.getByRole('alert').textContent).toBe('Could not copy')
  })
})
