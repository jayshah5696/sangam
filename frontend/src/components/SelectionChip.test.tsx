// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@openai/chatkit-react', () => ({
  ChatKit: () => null,
  useChatKit: () => ({ control: {} }),
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => () => {} }))
vi.mock('../theme', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../theme')>()),
  useTheme: () => ({ preferences: { theme: 'river' } }),
  themeMode: () => 'light',
}))
vi.mock('./RevisionMergeView', () => ({ RevisionMergeView: () => null }))

import { hasMountedChatInterface, SelectionChip } from './ChatPanel'

afterEach(cleanup)

describe('hasMountedChatInterface', () => {
  it('does not accept an empty ChatKit shadow root as usable', () => {
    const host = document.createElement('openai-chatkit')
    const root = host.attachShadow({ mode: 'open' })
    root.innerHTML = '<style>:host { display: block; }</style>'
    expect(hasMountedChatInterface(host)).toBe(false)
  })

  it.each(['<iframe></iframe>', '<div class="ck-wrapper"></div>', '<textarea></textarea>'])(
    'accepts mounted ChatKit UI: %s',
    (markup) => {
      const host = document.createElement('openai-chatkit')
      host.attachShadow({ mode: 'open' }).innerHTML = markup
      expect(hasMountedChatInterface(host)).toBe(true)
    },
  )
})

describe('SelectionChip', () => {
  it('renders nothing when there is no selection', () => {
    const { container } = render(<SelectionChip selectedText="" />)
    expect(container.firstChild).toBeNull()
  })

  it('shows the exact character count and the sent text for a small selection', () => {
    render(<SelectionChip selectedText={'# Beta\nhello'} />)
    expect(screen.getByText('Using 12 selected characters')).toBeTruthy()
    expect(document.querySelector('.chat-selection-chip-preview')?.textContent).toBe('# Beta\nhello')
    expect(screen.queryByText(/first/)).toBeNull()
  })

  it('announces truncation and only previews the first 20,000 characters', () => {
    const long = 'x'.repeat(25_000)
    render(<SelectionChip selectedText={long} />)
    expect(screen.getByText('Using the first 20,000 of 25,000 selected characters')).toBeTruthy()
    const preview = document.querySelector('.chat-selection-chip-preview')
    expect(preview?.textContent?.length).toBe(20_000)
  })
})
