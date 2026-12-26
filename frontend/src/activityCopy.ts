import type { OperationEvent } from './api'

const pastTense = new Map([
  ['create', 'Created'],
  ['read', 'Read'],
  ['update', 'Edited'],
  ['delete', 'Deleted'],
  ['restore', 'Restored'],
  ['move', 'Moved'],
  ['duplicate', 'Duplicated'],
  ['import', 'Imported'],
  ['issue', 'Created'],
  ['publish', 'Published'],
  ['unpublish', 'Unpublished'],
  ['materialize', 'Saved to a file'],
  ['tag', 'Tagged'],
])

const typeNames = new Map([
  ['agent_token', 'access token'],
  ['pdf_document', 'PDF'],
])

export const outcomeLabel = {
  accepted: 'Completed',
  denied: 'Denied',
  conflict: 'Conflict',
  failed: 'Failed',
} satisfies Record<OperationEvent['outcome'], string>

export const words = (value: string) => value.replaceAll('_', ' ')
export const typeLabel = (type: string) => typeNames.get(type) ?? words(type)

/** "Created" for an action that took effect, "Create" for one that was refused or failed. */
export function actionLabel(action: string, tookEffect: boolean): string {
  return (
    (tookEffect && pastTense.get(action)) || words(action).replace(/^./, (letter) => letter.toUpperCase())
  )
}

export function countLabel(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`
}
