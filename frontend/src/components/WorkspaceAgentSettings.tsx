import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot } from 'lucide-react'
import { ApiError, api, type ChatAgentSettings, type ChatAgentSettingsUpdate } from '../api'
import { queryKeys } from '../queryKeys'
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

function agentStatus(settings: ChatAgentSettings): string {
  if (!settings.workspace_agent) return 'Off. Chat uses its fixed set of document tools.'
  if (settings.workspace_agent_active) return 'On. Chat can do anything you can do in Sangam.'
  return 'Waiting. It starts when the permission mode above is saved as YOLO.'
}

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
  if (settings.isLoading) return <StateMessage compact kind="loading" title="Loading agent settings…" />
  if (!settings.data) {
    return (
      <StateMessage
        compact
        kind="error"
        title="Agent settings could not be loaded"
        action={
          <button className="secondary-action" onClick={() => void settings.refetch()}>
            Retry
          </button>
        }
      />
    )
  }
  const current = settings.data
  return (
    <>
      <div className="setting-row" id="workspace-agent" tabIndex={-1}>
        <div>
          <strong>
            <Bot size="var(--icon-inline)" /> Workspace agent
          </strong>
          <small>
            Lets chat write small programs over every action you have: documents, tables, projects, settings,
            backups, and the screen. It needs the YOLO permission mode, and changes are saved without asking.
          </small>
          <small role="status">{agentStatus(current)}</small>
        </div>
        <label className="compact-switch">
          <input
            type="checkbox"
            aria-label="Workspace agent"
            checked={current.workspace_agent}
            disabled={save.isPending}
            onChange={(event) => save.mutate({ workspace_agent: event.target.checked })}
          />
          <span>{current.workspace_agent ? 'On' : 'Off'}</span>
        </label>
      </div>
      <div className="setting-row">
        <div>
          <strong>Reasoning effort</strong>
          <small>
            Higher effort is slower and costs more. The server default comes from its environment.
          </small>
        </div>
        <select
          aria-label="Reasoning effort"
          value={current.reasoning_effort ?? ''}
          disabled={save.isPending}
          onChange={(event) =>
            save.mutate({
              reasoning_effort: efforts.find((effort) => effort === event.target.value) ?? null,
            })
          }
        >
          <option value="">
            Server default
            {current.reasoning_effort === null ? ` (${current.effective_reasoning_effort})` : ''}
          </option>
          {efforts.map((effort) => (
            <option key={effort} value={effort}>
              {effort}
            </option>
          ))}
        </select>
      </div>
      <div className="setting-row">
        <div>
          <strong>Steps per answer</strong>
          <small>How many times the model may act before it must answer.</small>
        </div>
        <select
          aria-label="Steps per answer"
          value={current.max_steps ?? ''}
          disabled={save.isPending}
          onChange={(event) => save.mutate({ max_steps: Number(event.target.value) || null })}
        >
          <option value="">
            Server default{current.max_steps === null ? ` (${current.effective_max_steps})` : ''}
          </option>
          {[...new Set([...stepChoices, current.max_steps ?? stepChoices[0]])].map((steps) => (
            <option key={steps} value={steps}>
              {steps}
            </option>
          ))}
        </select>
      </div>
      <div className="setting-row">
        <div>
          <strong>Web research</strong>
          <small>
            {current.web_research_available
              ? 'Lets chat search the web and read public pages.'
              : 'Set SANGAM_BRAVE_SEARCH_API_KEY on the server to use it.'}
          </small>
        </div>
        <label className="compact-switch">
          <input
            type="checkbox"
            aria-label="Web research"
            checked={current.effective_web_research}
            disabled={save.isPending || !current.web_research_available}
            onChange={(event) => save.mutate({ web_research: event.target.checked })}
          />
          <span>{current.effective_web_research ? 'On' : 'Off'}</span>
        </label>
      </div>
      {save.isError && (
        <p className="error-text" role="alert">
          {save.error instanceof ApiError ? save.error.message : 'Agent settings could not be saved.'}
        </p>
      )}
    </>
  )
}
