import {
  chatMemoryPreviewSchema,
  chatProfileUpdateSchema,
  taskCorrectionPreviewSchema,
  type ChatEffect,
} from '../api'
import type { EffectReview } from '../chatEffectCopy'
import { StateMessage } from './ui/StateMessage'

/** Review one exact change to one resource before chat is allowed to make it. */
export function ChatEffectConfirmation({
  effect,
  review,
  pending,
  error,
  onApprove,
  onCancel,
}: {
  effect: ChatEffect
  review: EffectReview
  pending: boolean
  error: boolean
  onApprove: () => void
  onCancel: () => void
}) {
  const expires = new Date(effect.expires_at).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  })
  const profile =
    effect.capability_id === 'update_chat_profile' ? chatProfileUpdateSchema.safeParse(effect.preview) : null
  const memory =
    effect.capability_id === 'update_chat_memory' ? chatMemoryPreviewSchema.safeParse(effect.preview) : null
  const task =
    effect.capability_id === 'correct_task_state'
      ? taskCorrectionPreviewSchema.safeParse(effect.preview)
      : null
  return (
    <section
      className="chat-effect-confirmation"
      role="alertdialog"
      aria-labelledby={`review-title-${effect.effect_id}`}
      aria-describedby={`review-detail-${effect.effect_id}`}
    >
      <header id={`review-detail-${effect.effect_id}`}>
        <h3 id={`review-title-${effect.effect_id}`}>{review.title}</h3>
        {effect.effect_class === 'external' && <p>This changes what readers can see.</p>}
        <div className="page-row-meta">
          {review.detail.map((fact) => (
            <span key={fact}>{fact}</span>
          ))}
          <span>Expires at {expires}</span>
        </div>
      </header>
      {profile?.success && (
        <pre className="instruction-content" aria-label="Instructions to save">
          {profile.data.content || '(Instructions are removed)'}
        </pre>
      )}
      {task?.success && (
        <pre className="instruction-content" aria-label="Correction to save">
          {`Current: ${task.data.before.notes.find((note) => note.key === task.data.key)?.text ?? ''}\n`}
          {`New: ${task.data.text || '(removed)'}`}
        </pre>
      )}
      {memory?.success && (
        <pre className="instruction-content" aria-label="Fact">
          {memory.data.previous_content ? `Current: ${memory.data.previous_content}\n` : ''}
          {memory.data.action === 'forget' ? 'Past chats still contain it.' : `New: ${memory.data.content}`}
        </pre>
      )}
      {error && <StateMessage compact kind="error" title="Your decision could not be saved. Try again." />}
      <div className="chat-effect-actions">
        <button type="button" className="primary-button" disabled={pending} onClick={onApprove}>
          {pending ? 'Applying…' : review.approveLabel}
        </button>
        <button type="button" disabled={pending} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  )
}
