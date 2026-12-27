// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api'
import { AgentAccessSettings } from './AgentAccessSettings'
import { SettingsSidebar } from './SettingsSidebar'

const emptySummary = vi.hoisted(() => ({
  counts: { total: 0, operations: 0, accepted: 0, denied: 0, conflict: 0, failed: 0, active_actors: 0 },
  buckets: [],
  actors: [],
  actors_truncated: false,
  changed_documents: [],
  read_documents: [],
  problem_documents: [],
  documents_truncated: false,
  publications: [],
  publications_truncated: false,
  problems: [],
  problems_truncated: false,
  acknowledged_problems: [],
  acknowledged_problems_truncated: false,
  attention_count: 0,
  access_health: {
    active_tokens: 0,
    expired_tokens: 0,
    expiring_soon_tokens: 0,
    recent_denied: 0,
    latest_activity_at: null,
    attention_count: 0,
  },
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a href="/activity">{children}</a>,
  useNavigate: () => vi.fn(),
}))

vi.mock('../api', () => ({
  api: {
    getMcpSettings: vi.fn().mockResolvedValue({ enabled: true }),
    listAgentTokens: vi.fn().mockResolvedValue([]),
    issueAgentToken: vi.fn(),
    updateAgentToken: vi.fn(),
    rotateAgentToken: vi.fn(),
    revokeAgentToken: vi.fn(),
    health: vi.fn().mockResolvedValue({}),
    activitySummary: vi.fn().mockResolvedValue(emptySummary),
  },
}))

afterEach(() => {
  cleanup()
  vi.mocked(api.listAgentTokens).mockResolvedValue([])
  vi.clearAllMocks()
})

function renderSettings() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <AgentAccessSettings />
    </QueryClientProvider>,
  )
}

function openCreateDialog() {
  fireEvent.click(screen.getByRole('button', { name: 'Create access token' }))
}

describe('AgentAccessSettings', () => {
  it('shares one empty-window health request with the sidebar and refreshes it after a revoke', async () => {
    const token = {
      token_id: 'agt_1',
      actor_id: 'agent:reader',
      actor_display_name: 'Reader',
      label: 'Reader token',
      scopes: [{ capability: 'read' as const, path_prefix: null }],
      version: 1,
      created_at: '2026-08-20T12:00:00Z',
      expires_at: null,
      revoked_at: null,
      last_used_at: null,
      rotated_from_token_id: null,
      recent_denied_count: 0,
    }
    vi.mocked(api.listAgentTokens).mockResolvedValue([token])
    vi.mocked(api.revokeAgentToken).mockResolvedValue({ ...token, revoked_at: '2026-08-21T12:00:00Z' })
    vi.mocked(api.activitySummary).mockResolvedValueOnce({
      ...emptySummary,
      access_health: { ...emptySummary.access_health, attention_count: 2 },
    })
    const openedAt = Date.now()
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const tree = () => (
      <QueryClientProvider client={queryClient}>
        <SettingsSidebar activeCategory="agents" onBack={vi.fn()} />
        <AgentAccessSettings />
      </QueryClientProvider>
    )
    const { rerender } = render(tree())

    expect(await screen.findByLabelText('Agent access, 2 issues need attention')).not.toBeNull()
    expect(screen.getByText('2 access problems to review')).not.toBeNull()
    rerender(tree())
    expect(api.activitySummary).toHaveBeenCalledTimes(1)
    const since = vi.mocked(api.activitySummary).mock.calls[0]![0]!.since!
    expect(Date.parse(since)).toBeGreaterThanOrEqual(openedAt)
    expect(vi.mocked(api.activitySummary).mock.calls[0]![0]!.until).toBe(since)

    fireEvent.click(await screen.findByRole('button', { name: 'More actions for Reader token' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Revoke token' }))
    await waitFor(() => expect(screen.queryByLabelText('Agent access, 2 issues need attention')).toBeNull())
    expect(api.activitySummary).toHaveBeenCalledTimes(2)
  })

  it('starts with an expiring, path-scoped read-only token', () => {
    renderSettings()
    openCreateDialog()

    expect(screen.getByRole('button', { name: 'Read only' }).getAttribute('aria-pressed')).toBe('true')
    // SAFETY: role checkbox renders as an HTMLInputElement in jsdom
    expect((screen.getByRole('checkbox', { name: 'Read', hidden: true }) as HTMLInputElement).checked).toBe(
      true,
    )
    // SAFETY: role checkbox renders as an HTMLInputElement in jsdom
    expect((screen.getByRole('checkbox', { name: 'Search', hidden: true }) as HTMLInputElement).checked).toBe(
      true,
    )
    // SAFETY: role checkbox renders as an HTMLInputElement in jsdom
    expect((screen.getByRole('checkbox', { name: 'Create', hidden: true }) as HTMLInputElement).checked).toBe(
      false,
    )
    expect(screen.getByText('Read and search in agents')).not.toBeNull()
    // SAFETY: expiration input renders as an HTMLInputElement in jsdom
    expect((screen.getByLabelText('Expires') as HTMLInputElement).value).not.toBe('')
  })

  it('edits active token authority without exposing or rotating the secret', async () => {
    const sampleToken = {
      token_id: 'agt_123',
      actor_id: 'agent:researcher',
      actor_display_name: 'Researcher',
      label: 'Research workspace',
      scopes: [{ capability: 'read' as const, path_prefix: 'agents' }],
      version: 3,
      created_at: '2026-08-20T12:00:00Z',
      expires_at: null,
      revoked_at: null,
      last_used_at: null,
      rotated_from_token_id: null,
      recent_denied_count: 0,
    }
    vi.mocked(api.listAgentTokens).mockResolvedValue([sampleToken])
    vi.mocked(api.updateAgentToken).mockResolvedValue(sampleToken)
    renderSettings()

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    const dialog = document.querySelector<HTMLDialogElement>('[aria-label="Edit Research workspace"]')
    expect(dialog).not.toBeNull()
    expect(screen.getByText('Edit access token')).not.toBeNull()
    fireEvent.change(dialog!.querySelector<HTMLInputElement>('input[required]')!, {
      target: { value: 'Incident reviewer' },
    })
    fireEvent.click(dialog!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]!)
    fireEvent.submit(dialog!.querySelector('form')!)

    await waitFor(() =>
      expect(api.updateAgentToken).toHaveBeenCalledWith('agt_123', {
        expected_version: 3,
        label: 'Incident reviewer',
        scopes: [
          { capability: 'read', path_prefix: 'agents' },
          { capability: 'search', path_prefix: null },
        ],
        expires_at: null,
      }),
    )
  })

  it('explains and focuses high-impact confirmation before issuing', async () => {
    renderSettings()
    openCreateDialog()

    fireEvent.click(screen.getByRole('checkbox', { name: 'Publish', hidden: true }))
    expect(screen.getByRole('alert').textContent).toContain('Publish can make documents public')

    // SAFETY: button element is an HTMLButtonElement
    const issue = screen.getByRole('dialog').querySelector('.primary-button') as HTMLButtonElement
    expect(issue.disabled).toBe(false)
    fireEvent.click(issue)
    expect(api.issueAgentToken).not.toHaveBeenCalled()

    const confirmation = screen.getByRole('checkbox', {
      name: 'Allow this',
    })
    expect(screen.getByText('Confirm this access before you continue.')).not.toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(confirmation))

    fireEvent.click(confirmation)
    expect(issue.disabled).toBe(false)
  })

  it('extends and reactivates an expired token with quick duration presets', async () => {
    const expiredToken = {
      token_id: 'agt_expired',
      actor_id: 'agent:researcher',
      actor_display_name: 'Researcher',
      label: 'Research runner',
      scopes: [{ capability: 'read' as const, path_prefix: 'agents' }],
      version: 2,
      created_at: '2026-08-01T12:00:00Z',
      expires_at: '2026-08-08T12:00:00Z',
      revoked_at: null,
      last_used_at: '2026-08-07T12:00:00Z',
      rotated_from_token_id: null,
      recent_denied_count: 0,
    }
    vi.mocked(api.listAgentTokens).mockResolvedValue([expiredToken])
    vi.mocked(api.updateAgentToken).mockResolvedValue({
      ...expiredToken,
      version: 3,
      expires_at: new Date(Date.now() + 7 * 86400000).toISOString(),
    })
    renderSettings()

    const renewBtn = await screen.findByRole('button', { name: 'Renew' })
    expect(renewBtn).not.toBeNull()
    fireEvent.click(renewBtn)

    const dialog = document.querySelector<HTMLDialogElement>('[aria-label="Renew Research runner"]')
    expect(dialog).not.toBeNull()
    expect(screen.getByText('Renew access token')).not.toBeNull()
    expect(screen.getByText(/keeps using the same token/)).not.toBeNull()

    const saveBtn = dialog!.querySelector<HTMLButtonElement>('.primary-button')
    expect(saveBtn?.textContent).toBe('Renew token')

    const thirtyDaysBtn = Array.from(dialog!.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('In 30 days'),
    )
    expect(thirtyDaysBtn).not.toBeUndefined()
    fireEvent.click(thirtyDaysBtn!)

    fireEvent.submit(dialog!.querySelector('form')!)

    await waitFor(() =>
      expect(api.updateAgentToken).toHaveBeenCalledWith(
        'agt_expired',
        expect.objectContaining({
          expected_version: 2,
          label: 'Research runner',
          scopes: [{ capability: 'read', path_prefix: 'agents' }],
        }),
      ),
    )
  })

  it('confirms rotation with explicit consequence warning and manages inactive history', async () => {
    const activeToken = {
      token_id: 'agt_active',
      actor_id: 'agent:researcher',
      actor_display_name: 'Researcher',
      label: 'Research runner',
      scopes: [{ capability: 'read' as const, path_prefix: 'agents' }],
      version: 1,
      created_at: '2026-08-01T12:00:00Z',
      expires_at: '2026-09-01T12:00:00Z',
      revoked_at: null,
      last_used_at: null,
      rotated_from_token_id: 'agt_old',
      recent_denied_count: 0,
    }
    const revokedToken = {
      token_id: 'agt_old',
      actor_id: 'agent:researcher',
      actor_display_name: 'Researcher',
      label: 'Research runner',
      scopes: [{ capability: 'read' as const, path_prefix: 'agents' }],
      version: 1,
      created_at: '2026-07-01T12:00:00Z',
      expires_at: '2026-08-01T12:00:00Z',
      revoked_at: '2026-08-01T12:00:00Z',
      last_used_at: null,
      rotated_from_token_id: 'agt_prev',
      recent_denied_count: 0,
    }
    vi.mocked(api.listAgentTokens).mockResolvedValue([activeToken, revokedToken])
    vi.mocked(api.rotateAgentToken).mockResolvedValue({
      ...activeToken,
      token_id: 'agt_new',
      token: 'sg_agent_newsecretkey123',
    })

    renderSettings()

    expect((await screen.findAllByText(/Research runner/)).length).toBe(2)

    fireEvent.click(screen.getByText('Revoked tokens'))
    expect(document.getElementById('agt_old')?.textContent).toContain('Revoked')

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Research runner' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rotate token' }))

    const rotateDialog = document.querySelector<HTMLDialogElement>(
      '[aria-label="Rotate token for Research runner"]',
    )
    expect(rotateDialog).not.toBeNull()
    expect(screen.getByText('Rotate access token')).not.toBeNull()
    expect(screen.getByText(/The current token stops working at once/)).not.toBeNull()

    const confirmBtn = rotateDialog!.querySelector<HTMLButtonElement>('.danger-action')
    expect(confirmBtn?.textContent).toContain('Rotate token')
    fireEvent.click(confirmBtn!)

    await waitFor(() => expect(api.rotateAgentToken).toHaveBeenCalledWith('agt_active'))
  })
})
