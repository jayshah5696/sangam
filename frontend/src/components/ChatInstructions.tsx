import { useCallback, useId, useState } from 'react'
import { SlidersHorizontal, X } from 'lucide-react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { api, ApiError, type ChatProfileEntry } from '../api'
import { InfoTip } from './ui/InfoTip'
import { StateMessage } from './ui/StateMessage'
import { ChatMemory } from './ChatMemory'
import { ChatTask } from './ChatTask'
import { ChatSkills } from './ChatSkills'
import { ModalDialog } from './ui/ModalDialog'
import { queryKeys } from '../queryKeys'

/** One profile editor for both sources; the override is local to the next submitted turn. */
export function ChatInstructions({
  projectId,
  threadId,
  sourceMessageId,
  override,
  onOverrideChange,
}: {
  projectId?: string
  threadId: string | null
  sourceMessageId?: string
  override: string
  onOverrideChange: (value: string) => void
}) {
  const [savedMessage, setSavedMessage] = useState('')
  const [open, setOpen] = useState(Boolean(sourceMessageId))
  const tabs = ['task', 'instructions', 'facts', 'skills'] as const
  const [tab, setTab] = useState<(typeof tabs)[number]>(threadId ? 'task' : 'instructions')
  const contextId = useId()
  const close = useCallback(() => setOpen(false), [])
  const profile = useQuery({
    queryKey: queryKeys.chat.profile(projectId),
    queryFn: () => api.chatProfile(projectId),
  })
  const applied = useQuery({
    queryKey: queryKeys.chat.profileApplied(threadId),
    queryFn: () => api.chatProfile(undefined, threadId ?? undefined),
    enabled: Boolean(threadId),
  })
  return (
    <>
      <div className="chat-context-controls">
        <button className="secondary-action" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          <SlidersHorizontal size="var(--icon-inline)" />
          Chat context
        </button>
        {override && <span>Instructions added for the next message</span>}
      </div>
      <ModalDialog
        ariaLabelledBy={`${contextId}-title`}
        className="chat-instructions"
        open={open}
        onClose={close}
      >
        <header className="chat-context-header">
          <h2 id={`${contextId}-title`}>Chat context</h2>
          <button className="icon-button" aria-label="Close chat context" onClick={close}>
            <X size="var(--icon-control)" />
          </button>
        </header>
        <div className="chat-context-tabs" role="tablist" aria-label="Chat context sections">
          {tabs.map((value, index) => (
            <button
              key={value}
              id={`${contextId}-${value}-tab`}
              className="secondary-action"
              role="tab"
              aria-selected={tab === value}
              aria-controls={`${contextId}-${value}`}
              tabIndex={tab === value ? 0 : -1}
              onClick={() => setTab(value)}
              onKeyDown={(event) => {
                if (
                  event.key === 'ArrowLeft' ||
                  event.key === 'ArrowRight' ||
                  event.key === 'Home' ||
                  event.key === 'End'
                ) {
                  event.preventDefault()
                  const next =
                    event.key === 'Home'
                      ? 'task'
                      : event.key === 'End'
                        ? 'skills'
                        : tabs[(index + (event.key === 'ArrowLeft' ? tabs.length - 1 : 1)) % tabs.length]
                  if (!next) return
                  setTab(next)
                  document.getElementById(`${contextId}-${next}-tab`)?.focus()
                }
              }}
            >
              {value === 'instructions'
                ? 'Instructions'
                : value === 'facts'
                  ? 'Saved facts'
                  : value === 'skills'
                    ? 'Skills'
                    : 'Active task'}
            </button>
          ))}
        </div>
        <div className="chat-context-body">
          <div
            id={`${contextId}-instructions`}
            role="tabpanel"
            aria-labelledby={`${contextId}-instructions-tab`}
            hidden={tab !== 'instructions'}
          >
            {profile.isPending ? (
              <StateMessage compact kind="loading" title="Loading instructions" />
            ) : profile.isError && !profile.data ? (
              <StateMessage compact kind="error" title="Instructions could not be loaded" />
            ) : (
              profile.data?.entries.map((entry) => (
                <ProfileEditor
                  key={entry.project_id ?? 'user'}
                  entry={entry}
                  onReload={async () => {
                    const result = await profile.refetch()
                    return result.isSuccess
                      ? result.data.entries.find((saved) => saved.project_id === entry.project_id)
                      : undefined
                  }}
                  onSaved={(message) => {
                    setSavedMessage(message ?? '')
                    void profile.refetch()
                  }}
                />
              ))
            )}
            {profile.isError && profile.data && (
              <StateMessage
                compact
                kind="error"
                title="Instructions could not be refreshed"
                description="Your text is still here."
              />
            )}
            {savedMessage && (
              <StateMessage
                compact
                kind="success"
                title={savedMessage}
                action={
                  <button className="secondary-action" onClick={() => setSavedMessage('')}>
                    Dismiss
                  </button>
                }
              />
            )}
            <div className="settings-field">
              <span>
                <label htmlFor={`${contextId}-override`}>Next message only</label>
                <InfoTip label="About Next message only">Clears after you send your next message.</InfoTip>
              </span>
              <textarea
                id={`${contextId}-override`}
                maxLength={2000}
                rows={3}
                value={override}
                onChange={(event) => onOverrideChange(event.target.value)}
              />
            </div>
            {override && (
              <button className="secondary-action" onClick={() => onOverrideChange('')}>
                Clear next message instructions
              </button>
            )}
            {applied.data &&
              (applied.data.entries.some((entry) => entry.content) ||
                applied.data.instructions_override ||
                applied.data.memories.length > 0) && (
                <details>
                  <summary>Used for the last answer</summary>
                  {applied.data.entries
                    .filter((entry) => entry.content)
                    .map((entry) => (
                      <p key={entry.project_id ?? 'user'}>
                        <strong>{entry.project_id ? 'Project instructions' : 'Personal instructions'}</strong>
                        <span className="instruction-content">{entry.content}</span>
                      </p>
                    ))}
                  {applied.data.instructions_override && (
                    <p>
                      <strong>That message only</strong>
                      <span className="instruction-content">{applied.data.instructions_override}</span>
                    </p>
                  )}
                  {applied.data.memories.map((entry) => (
                    <p key={`${entry.project_id ?? 'user'}:${entry.memory_id}`}>
                      <strong>Saved fact</strong>
                      <span className="instruction-content">{entry.content}</span>
                    </p>
                  ))}
                </details>
              )}
          </div>
          <div
            id={`${contextId}-facts`}
            role="tabpanel"
            aria-labelledby={`${contextId}-facts-tab`}
            hidden={tab !== 'facts'}
          >
            <ChatMemory projectId={projectId} />
          </div>
          <div
            id={`${contextId}-skills`}
            role="tabpanel"
            aria-labelledby={`${contextId}-skills-tab`}
            hidden={tab !== 'skills'}
          >
            <ChatSkills projectId={projectId} />
          </div>

          <div
            id={`${contextId}-task`}
            role="tabpanel"
            aria-labelledby={`${contextId}-task-tab`}
            hidden={tab !== 'task'}
          >
            <ChatTask threadId={threadId} sourceMessageId={sourceMessageId} />
          </div>
        </div>
      </ModalDialog>
    </>
  )
}

function ProfileEditor({
  entry,
  onSaved,
  onReload,
}: {
  entry: ChatProfileEntry
  onSaved: (message?: string) => void
  onReload: () => Promise<ChatProfileEntry | undefined>
}) {
  const [baseline, setBaseline] = useState(entry)
  const [content, setContent] = useState(entry.content)
  const dirty = content !== baseline.content
  if (entry.version > baseline.version && !dirty) {
    setBaseline(entry)
    setContent(entry.content)
  }
  const scope = entry.project_id ? 'project' : 'personal'
  const title = entry.project_id ? 'Project instructions' : 'Personal instructions'
  const save = useMutation({
    mutationFn: (value: string) => api.saveChatProfile(baseline, value),
    onSuccess: (saved) => {
      setBaseline(saved)
      setContent(saved.content)
      onSaved(`${title} saved`)
    },
  })
  const conflict = save.error instanceof ApiError && save.error.status === 409
  return (
    <section>
      <label className="settings-field">
        {title}
        <textarea
          maxLength={4000}
          rows={4}
          value={content}
          onChange={(event) => setContent(event.target.value)}
        />
      </label>
      <div className="chat-effect-actions">
        <button disabled={save.isPending || !dirty} onClick={() => save.mutate(content)}>
          Save {scope} instructions
        </button>
        {baseline.content && (
          <button className="secondary-action" disabled={save.isPending} onClick={() => save.mutate('')}>
            Clear {scope} instructions
          </button>
        )}
        {dirty && (
          <button
            className="secondary-action"
            disabled={save.isPending}
            onClick={() => {
              setContent(baseline.content)
              save.reset()
            }}
          >
            Discard {scope} instruction changes
          </button>
        )}
      </div>
      {save.isError && (
        <>
          <StateMessage
            compact
            kind="error"
            title={conflict ? 'Instructions changed elsewhere' : 'Instructions could not be saved'}
            description={
              conflict
                ? 'Your text is still here. Reload the saved instructions before you change them.'
                : undefined
            }
          />
          <button
            className="secondary-action"
            onClick={async () => {
              const saved = await onReload()
              if (saved) {
                setBaseline(saved)
                setContent(saved.content)
                save.reset()
              }
            }}
          >
            Reload saved instructions
          </button>
        </>
      )}
    </section>
  )
}
