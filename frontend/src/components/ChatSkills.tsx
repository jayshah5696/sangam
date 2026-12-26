import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { MoreHorizontal } from 'lucide-react'
import { api, writeFailureMessage, type SkillSummary } from '../api'
import { ActionMenu, ActionMenuItem } from './ActionMenu'
import { StateMessage } from './ui/StateMessage'
import { queryKeys } from '../queryKeys'

export function ChatSkills({ projectId }: { projectId?: string }) {
  const queryClient = useQueryClient()
  const [copiedSkill, setCopiedSkill] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const skillsQuery = useQuery({
    queryKey: queryKeys.chat.skills(projectId),
    queryFn: () => api.listChatSkills(projectId),
  })

  const unregisterMutation = useMutation({
    mutationFn: (skillId: string) => api.unregisterChatSkill(skillId),
    onSuccess: async () => {
      setErrorMessage(null)
      await queryClient.invalidateQueries({ queryKey: queryKeys.chat.skillsRoot })
    },
    onError: (error) => setErrorMessage(writeFailureMessage(error, 'The skill could not be removed.')),
  })

  const copySlashCommand = async (name: string) => {
    try {
      await navigator.clipboard.writeText(`/${name}`)
      setErrorMessage(null)
      setCopiedSkill(name)
      setTimeout(() => setCopiedSkill(null), 2000)
    } catch {
      setErrorMessage('Could not copy the slash command. Try again.')
    }
  }

  if (skillsQuery.isPending) return <StateMessage compact kind="loading" title="Loading skills" />
  if (skillsQuery.isError) {
    return (
      <StateMessage
        compact
        kind="error"
        title="Skills could not be loaded"
        action={<button onClick={() => void skillsQuery.refetch()}>Retry</button>}
      />
    )
  }
  return (
    <>
      {errorMessage && (
        <p className="error-text" role="alert">
          {errorMessage}
        </p>
      )}
      {skillsQuery.data.length === 0 ? (
        <StateMessage
          compact
          kind="empty"
          title="No chat skills yet"
          description="Open a Markdown document that starts with a name and description. Then select Add chat skill in its properties."
        />
      ) : (
        <ul className="page-list">
          {skillsQuery.data.map((skill: SkillSummary) => (
            <li key={skill.skill_id} className="page-row chat-skill">
              <div>
                <p>{skill.description}</p>
                {skill.origin === 'project' && <span className="muted">Project skill</span>}
                {skill.has_scripts && <span className="muted">Scripts in this skill do not run</span>}
                {skill.diagnostics?.map((diagnostic) => (
                  <span key={diagnostic} className="error-text" role="note">
                    {diagnostic}
                  </span>
                ))}
              </div>
              <button className="chat-skill-command" onClick={() => void copySlashCommand(skill.name)}>
                {copiedSkill === skill.name ? 'Copied' : `/${skill.name}`}
              </button>
              <ActionMenu
                className="icon-button"
                label={`Actions for ${skill.name}`}
                icon={<MoreHorizontal size="var(--icon-control)" />}
              >
                {(close) => (
                  <>
                    <OpenDocumentItem documentId={skill.document_id} onSelect={close} />
                    <ActionMenuItem
                      aria-label={`Remove ${skill.name}`}
                      disabled={unregisterMutation.isPending}
                      onSelect={() => {
                        close()
                        unregisterMutation.mutate(skill.skill_id)
                      }}
                    >
                      Remove skill
                    </ActionMenuItem>
                  </>
                )}
              </ActionMenu>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

function OpenDocumentItem({ documentId, onSelect }: { documentId: string; onSelect: () => void }) {
  const navigate = useNavigate()
  return (
    <ActionMenuItem
      onSelect={() => {
        onSelect()
        void navigate({ to: '/documents/$documentId', params: { documentId } })
      }}
    >
      Open document
    </ActionMenuItem>
  )
}
