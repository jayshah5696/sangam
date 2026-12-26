// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatModelInfo, ChatModelSettings as ChatModelSettingsData, ProviderConnection } from '../api'

function model(modelId: string, name: string, enabled: boolean): ChatModelInfo {
  return {
    id: `openrouter::${modelId}`,
    model_id: modelId,
    connection_id: 'openrouter',
    connection_name: 'OpenRouter',
    name,
    publisher: modelId.split('/')[0] ?? 'unknown',
    protocol: 'openai_responses',
    compatibility: 'verified',
    supports_tools: true,
    supports_reasoning: true,
    supports_images: null,
    operator_override: false,
    enabled,
  }
}

const snapshot: ChatModelSettingsData = {
  workspace_enabled: true,
  autonomy_mode: 'review',
  default_model: 'openrouter::openai/gpt-5.4-mini',
  enabled_models: ['openrouter::openai/gpt-5.4-mini', 'openrouter::openai/gpt-5.4-nano'],
  catalog: [
    model('openai/gpt-5.4-mini', 'GPT-5.4 Mini', true),
    model('openai/gpt-5.4-nano', 'GPT-5.4 Nano', true),
    model('openai/gpt-5.4', 'GPT-5.4', false),
  ],
  catalog_fetched_at: null,
  version: 3,
}

const connection: ProviderConnection = {
  connection_id: 'openrouter',
  name: 'OpenRouter',
  preset: 'openrouter',
  protocol: 'openai_responses',
  base_url: 'https://openrouter.ai/api/v1',
  credential_env: 'SANGAM_OPENROUTER_API_KEY',
  credential_present: true,
  enabled: true,
  version: 1,
  status: 'ready',
  last_checked_at: null,
  last_error: null,
}

const runtime = {
  status: 'ready' as const,
  inference_enabled: true,
  message: 'Ready through OpenRouter.',
  transport: 'chatkit' as const,
  transport_status: 'misconfigured' as const,
  transport_message: 'Register this application origin with ChatKit.',
  chat_enabled: false,
  domain_key: 'local-dev',
  default_model: snapshot.default_model,
  available_models: snapshot.catalog,
  reasoning_effort: 'low' as const,
}

const updateChatModels = vi.fn(
  async (selection: { default_model?: string; available_models?: string[]; reasoning_effort?: string }) => {
    void selection
    return snapshot
  },
)
vi.mock('../api', () => ({
  ApiError: class ApiError extends Error {},
  api: {
    chatModels: async () => snapshot,
    chatConnections: async () => [connection],
    chatConfig: async () => runtime,
    updateChatModels: (selection: {
      default_model?: string
      available_models?: string[]
      reasoning_effort?: string
    }) => updateChatModels(selection),
    updateChatConnection: async () => connection,
    createChatConnection: async () => connection,
    testChatConnection: async () => ({ message: 'Connected', discovered_models: 3 }),
    refreshConnectionModels: async () => snapshot,
    listChatSkills: async () => [],
    unregisterChatSkill: async () => ({ ok: true }),
  },
}))

import { ChatModelSettings } from './ChatModelSettings'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function renderPanel() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ChatModelSettings />
    </QueryClientProvider>,
  )
}

describe('ChatModelSettings', () => {
  it('says what to set when AI chat cannot start and hides healthy states', async () => {
    renderPanel()
    await screen.findByText('GPT-5.4 Mini')
    expect(screen.getByText('OpenRouter')).toBeTruthy()
    expect(screen.queryByText('Not tested')).toBeNull()
    expect(screen.getByText(/AI chat cannot start yet/)).toBeTruthy()
    expect(screen.getByText('SANGAM_CHATKIT_DOMAIN_KEY', { exact: false })).toBeTruthy()
  })

  it('saves versioned connection-scoped model selection', async () => {
    renderPanel()
    const row = (await screen.findByText('openai/gpt-5.4')).closest('.chat-model-row')!
    await act(async () => fireEvent.click(row.querySelector('input[type=checkbox]')!))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /save ai settings/i })))

    await waitFor(() => expect(updateChatModels).toHaveBeenCalledTimes(1))
    expect(updateChatModels).toHaveBeenCalledWith({
      expected_version: 3,
      workspace_enabled: true,
      default_model: 'openrouter::openai/gpt-5.4-mini',
      enabled_models: [
        'openrouter::openai/gpt-5.4-mini',
        'openrouter::openai/gpt-5.4-nano',
        'openrouter::openai/gpt-5.4',
      ],
      autonomy_mode: 'review',
      unknown_model_overrides: [],
    })
  })

  it('warns about Never ask and saves the chosen mode', async () => {
    renderPanel()
    await screen.findByText('GPT-5.4 Mini')
    const select = screen.getByLabelText('When agents ask first')
    expect(screen.queryByText(/without asking you/)).toBeNull()
    fireEvent.change(select, { target: { value: 'workspace' } })
    expect(screen.getByText(/delete, and publish documents without asking you/)).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Ask before publishing' })).toBeTruthy()
    fireEvent.change(select, { target: { value: 'private' } })
    fireEvent.click(screen.getByRole('button', { name: /save ai settings/i }))

    await waitFor(() => expect(updateChatModels).toHaveBeenCalledTimes(1))
    expect(updateChatModels.mock.calls[0]?.[0]).toMatchObject({ autonomy_mode: 'private' })
  })

  it('marks a manual model as an explicit compatibility override', async () => {
    renderPanel()
    await screen.findByText('GPT-5.4 Mini')
    fireEvent.change(screen.getByLabelText('Model ID'), {
      target: { value: 'meta-llama/llama-3.3-70b-instruct' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add model', hidden: true }))
    await screen.findByText('meta-llama/llama-3.3-70b-instruct')
    expect(screen.getByText('Not tested')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /save ai settings/i }))

    await waitFor(() => expect(updateChatModels).toHaveBeenCalledTimes(1))
    expect(updateChatModels.mock.calls[0]?.[0]).toMatchObject({
      unknown_model_overrides: ['openrouter::meta-llama/llama-3.3-70b-instruct'],
    })
  })

  it('surfaces chat skills section in AI settings', async () => {
    renderPanel()
    await screen.findByText('Chat skills')
    expect(await screen.findByText('No chat skills yet')).toBeTruthy()
  })
})
