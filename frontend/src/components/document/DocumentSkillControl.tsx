import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, writeFailureMessage, type Document } from '../../api'
import { InfoTip } from '../ui/InfoTip'
import { StateMessage } from '../ui/StateMessage'
import { queryKeys } from '../../queryKeys'

export function DocumentSkillControl({ document }: { document: Document }) {
  const queryClient = useQueryClient()
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const skillsQuery = useQuery({
    queryKey: queryKeys.chat.skillsRoot,
    queryFn: () => api.listChatSkills(),
  })
  const skill = skillsQuery.data?.find((s) => s.document_id === document.document_id)

  const registerMutation = useMutation({
    mutationFn: () => api.registerChatSkill(document.document_id),
    onSuccess: async () => {
      setErrorMessage(null)
      await queryClient.invalidateQueries({ queryKey: queryKeys.chat.skillsRoot })
    },
    onError: (error) => {
      setErrorMessage(writeFailureMessage(error, 'The chat skill could not be added.'))
    },
  })

  const unregisterMutation = useMutation({
    mutationFn: (skillId: string) => api.unregisterChatSkill(skillId),
    onSuccess: async () => {
      setErrorMessage(null)
      await queryClient.invalidateQueries({ queryKey: queryKeys.chat.skillsRoot })
    },
    onError: (error) => {
      setErrorMessage(writeFailureMessage(error, 'The chat skill could not be removed.'))
    },
  })

  const problems = [
    ...(skill?.has_scripts ? ['Scripts in this skill do not run in chat.'] : []),
    ...(skill?.diagnostics ?? []),
  ]

  return (
    <section className="document-skill-section">
      <div className="inspector-section-title">
        <h3>Chat skill</h3>
        <InfoTip label="About Chat skill">
          Chat can follow this document as instructions. The document must start with a YAML block that has{' '}
          <code>name</code> and <code>description</code>.
        </InfoTip>
      </div>
      {skill && <code>/{skill.name}</code>}
      {problems.map((problem) => (
        <p key={problem} className="error-text" role="alert">
          {problem}
        </p>
      ))}
      {skill ? (
        <button
          className="secondary-action"
          disabled={unregisterMutation.isPending}
          onClick={() => unregisterMutation.mutate(skill.skill_id)}
        >
          {unregisterMutation.isPending ? 'Removing…' : 'Remove chat skill'}
        </button>
      ) : (
        <button
          className="secondary-action"
          disabled={registerMutation.isPending}
          onClick={() => registerMutation.mutate()}
        >
          {registerMutation.isPending ? 'Adding…' : 'Add chat skill'}
        </button>
      )}
      {errorMessage && <StateMessage compact kind="error" title={errorMessage} />}
    </section>
  )
}
