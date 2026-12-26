// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { UseChatKitOptions } from '@openai/chatkit-react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JsonPayload } from '../api'

const state = vi.hoisted(() => ({
  // SAFETY: the null placeholder is replaced by the options ChatPanel passes to useChatKit.
  options: null as UseChatKitOptions | null,
  autonomyMode: 'review',
  sendUserMessage: vi.fn(async () => {}),
  createChatTurnContext: vi.fn(async () => ({ context_id: 'ctx_1' })),
}))

vi.mock('@openai/chatkit-react', () => ({
  ChatKit: () => null,
  useChatKit: (options: UseChatKitOptions) => {
    state.options = options
    return { control: {}, sendUserMessage: state.sendUserMessage }
  },
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('../theme', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../theme')>()),
  useTheme: () => ({ preferences: { theme: 'river' } }),
  themeMode: () => 'light',
  uiFonts: [],
}))
vi.mock('./RevisionMergeView', () => ({ RevisionMergeView: () => null }))
vi.mock('./useChatKitScript', () => ({ useChatKitScript: () => ({ status: 'ready', retry: vi.fn() }) }))
vi.mock('./ChatInstructions', () => ({ ChatInstructions: () => null }))
vi.mock('./ChatEffectTray', () => ({ ChatEffectTray: () => null, DurableEffectStatus: () => null }))
vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  api: {
    chatConfig: async () => ({
      transport_status: 'ready',
      inference_enabled: true,
      autonomy_mode: state.autonomyMode,
      available_models: [],
      domain_key: 'local-dev',
    }),
    listOpenChatProposals: async () => [],
    createChatTurnContext: state.createChatTurnContext,
  },
}))

import { ChatPanel } from './ChatPanel'

class MemoryStorage implements Storage {
  private values = new Map<string, string>()
  get length() {
    return this.values.size
  }
  clear() {
    this.values.clear()
  }
  getItem(key: string) {
    return this.values.get(key) ?? null
  }
  key(index: number) {
    return [...this.values.keys()][index] ?? null
  }
  removeItem(key: string) {
    this.values.delete(key)
  }
  setItem(key: string, value: string) {
    this.values.set(key, value)
  }
}

beforeEach(() => {
  Object.defineProperty(window, 'localStorage', { value: new MemoryStorage(), configurable: true })
})

afterEach(() => {
  cleanup()
  state.options = null
  state.autonomyMode = 'review'
  state.sendUserMessage.mockClear()
})

async function mountChat() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatPanel />
    </QueryClientProvider>,
  )
  await waitFor(() => expect(state.options).not.toBeNull())
}

async function click(type: string, payload?: Record<string, JsonPayload>) {
  await act(async () => {
    await state.options?.widgets?.onAction?.(
      { type, payload },
      { id: 'msg_1', widget: { type: 'Basic', children: [] } },
    )
  })
}

describe('composer footer', () => {
  it.each([
    ['review', true],
    ['private', false],
    ['workspace', false],
  ])('promises reviewed edits only when that is true: %s', async (mode, promised) => {
    state.autonomyMode = mode
    await mountChat()
    expect(state.options?.disclaimer !== undefined).toBe(promised)
  })
})

describe('clarification choices', () => {
  it('sends the clicked choice as an ordinary user message', async () => {
    await mountChat()

    await click('sangam.answer', { text: 'Launch retro' })

    expect(state.sendUserMessage).toHaveBeenCalledExactlyOnceWith({ text: 'Launch retro' })
  })

  it('ignores a click while a response is streaming', async () => {
    await mountChat()

    act(() => state.options?.onResponseStart?.())
    await click('sangam.answer', { text: 'Launch retro' })
    expect(state.sendUserMessage).not.toHaveBeenCalled()

    act(() => state.options?.onResponseEnd?.())
    await click('sangam.answer', { text: 'Launch retro' })
    expect(state.sendUserMessage).toHaveBeenCalledOnce()
  })

  it('ignores other actions and unusable payloads', async () => {
    await mountChat()

    await click('sangam.approve', { text: 'yes' })
    await click('sangam.answer', { text: '' })
    await click('sangam.answer')

    expect(state.sendUserMessage).not.toHaveBeenCalled()
  })
})

describe('turn context', () => {
  it('tells the server the browser timezone when a turn starts', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}')),
    )
    await mountChat()

    await act(async () => {
      const api = state.options?.api
      if (api && 'fetch' in api) {
        await api.fetch?.('/api/v1/chatkit', { method: 'POST', body: '{"type":"threads.create"}' })
      }
    })

    expect(state.createChatTurnContext).toHaveBeenCalledWith(
      expect.objectContaining({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
    )
    vi.unstubAllGlobals()
  })
})

describe('turn state', () => {
  const working = () => screen.queryByText('The AI is working')

  async function sendTurn() {
    const api = state.options?.api
    if (!api || !('fetch' in api)) throw new Error('No ChatKit fetch')
    await api
      .fetch?.('/api/v1/chatkit', { method: 'POST', body: '{"type":"threads.create"}' })
      ?.catch(() => undefined)
  }

  const startTurn = () => act(sendTurn)

  afterEach(() => vi.unstubAllGlobals())

  it('shows the run while an answer streams, and ends it with the answer', async () => {
    vi.stubGlobal('fetch', async () => new Response('{}'))
    await mountChat()
    await startTurn()
    expect(working()).toBeTruthy()
    act(() => state.options?.onResponseEnd?.())
    expect(working()).toBeNull()
  })

  it.each([
    ['the network fails', async () => Promise.reject(new TypeError('Failed to fetch'))],
    ['the server refuses the turn', async () => new Response('{}', { status: 503 })],
  ])('ends the run when %s', async (_name, fetchTurn) => {
    vi.stubGlobal('fetch', fetchTurn)
    await mountChat()
    await startTurn()
    expect(working()).toBeNull()
    await click('sangam.answer', { text: 'Try again' })
    expect(state.sendUserMessage).toHaveBeenCalledOnce()
  })

  it('ends the run when the turn context cannot be created', async () => {
    const fetchTurn = vi.fn()
    vi.stubGlobal('fetch', fetchTurn)
    state.createChatTurnContext.mockRejectedValueOnce(new Error('unavailable'))
    await mountChat()
    await startTurn()
    expect(fetchTurn).not.toHaveBeenCalled()
    expect(working()).toBeNull()
  })

  it('ends the run when ChatKit reports an error', async () => {
    await mountChat()
    act(() => state.options?.onResponseStart?.())
    expect(working()).toBeTruthy()
    act(() => state.options?.onError?.({ error: new Error('stream lost') }))
    expect(working()).toBeNull()
  })

  it('does not send a turn that was stopped while its context was prepared', async () => {
    const fetchTurn = vi.fn(async (_input: string, init?: RequestInit) => {
      init?.signal?.throwIfAborted()
      return new Response('{}')
    })
    vi.stubGlobal('fetch', fetchTurn)
    let finishContext: (context: { context_id: string }) => void = () => undefined
    state.createChatTurnContext.mockReturnValueOnce(new Promise((resolve) => (finishContext = resolve)))
    await mountChat()
    let turn: Promise<void> | undefined
    act(() => {
      turn = sendTurn()
    })
    act(() => screen.getByRole('button', { name: 'Stop' }).click())
    await act(async () => {
      finishContext({ context_id: 'ctx_2' })
      await turn
    })
    expect(working()).toBeNull()
    expect(fetchTurn.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  })
})
