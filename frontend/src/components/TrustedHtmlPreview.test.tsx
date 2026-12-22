// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TrustedHtmlPreview } from './TrustedHtmlPreview'

afterEach(cleanup)

const grant = {
  url: 'https://preview.example.test/trusted-preview/',
  token: 'v1.secret-token',
  expires_at: '2030-01-01T00:00:00Z',
}

function preview(revisionId: string, token = grant.token) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <TrustedHtmlPreview revisionId={revisionId} grant={{ ...grant, token }} title="Preview" />
    </QueryClientProvider>
  )
}

function watchFrame() {
  const frame = screen.getByTitle<HTMLIFrameElement>('Preview')
  const postMessage = vi.fn()
  Object.defineProperty(frame, 'contentWindow', { value: { postMessage }, configurable: true })
  return { frame, postMessage }
}

it('hands the token to a frame once and keeps it out of the URL', () => {
  const view = render(preview('rev_1'))
  const { frame, postMessage } = watchFrame()
  expect(frame.src).toBe(grant.url)

  fireEvent.load(frame)
  fireEvent.load(frame)
  view.rerender(preview('rev_1', 'v1.renewed-token'))
  fireEvent.load(frame)
  expect(postMessage.mock.calls).toEqual([[{ type: 'sangam.preview/grant', token: grant.token }, '*']])
})

it('grants the new frame of another revision', () => {
  const view = render(preview('rev_1'))
  fireEvent.load(watchFrame().frame)
  view.rerender(preview('rev_2', 'v1.second-token'))
  const { frame, postMessage } = watchFrame()
  fireEvent.load(frame)
  expect(postMessage).toHaveBeenCalledExactlyOnceWith(
    { type: 'sangam.preview/grant', token: 'v1.second-token' },
    '*',
  )
})
