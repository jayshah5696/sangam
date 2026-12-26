import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api, type ChatAgentSettings, type ChatAgentSettingsUpdate } from '../api'
import { queryKeys } from '../queryKeys'
import { SettingRow } from './ui/SettingRow'
import { StateMessage } from './ui/StateMessage'

const efforts: NonNullable<ChatAgentSettings['reasoning_effort']>[] = [
  'none',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]
const stepChoices = [6, 12, 24, 50, 100]

const effortNames = {
  none: 'None',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Very high',
  max: 'Maximum',
} satisfies Record<(typeof efforts)[number], string>

/** Choices that take effect with the next message. Each control saves on its own. */
export function WorkspaceAgentSettings() {
  const queryClient = useQueryClient()
  const settings = useQuery({ queryKey: queryKeys.chat.agentSettings, queryFn: api.chatAgentSettings })
  const save = useMutation({
    mutationFn: (change: Partial<ChatAgentSettingsUpdate>) => {
      if (!settings.data) throw new Error('Agent settings are not loaded')
      const { workspace_agent, reasoning_effort, max_steps, web_research, version } = settings.data
      return api.updateChatAgentSettings({
        workspace_agent,
        reasoning_effort,
        max_steps,
        web_research,
        expected_version: version,
        ...change,
      })
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(queryKeys.chat.agentSettings, saved)
      return queryClient.invalidateQueries({ queryKey: queryKeys.chat.config })
    },
    onError: () => queryClient.invalidateQueries({ queryKey: queryKeys.chat.agentSettings }),
  })
  if (settings.isLoading) return <StateMessage compact kind="loading" title="Loading agent settings" />
  if (!settings.data) {
    return (
      <StateMessage
        compact
        kind="error"
        title="Agent settings could not be loaded"
        action={<button onClick={() => void settings.refetch()}>Retry</button>}
      />
    )
  }
  const current = settings.data
  return (
    <>
      <SettingRow
        id="workspace-agent"
        label="Workspace agent"
        info="AI chat can use every action you have, such as documents, tables, projects, settings, and backups."
        htmlFor="workspace-agent-enabled"
      >
        <input
          id="workspace-agent-enabled"
          type="checkbox"
          checked={current.workspace_agent}
          disabled={save.isPending}
          onChange={(event) => save.mutate({ workspace_agent: event.target.checked })}
        />
      </SettingRow>
      {current.workspace_agent && !current.workspace_agent_active && (
        <p className="settings-problem" role="status">
          The workspace agent starts after you choose Never ask and save.
        </p>
      )}
      {current.workspace_agent_active && (
        <p className="settings-problem" role="status">
          AI chat can change projects, settings, and backups without asking you.
        </p>
      )}
      <SettingRow
        label="Reasoning effort"
        info="Higher effort is slower and costs more."
        htmlFor="reasoning-effort"
      >
        <select
          id="reasoning-effort"
          value={current.reasoning_effort ?? ''}
          disabled={save.isPending}
          onChange={(event) =>
            save.mutate({
              reasoning_effort: efforts.find((effort) => effort === event.target.value) ?? null,
            })
          }
        >
          <option value="">
            Default
            {current.reasoning_effort === null ? ` (${effortNames[current.effective_reasoning_effort]})` : ''}
          </option>
          {efforts.map((effort) => (
            <option key={effort} value={effort}>
              {effortNames[effort]}
            </option>
          ))}
        </select>
      </SettingRow>
      <SettingRow
        label="Steps per answer"
        info="How many actions AI chat can take before it must answer."
        htmlFor="max-steps"
      >
        <select
          id="max-steps"
          value={current.max_steps ?? ''}
          disabled={save.isPending}
          onChange={(event) => save.mutate({ max_steps: Number(event.target.value) || null })}
        >
          <option value="">
            Default{current.max_steps === null ? ` (${current.effective_max_steps})` : ''}
          </option>
          {[...new Set([...stepChoices, current.max_steps ?? stepChoices[0]])].map((steps) => (
            <option key={steps} value={steps}>
              {steps}
            </option>
          ))}
        </select>
      </SettingRow>
      <SettingRow
        label="Web research"
        info={
          current.web_research_available
            ? 'AI chat can search the web and read public pages.'
            : 'To use web research, set SANGAM_BRAVE_SEARCH_API_KEY on the server, then restart Sangam.'
        }
        htmlFor="web-research"
      >
        <input
          id="web-research"
          type="checkbox"
          checked={current.effective_web_research}
          disabled={save.isPending || !current.web_research_available}
          onChange={(event) => save.mutate({ web_research: event.target.checked })}
        />
      </SettingRow>
      {save.isError && (
        <p className="error-text" role="alert">
          {save.error instanceof ApiError ? save.error.message : 'Agent settings could not be saved.'}
        </p>
      )}
    </>
  )
}
