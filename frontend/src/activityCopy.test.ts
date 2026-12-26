import { expect, it } from 'vitest'
import { actionLabel } from './activityCopy'

it('does not say a refused action happened', () => {
  expect(actionLabel('create', true)).toBe('Created')
  expect(actionLabel('create', false)).toBe('Create')
  expect(actionLabel('sync_files', true)).toBe('Sync files')
})
