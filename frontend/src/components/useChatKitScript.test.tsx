// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { CHATKIT_SCRIPT_SRC, useChatKitScript } from './useChatKitScript'

const tags = () => [...document.querySelectorAll<HTMLScriptElement>(`script[src="${CHATKIT_SCRIPT_SRC}"]`)]

function currentTag() {
  const [tag] = tags()
  if (!tag) throw new Error('No ChatKit script tag')
  return tag
}

afterEach(() => {
  cleanup()
  for (const tag of tags()) tag.remove()
})

it('replaces a tag that failed for an earlier panel instead of waiting for it', () => {
  const first = renderHook(() => useChatKitScript(true))
  const failed = currentTag()
  first.unmount()
  failed.dispatchEvent(new Event('error'))

  const second = renderHook(() => useChatKitScript(true))
  expect(second.result.current.status).toBe('loading')
  expect(tags()).toHaveLength(1)
  expect(currentTag()).not.toBe(failed)
  act(() => void currentTag().dispatchEvent(new Event('error')))
  expect(second.result.current.status).toBe('error')
})

it('is ready when ChatKit was defined before the panel was enabled', async () => {
  const waiting = renderHook(() => useChatKitScript(true))
  const late = renderHook(({ enabled }) => useChatKitScript(enabled), { initialProps: { enabled: false } })
  expect(late.result.current.status).toBe('loading')

  customElements.define('openai-chatkit', class extends HTMLElement {})
  late.rerender({ enabled: true })
  expect(late.result.current.status).toBe('ready')
  await waitFor(() => expect(waiting.result.current.status).toBe('ready'))
})
