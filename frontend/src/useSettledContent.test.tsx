// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useSettledContent } from './useSettledContent'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('follows short text at once and long text only after typing pauses', () => {
  const long = 'x'.repeat(50_000)
  const { result, rerender } = renderHook(({ content }) => useSettledContent(content), {
    initialProps: { content: 'short' },
  })
  rerender({ content: 'short!' })
  expect(result.current).toBe('short!')
  act(() => void vi.runAllTimers())

  rerender({ content: long })
  expect(result.current).toBe('short!')
  act(() => void vi.advanceTimersByTime(100))
  rerender({ content: `${long}y` })
  act(() => void vi.advanceTimersByTime(100))
  expect(result.current).toBe('short!')
  act(() => void vi.advanceTimersByTime(50))
  expect(result.current).toBe(`${long}y`)
})
