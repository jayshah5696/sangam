// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatEffect } from '../api'

type Mode = 'review' | 'private' | 'workspace'

const state = vi.hoisted(() => {
  const modes: string[] = []
  const effects: unknown[] = []
  return { modes, effects, decide: vi.fn(async () => ({ effect: {}, client_result: {} })) }
})

vi.mock('@openai/chatkit-react', () => ({ ChatKit: () => null, useChatKit: () => ({ control: {} }) }))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => () => Promise.resolve() }))
vi.mock('../theme', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../theme')>()),
  useTheme: () => ({ preferences: { theme: 'river' } }),
  themeMode: () => 'light',
  uiFonts: [],
}))
vi.mock('./RevisionMergeView', () => ({ RevisionMergeView: () => null }))
vi.mock('../api', () => ({
  ApiError: class ApiError extends Error {},
  api: {
    chatConfig: async () => ({
      status: 'ready',
      inference_enabled: true,
      message: 'Ready',
      transport: 'chatkit',
      transport_status: 'ready',
      transport_message: '',
      chat_enabled: true,
      domain_key: 'local-dev',
      default_model: 'openrouter::model',
      available_models: [],
      reasoning_effort: 'low',
      autonomy_mode: state.modes.length > 1 ? state.modes.shift() : state.modes[0],
    }),
    listOpenChatProposals: async () => [],
    listChatEffects: async () => state.effects,
    getChatEffectsSummary: async () => undefined,
    decideChatEffect: state.decide,
  },
}))

import { ChatPanel } from './ChatPanel'

afterEach(() => {
  cleanup()
  state.decide.mockClear()
})

function pendingEffect(capability: 'publish_document' | 'create_document'): ChatEffect {
  const external = capability === 'publish_document'
  return {
    effect_id: 'eff_1',
    thread_id: 'thread_1',
    requested_by: 'human:jay',
    capability_id: capability,
    capability_version: 1,
    argument_digest: 'a'.repeat(64),
    preview: external
      ? {
          document_id: 'doc_1',
          document_title: 'Release notes',
          revision_id: 'rev_1',
          slug: 'release-notes',
          access_policy: 'public',
        }
      : { title: 'Note', content: 'Body', content_type: 'text/markdown' },
    effect_class: external ? 'external' : 'write',
    risk: external ? 'external' : 'workspace',
    status: 'pending_approval',
    expires_at: '2030-01-01T00:00:00Z',
    resource_type: null,
    resource_id: null,
    result: null,
    failure: null,
    created_at: '2026-01-01T00:00:00Z',
    decided_at: null,
    completed_at: null,
  }
}

function renderPanel(modes: Mode[], capability: 'publish_document' | 'create_document') {
  state.modes = [...modes]
  state.effects = [pendingEffect(capability)]
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ChatPanel initialThreadId="thread_1" />
    </QueryClientProvider>,
  )
}

describe('browser auto-approval by permission mode', () => {
  it.each(['publish_document', 'create_document'] as const)(
    'leaves a pending %s for the person in private mode',
    async (capability) => {
      renderPanel(['private'], capability)
      await screen.findByRole('button', { name: /cancel/i }, { timeout: 5000 })
      expect(state.decide).not.toHaveBeenCalled()
    },
  )

  it('still approves a pending publication in YOLO mode', async () => {
    renderPanel(['workspace'], 'publish_document')
    await waitFor(() => expect(state.decide).toHaveBeenCalled())
  })

  it('does not publish from a cached YOLO mode after the server moved to private', async () => {
    renderPanel(['workspace', 'private'], 'publish_document')
    await screen.findByRole('button', { name: /cancel/i }, { timeout: 5000 })
    expect(state.decide).not.toHaveBeenCalled()
  })
})

describe('permission mode warning', () => {
  it('says what each mode does without asking', async () => {
    renderPanel(['workspace'], 'create_document')
    expect(await screen.findByText('The AI can change and publish documents without asking.')).toBeTruthy()
    cleanup()
    renderPanel(['private'], 'create_document')
    await screen.findByRole('button', { name: /cancel/i }, { timeout: 5000 })
    expect(screen.queryByText('The AI can change and publish documents without asking.')).toBeNull()
    expect(
      screen.getByText('The AI can change private documents without asking. It asks before publishing.'),
    ).toBeTruthy()
  })
})
