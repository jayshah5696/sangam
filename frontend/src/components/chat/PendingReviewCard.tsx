import { z } from 'zod'
import { organizationOperationSchema, type ChatEffect, type OrganizationOperation } from '../../api'
import { describeEffectReview, type ResourceNames } from '../../chatEffectCopy'
import {
  ChatCreateConfirmation,
  parseCreateConfirmation,
  type CreateConfirmationRequest,
} from '../ChatCreateConfirmation'
import { ChatEffectConfirmation } from '../ChatEffectConfirmation'
import { OrganizationPlanConfirmation } from './OrganizationPlanConfirmation'
import {
  parsePublishConfirmation,
  PublishConfirmationCard,
  type PublishConfirmationRequest,
} from './PublishConfirmation'

export type ReviewView =
  | { kind: 'publish'; request: PublishConfirmationRequest }
  | { kind: 'create'; request: CreateConfirmationRequest }
  | { kind: 'organization'; operations: OrganizationOperation[] }
  | { kind: 'generic' }
export type PendingReview = { effect: ChatEffect; view: ReviewView }

/** The card for an effect, or null when its preview cannot be shown exactly. */
export function reviewViewFor(effect: ChatEffect): ReviewView | null {
  if (effect.capability_id === 'publish_document') {
    const request = parsePublishConfirmation(effect.preview)
    return request && { kind: 'publish', request }
  }
  if (effect.capability_id === 'create_document') {
    const request = parseCreateConfirmation(effect.preview)
    return request && { kind: 'create', request }
  }
  if (effect.capability_id === 'apply_workspace_organization_plan') {
    const parsed = z.array(organizationOperationSchema).safeParse(effect.preview.operations)
    return parsed.success ? { kind: 'organization', operations: parsed.data } : null
  }
  return describeEffectReview(effect) && { kind: 'generic' }
}

export function PendingReviewCard({
  review,
  names,
  deciding,
  error,
  onApprove,
  onCancel,
}: {
  review: PendingReview
  names?: ResourceNames
  deciding: boolean
  error: boolean
  onApprove: () => void
  onCancel: () => void
}) {
  const { view, effect } = review
  if (view.kind === 'publish')
    return (
      <PublishConfirmationCard
        request={view.request}
        publishing={deciding}
        error={error}
        onApprove={onApprove}
        onCancel={onCancel}
      />
    )
  if (view.kind === 'create')
    return (
      <ChatCreateConfirmation
        request={view.request}
        pending={deciding}
        error={error}
        onApprove={onApprove}
        onCancel={onCancel}
      />
    )
  if (view.kind === 'organization')
    return (
      <OrganizationPlanConfirmation
        effect={effect}
        operations={view.operations}
        names={names}
        pending={deciding}
        error={error}
        onApprove={onApprove}
        onCancel={onCancel}
      />
    )
  const description = describeEffectReview(effect, names)
  if (!description) return null
  return (
    <ChatEffectConfirmation
      effect={effect}
      review={description}
      pending={deciding}
      error={error}
      onApprove={onApprove}
      onCancel={onCancel}
    />
  )
}
