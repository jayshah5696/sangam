// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { UseChatKitOptions } from '@openai/chatkit-react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChatEffect } from '../api'

const state = vi.hoisted(() => ({
  // SAFETY: the null placeholder is replaced by the options ChatPanel passes to useChatKit.
  options: null as UseChatKitOptions | null,
  mode: 'review',
  listChatEffects: vi.fn(),
  getChatEffect: vi.fn(),
  decideChatEffect: vi.fn(),
  acknowledgeChatEffects: vi.fn(),
}))

vi.mock('@openai/chatkit-react', () => ({
  ChatKit: () => null,
  useChatKit: (options: UseChatKitOptions) => {
    state.options = options
    return { control: {} }
  },
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => () => Promise.resolve() }))
vi.mock('../theme', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../theme')>()),
  useTheme: () => ({ preferences: { theme: 'river' } }),
  themeMode: () => 'light',
  uiFonts: [],
}))
vi.mock('./RevisionMergeView', () => ({ RevisionMergeView: () => null }))
vi.mock('./useChatKitScript', () => ({ useChatKitScript: () => ({ status: 'ready', retry: vi.fn() }) }))
vi.mock('./ChatInstructions', () => ({ ChatInstructions: () => null }))
vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  api: {
    chatConfig: async () => ({
      transport_status: 'ready',
      inference_enabled: true,
      autonomy_mode: state.mode,
      available_models: [],
      domain_key: 'local-dev',
    }),
    listChatProposals: async () => [],
    getChatEffectsSummary: async () => null,
    cancelChatRun: async () => ({ cancelled: true, run_id: null }),
    listChatEffects: state.listChatEffects,
    getChatEffect: state.getChatEffect,
    decideChatEffect: state.decideChatEffect,
    acknowledgeChatEffects: state.acknowledgeChatEffects,
  },
}))

import { ChatPanel } from './ChatPanel'

function effect(id: string, overrides: Partial<ChatEffect> = {}): ChatEffect {
  return {
    effect_id: id,
    thread_id: 'thread_1',
    requested_by: 'human:test',
    capability_id: 'create_document',
    capability_version: 1,
    argument_digest: 'digest',
    preview: { title: `Note ${id}`, content: 'Body', content_type: 'text/markdown' },
    effect_class: 'write',
    risk: 'workspace',
    status: 'pending_approval',
    expires_at: '2030-01-01T00:00:00Z',
    resource_type: null,
    resource_id: null,
    result: null,
    failure: null,
    created_at: '2026-01-01T00:00:00Z',
    decided_at: null,
    completed_at: null,
    ...overrides,
  }
}

const createdResult = {
  document_id: 'doc_new',
  title: 'Note eff_1',
  content_type: 'text/markdown',
  path: 'note.md',
  current_revision_id: 'rev-1',
  content: 'Body',
  content_hash: 'hash',
  size_bytes: 4,
  materialization_state: 'clean',
  file_hash: 'hash',
  deleted: false,
  created_by: 'human:test',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  updated_by: 'human:test',
  updated_by_name: 'Test',
  revision_summary: null,
  category: null,
  metadata_version: 1,
  trust_level: 'untrusted',
  trust_version: 0,
  tags: [],
  search_snippet: null,
  pdf_page_count: null,
  pdf_extraction_status: null,
  pdf_extraction_error: null,
  supersedes_document_id: null,
}

const completed = (id: string, threadId: string) => effect(id, { thread_id: threadId, status: 'completed' })

let attention: Record<string, ChatEffect[]>
let history: (threadId: string) => Promise<ChatEffect[]>

beforeEach(() => {
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  })
  vi.resetAllMocks()
  state.mode = 'review'
  attention = {}
  history = async () => []
  state.getChatEffect.mockImplementation(async (id: string) => effect(id))
  state.listChatEffects.mockImplementation(
    async (threadId: string, _statuses: string[] | undefined, options?: { view?: string }) =>
      options?.view === 'history' ? history(threadId) : (attention[threadId] ?? []),
  )
})

afterEach(() => {
  cleanup()
  state.options = null
  vi.unstubAllGlobals()
})

async function mountThread() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ChatPanel initialThreadId="thread_1" />
    </QueryClientProvider>,
  )
  await waitFor(() => expect(state.options).not.toBeNull())
}

const openThread = (threadId: string) => act(async () => state.options?.onThreadChange?.({ threadId }))

function openHistory() {
  const details = document.querySelector<HTMLDetailsElement>('.chat-effect-history-section')
  if (!details) throw new Error('No history section')
  details.open = true
  fireEvent(details, new Event('toggle'))
}

it('stops approving after one failure in YOLO mode and shows the review', async () => {
  state.mode = 'workspace'
  attention.thread_1 = [effect('eff_1')]
  state.decideChatEffect.mockRejectedValue(new Error('unavailable'))
  await mountThread()
  await screen.findByRole('button', { name: /cancel/i })
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)))
  expect(state.decideChatEffect).toHaveBeenCalledOnce()
  expect(state.listChatEffects.mock.calls.length).toBeLessThan(5)
})

it('shows what an effect produced only in its own thread', async () => {
  attention.thread_1 = [effect('eff_1')]
  let confirm: (decision: { client_result: typeof createdResult }) => void = () => undefined
  state.decideChatEffect.mockReturnValue(new Promise((resolve) => (confirm = resolve)))
  await mountThread()
  fireEvent.click(await screen.findByRole('button', { name: /^approve/i }))
  await openThread('thread_2')
  await act(async () => confirm({ client_result: createdResult }))
  expect(screen.queryByText('Document created')).toBeNull()
  await openThread('thread_1')
  expect(screen.getByText('Document created')).toBeTruthy()
})

it('ignores the history of a thread that is no longer open', async () => {
  attention.thread_1 = [completed('eff_1', 'thread_1')]
  attention.thread_2 = [completed('eff_2', 'thread_2')]
  let finish: (effects: ChatEffect[]) => void = () => undefined
  history = (threadId) =>
    threadId === 'thread_1' ? new Promise((resolve) => (finish = resolve)) : Promise.resolve([])
  await mountThread()
  await waitFor(() => openHistory())
  await openThread('thread_2')
  await waitFor(() => expect(document.querySelector('[data-effect-id="eff_2"]')).not.toBeNull())
  await act(async () => finish([completed('eff_old', 'thread_1')]))
  expect(document.querySelector('[data-effect-id="eff_old"]')).toBeNull()
})

it('explains a history that could not be loaded, and loads it on retry', async () => {
  attention.thread_1 = [completed('eff_1', 'thread_1')]
  history = async () => Promise.reject(new Error('unavailable'))
  await mountThread()
  await waitFor(() => openHistory())
  expect(await screen.findByText('Effect history could not be loaded')).toBeTruthy()
  history = async () => [completed('eff_older', 'thread_1')]
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(document.querySelector('[data-effect-id="eff_older"]')).not.toBeNull())
  expect(screen.queryByText('Effect history could not be loaded')).toBeNull()
})

it('explains a dismissal that failed', async () => {
  attention.thread_1 = [effect('eff_1', { status: 'failed' }), effect('eff_2', { status: 'failed' })]
  state.acknowledgeChatEffects.mockRejectedValue(new Error('unavailable'))
  await mountThread()
  fireEvent.click(await screen.findByRole('button', { name: /attention required/i }))
  fireEvent.click(screen.getAllByRole('button', { name: 'Dismiss' })[0]!)
  expect(await screen.findByText('The failed effect could not be dismissed')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Clear resolved failures' }))
  expect(await screen.findByText('The failed effects could not be cleared')).toBeTruthy()
})

it('answers the agent when the panel closes during a review', async () => {
  await mountThread()
  const answer = state.options?.onClientTool?.({
    name: 'review_chat_effect',
    params: { effect_id: 'eff_1', argument_digest: 'digest' },
  })
  await screen.findByRole('button', { name: /cancel/i })
  cleanup()
  await expect(answer).resolves.toMatchObject({ approved: false, status: 'cancelled' })
})
