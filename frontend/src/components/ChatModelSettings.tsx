import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChatSkills } from './ChatSkills'
import { WorkspaceAgentSettings } from './WorkspaceAgentSettings'
import { SettingRow } from './ui/SettingRow'
import { SettingsSection } from './ui/SettingsSection'
import { StateMessage } from './ui/StateMessage'
import {
  ApiError,
  api,
  type ChatModelInfo,
  type ChatModelSettings as ChatModelSettingsData,
  type ProviderConnection,
  type ProviderConnectionInput,
} from '../api'
import { queryKeys } from '../queryKeys'

/** `warning` says what agents can do without a question, so it stays on the page. */
const autonomyModes: { id: ChatModelSettingsData['autonomy_mode']; name: string; warning?: string }[] = [
  { id: 'review', name: 'Ask before every change' },
  {
    id: 'private',
    name: 'Ask before publishing',
    warning: 'Agents can change and delete private documents without asking you.',
  },
  {
    id: 'workspace',
    name: 'Never ask',
    warning: 'Agents can change, delete, and publish documents without asking you.',
  },
]
const shortCatalog = 8

function settingsSignature(data: ChatModelSettingsData): string {
  return JSON.stringify({
    enabled: data.enabled_models,
    default: data.default_model,
    on: data.workspace_enabled,
    autonomy: data.autonomy_mode,
    overrides: data.catalog.filter((model) => model.operator_override).map((model) => model.id),
  })
}

const emptyConnection: ProviderConnectionInput & { connection_id: string } = {
  connection_id: '',
  name: '',
  protocol: 'openai_responses',
  base_url: 'https://',
  credential_env: null,
  enabled: true,
}

export function ChatModelSettings() {
  const queryClient = useQueryClient()
  const models = useQuery({ queryKey: queryKeys.chat.models, queryFn: api.chatModels })
  const connections = useQuery({ queryKey: queryKeys.chat.connections, queryFn: api.chatConnections })
  const runtime = useQuery({ queryKey: queryKeys.chat.config, queryFn: api.chatConfig })
  const [newConnection, setNewConnection] = useState(emptyConnection)
  const [enabled, setEnabled] = useState<Set<string>>(new Set())
  const [overrides, setOverrides] = useState<Set<string>>(new Set())
  const [defaultModel, setDefaultModel] = useState('')
  const [workspaceEnabled, setWorkspaceEnabled] = useState(true)
  const [autonomyMode, setAutonomyMode] = useState<ChatModelSettingsData['autonomy_mode']>('review')
  const [search, setSearch] = useState('')
  const [showAll, setShowAll] = useState(false)
  const [manualConnection, setManualConnection] = useState('openrouter')
  const [manualModel, setManualModel] = useState('')
  const [manualModels, setManualModels] = useState<ChatModelInfo[]>([])
  const syncedVersion = useRef<number | null>(null)

  useEffect(() => {
    if (!models.data || syncedVersion.current === models.data.version) return
    syncedVersion.current = models.data.version
    setEnabled(new Set(models.data.enabled_models))
    setOverrides(
      new Set(models.data.catalog.filter((model) => model.operator_override).map((model) => model.id)),
    )
    setDefaultModel(models.data.default_model)
    setWorkspaceEnabled(models.data.workspace_enabled)
    setAutonomyMode(models.data.autonomy_mode)
  }, [models.data])

  const selectedManualConnection = connections.data?.some(
    (connection) => connection.connection_id === manualConnection,
  )
    ? manualConnection
    : (connections.data?.[0]?.connection_id ?? manualConnection)

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.chat.models }),
      queryClient.invalidateQueries({ queryKey: queryKeys.chat.connections }),
      queryClient.invalidateQueries({ queryKey: queryKeys.chat.config }),
      queryClient.invalidateQueries({ queryKey: queryKeys.chat.agentSettings }),
    ])
  }

  const createConnection = useMutation({
    mutationFn: () =>
      api.createChatConnection({
        ...newConnection,
        credential_env: newConnection.credential_env?.trim() || null,
      }),
    onSuccess: async () => {
      setNewConnection(emptyConnection)
      await invalidate()
    },
  })
  const save = useMutation({
    mutationFn: () =>
      api.updateChatModels({
        expected_version: models.data?.version ?? 0,
        workspace_enabled: workspaceEnabled,
        autonomy_mode: autonomyMode,
        default_model: defaultModel,
        enabled_models: [...enabled],
        unknown_model_overrides: [...overrides],
      }),
    onSuccess: invalidate,
  })

  const addManualModel = (event: FormEvent) => {
    event.preventDefault()
    const modelId = manualModel.trim()
    const connection = connections.data?.find((item) => item.connection_id === selectedManualConnection)
    if (!modelId || !connection) return
    const id = `${connection.connection_id}::${modelId}`
    const model: ChatModelInfo = {
      id,
      model_id: modelId,
      connection_id: connection.connection_id,
      connection_name: connection.name,
      name: modelId.split('/').pop()?.replaceAll('-', ' ') || modelId,
      publisher: modelId.includes('/') ? (modelId.split('/')[0] ?? 'unknown') : 'unknown',
      protocol: connection.protocol,
      compatibility: 'unknown',
      supports_tools: null,
      supports_reasoning: null,
      supports_images: null,
      operator_override: true,
      enabled: true,
    }
    setManualModels((current) => (current.some((item) => item.id === id) ? current : [...current, model]))
    setEnabled((current) => new Set([...current, id]))
    setOverrides((current) => new Set([...current, id]))
    if (!defaultModel) setDefaultModel(id)
    setManualModel('')
  }

  const catalog = useMemo(() => {
    const deduped = new Map<string, ChatModelInfo>()
    for (const model of [...(models.data?.catalog ?? []), ...manualModels]) deduped.set(model.id, model)
    const added = new Set(manualModels.map((model) => model.id))
    const saved = new Set(models.data?.enabled_models)
    const term = search.trim().toLowerCase()
    return [...deduped.values()]
      .filter(
        (model) =>
          !term ||
          model.name.toLowerCase().includes(term) ||
          model.model_id.toLowerCase().includes(term) ||
          model.connection_name.toLowerCase().includes(term),
      )
      .sort(
        (left, right) =>
          Number(added.has(right.id) || saved.has(right.id)) -
          Number(added.has(left.id) || saved.has(left.id)),
      )
  }, [manualModels, models.data, search])

  const groups = useMemo(() => {
    const grouped = new Map<string, ChatModelInfo[]>()
    for (const model of showAll ? catalog : catalog.slice(0, shortCatalog)) {
      const list = grouped.get(model.connection_id) ?? []
      list.push(model)
      grouped.set(model.connection_id, list)
    }
    return [...grouped.entries()]
  }, [catalog, showAll])

  const toggleModel = (model: ChatModelInfo) => {
    if (model.compatibility === 'unsupported') return
    setEnabled((current) => {
      const next = new Set(current)
      if (next.has(model.id)) {
        next.delete(model.id)
        if (defaultModel === model.id) setDefaultModel([...next][0] ?? '')
      } else {
        next.add(model.id)
        if (model.compatibility === 'unknown') setOverrides((value) => new Set([...value, model.id]))
        if (!defaultModel) setDefaultModel(model.id)
      }
      return next
    })
  }

  if (models.isLoading || connections.isLoading || runtime.isLoading) {
    return <StateMessage kind="loading" title="Loading AI settings" />
  }
  if (!models.data || !connections.data || !runtime.data) {
    return (
      <StateMessage
        kind="error"
        title="AI settings could not be loaded"
        action={
          <button
            onClick={() => void Promise.all([models.refetch(), connections.refetch(), runtime.refetch()])}
          >
            Retry
          </button>
        }
      />
    )
  }

  const draftSignature = JSON.stringify({
    enabled: [...enabled],
    default: defaultModel,
    on: workspaceEnabled,
    autonomy: autonomyMode,
    overrides: [...overrides],
  })
  const dirty = settingsSignature(models.data) !== draftSignature
  const valid = enabled.size > 0 && enabled.has(defaultModel)
  const autonomyWarning = autonomyModes.find((mode) => mode.id === autonomyMode)?.warning

  return (
    <>
      {runtime.data.transport_status === 'misconfigured' && (
        <p className="settings-problem" role="status">
          AI chat cannot start yet. Set <code>SANGAM_CHATKIT_DOMAIN_KEY</code> on the server, then restart
          Sangam.
        </p>
      )}
      <SettingRow label="AI chat" htmlFor="ai-chat">
        <input
          id="ai-chat"
          type="checkbox"
          checked={workspaceEnabled}
          onChange={(event) => setWorkspaceEnabled(event.target.checked)}
        />
      </SettingRow>
      <SettingRow id="agent-permission-mode" label="When agents ask first" htmlFor="autonomy-mode">
        <select
          id="autonomy-mode"
          value={autonomyMode}
          aria-describedby={autonomyWarning ? 'autonomy-warning' : undefined}
          onChange={(event) =>
            setAutonomyMode(autonomyModes.find((mode) => mode.id === event.target.value)?.id ?? 'review')
          }
        >
          {autonomyModes.map((mode) => (
            <option key={mode.id} value={mode.id}>
              {mode.name}
            </option>
          ))}
        </select>
      </SettingRow>
      {autonomyWarning && (
        <p className="settings-problem" id="autonomy-warning" role="status">
          {autonomyWarning}
        </p>
      )}
      <WorkspaceAgentSettings />

      <SettingsSection id="ai-connections" title="Connections">
        {connections.data.map((connection) => (
          <ConnectionSettings key={connection.connection_id} connection={connection} onChanged={invalidate} />
        ))}
        <details className="settings-disclosure">
          <summary>Add a connection</summary>
          <form
            className="settings-form"
            onSubmit={(event) => {
              event.preventDefault()
              createConnection.mutate()
            }}
          >
            <label className="settings-field">
              Connection ID
              <input
                required
                value={newConnection.connection_id}
                placeholder="local-vllm"
                onChange={(event) =>
                  setNewConnection((value) => ({ ...value, connection_id: event.target.value }))
                }
              />
            </label>
            <ConnectionFields
              value={newConnection}
              onChange={(change) => setNewConnection((value) => ({ ...value, ...change }))}
            />
            <div className="settings-actions">
              <button disabled={createConnection.isPending}>Add connection</button>
              {createConnection.isError && (
                <span className="error-text" role="alert">
                  {createConnection.error.message}
                </span>
              )}
            </div>
          </form>
        </details>
      </SettingsSection>

      <SettingsSection id="chat-models" title="AI models">
        <input
          className="chat-model-search"
          type="search"
          placeholder="Search models"
          aria-label="Search models"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        {groups.map(([connectionId, connectionModels]) => (
          <div key={connectionId}>
            {connections.data.length > 1 && <h3>{connectionModels[0]?.connection_name}</h3>}
            {connectionModels.map((model) => {
              const isEnabled = enabled.has(model.id)
              return (
                <div className="chat-model-row" key={model.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={isEnabled}
                      disabled={model.compatibility === 'unsupported'}
                      onChange={() => toggleModel(model)}
                    />
                    <span>{model.name}</span>
                    <code>{model.model_id}</code>
                    {model.compatibility !== 'verified' && (
                      <span className="muted">
                        {model.compatibility === 'unsupported' ? 'Does not work with Sangam' : 'Not tested'}
                      </span>
                    )}
                  </label>
                  <label className="chat-model-default" data-enabled={isEnabled}>
                    <input
                      type="radio"
                      name="chat-default-model"
                      checked={defaultModel === model.id}
                      disabled={!isEnabled}
                      onChange={() => setDefaultModel(model.id)}
                    />
                    Default
                  </label>
                </div>
              )
            })}
          </div>
        ))}
        {catalog.length === 0 && (
          <StateMessage
            compact
            kind="empty"
            title={search ? 'No models match your search' : 'No models yet'}
          />
        )}
        {catalog.length > shortCatalog && (
          <button className="show-more" onClick={() => setShowAll((value) => !value)}>
            {showAll ? 'Show fewer' : `Show ${catalog.length - shortCatalog} more`}
          </button>
        )}
        <details className="settings-disclosure">
          <summary>Add a model by ID</summary>
          <form className="settings-inline-form" onSubmit={addManualModel}>
            {connections.data.length > 1 && (
              <select
                aria-label="Connection"
                value={selectedManualConnection}
                onChange={(event) => setManualConnection(event.target.value)}
              >
                {connections.data.map((connection) => (
                  <option key={connection.connection_id} value={connection.connection_id}>
                    {connection.name}
                  </option>
                ))}
              </select>
            )}
            <input
              value={manualModel}
              placeholder="publisher/model"
              aria-label="Model ID"
              onChange={(event) => setManualModel(event.target.value)}
            />
            <button disabled={!manualModel.trim()}>Add model</button>
          </form>
        </details>
      </SettingsSection>

      <SettingsSection id="chat-skills" title="Chat skills">
        <ChatSkills />
      </SettingsSection>

      <div className="settings-save" data-visible={dirty || save.isError}>
        <span role="status" className="visually-hidden">
          {save.isSuccess && !dirty ? 'AI settings saved' : ''}
        </span>
        {save.isError ? (
          <span className="error-text" role="alert">
            {save.error instanceof ApiError && save.error.kind === 'conflict'
              ? 'These settings changed elsewhere. Reload the page before you save.'
              : save.error.message}
          </span>
        ) : (
          dirty && !valid && <span className="muted">Choose at least one model and a default.</span>
        )}
        <button
          className="primary-button"
          disabled={!dirty || !valid || save.isPending}
          onClick={() => save.mutate()}
        >
          Save AI settings
        </button>
      </div>
    </>
  )
}

const connectionProblems = {
  disabled: 'Off',
  missing_credential: null,
  ready: null,
  unreachable: 'Cannot connect',
  incompatible: 'Not compatible',
} satisfies Record<ProviderConnection['status'], string | null>

function ConnectionFields({
  value,
  onChange,
}: {
  value: ProviderConnectionInput
  onChange: (change: Partial<ProviderConnectionInput>) => void
}) {
  return (
    <>
      <label className="settings-field">
        Name
        <input required value={value.name} onChange={(event) => onChange({ name: event.target.value })} />
      </label>
      <label className="settings-field">
        Base URL
        <input
          required
          value={value.base_url}
          onChange={(event) => onChange({ base_url: event.target.value })}
        />
      </label>
      <label className="settings-field">
        API type
        <select
          value={value.protocol}
          onChange={(event) => {
            const protocol = event.target.value
            if (protocol === 'openai_responses' || protocol === 'openai_chat_completions') {
              onChange({ protocol })
            }
          }}
        >
          <option value="openai_responses">Responses API</option>
          <option value="openai_chat_completions">Chat Completions API</option>
        </select>
      </label>
      <label className="settings-field">
        Server variable that holds the API key
        <input
          value={value.credential_env ?? ''}
          placeholder="MY_PROVIDER_API_KEY"
          onChange={(event) => onChange({ credential_env: event.target.value || null })}
        />
      </label>
    </>
  )
}

function ConnectionSettings({
  connection,
  onChanged,
}: {
  connection: ProviderConnection
  onChanged: () => Promise<void>
}) {
  const saved: ProviderConnectionInput = {
    name: connection.name,
    protocol: connection.protocol,
    base_url: connection.base_url,
    credential_env: connection.credential_env,
    enabled: connection.enabled,
  }
  const [draft, setDraft] = useState(saved)
  const save = useMutation({
    mutationFn: () => api.updateChatConnection(connection, draft),
    onSuccess: ({ name, protocol, base_url, credential_env, enabled }) => {
      setDraft({ name, protocol, base_url, credential_env, enabled })
      return onChanged()
    },
  })
  const test = useMutation({
    mutationFn: () => api.testChatConnection(connection.connection_id),
    onSuccess: onChanged,
  })
  const refresh = useMutation({
    mutationFn: () => api.refreshConnectionModels(connection.connection_id),
    onSuccess: onChanged,
  })
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  const problem = connectionProblems[connection.status]
  const error = test.error ?? refresh.error ?? save.error
  return (
    <>
      <details className="connection">
        <summary>
          <span>{connection.name}</span>
          {problem && (
            <span className={connection.status === 'disabled' ? 'muted' : 'error-text'} role="note">
              {problem}
            </span>
          )}
        </summary>
        <div className="settings-form">
          <ConnectionFields
            value={draft}
            onChange={(change) => setDraft((value) => ({ ...value, ...change }))}
          />
          <label className="settings-check">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(event) => setDraft((value) => ({ ...value, enabled: event.target.checked }))}
            />
            Use this connection
          </label>
          <div className="settings-actions">
            <button disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
              Save connection
            </button>
            <button disabled={test.isPending || dirty} onClick={() => test.mutate()}>
              {test.isPending ? 'Testing…' : 'Test connection'}
            </button>
            <button disabled={refresh.isPending || dirty} onClick={() => refresh.mutate()}>
              {refresh.isPending ? 'Finding models…' : 'Find models'}
            </button>
            {test.isSuccess && !error && (
              <span className="muted" role="status">
                {test.data.message}
              </span>
            )}
          </div>
        </div>
      </details>
      {connection.status === 'missing_credential' && (
        <p className="settings-problem">
          The API key is missing. Set <code>{connection.credential_env}</code> on the server, then restart
          Sangam.
        </p>
      )}
      {(error || connection.last_error) && (
        <p className="error-text" role="alert">
          {error?.message ?? connection.last_error}
        </p>
      )}
    </>
  )
}
