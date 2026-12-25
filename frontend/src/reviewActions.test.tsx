// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  refreshProposal: vi.fn(),
  proposalAssignments: vi.fn(),
  listChatProposals: vi.fn(),
  applyChatProposal: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({ Link: () => null, useNavigate: () => mocks.navigate }))
vi.mock('./workbench', () => ({ useWorkbench: () => ({ ensureDocumentOpen: vi.fn() }) }))
vi.mock('./components/RevisionMergeView', () => ({ RevisionMergeView: () => null }))
vi.mock('./components/projects/ProjectAssignments', () => ({ AssignmentStatus: () => null }))
vi.mock('./api', () => ({
  api: {
    ...mocks,
    listDocuments: async () => [],
    getDocument: async () => ({ document_id: 'doc-1', current_revision_id: 'rev-1', content: 'Original' }),
    revision: async () => ({ revision_id: 'rev-1', content: 'Original' }),
    dismissChatProposal: vi.fn(),
  },
}))

import { ReviewInbox } from './review'

const proposal = {
  proposal_id: 'proposal-1',
  document_id: 'doc-1',
  thread_id: null,
  expected_revision_id: 'rev-1',
  content: 'Proposed',
  status: 'pending',
  created_at: '2026-01-01T00:00:00Z',
}

let client: QueryClient

beforeEach(() => {
  vi.resetAllMocks()
  mocks.listChatProposals.mockResolvedValue([proposal])
  mocks.proposalAssignments.mockResolvedValue([])
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
})
afterEach(cleanup)

async function openRevisionPrompt() {
  render(
    <QueryClientProvider client={client}>
      <ReviewInbox />
    </QueryClientProvider>,
  )
  fireEvent.click(await screen.findByRole('button', { name: /request a revision/i }))
}

const instructionInput = () => screen.getByLabelText<HTMLInputElement>('What should be revised?')
const instruct = (value: string) => fireEvent.change(instructionInput(), { target: { value } })
const generate = () => fireEvent.click(screen.getByRole('button', { name: 'Generate fresh candidate' }))
const sentKeys = () => mocks.refreshProposal.mock.calls.map((call) => call[3])

it('reuses the request key for an identical retry and changes it with the instruction', async () => {
  mocks.refreshProposal.mockRejectedValue(new Error('unavailable'))
  await openRevisionPrompt()
  instruct('Tighten it')
  for (const attempt of [1, 2]) {
    generate()
    await waitFor(() => expect(mocks.refreshProposal).toHaveBeenCalledTimes(attempt))
    await waitFor(() => expect(instructionInput().disabled).toBe(false))
  }
  instruct('Tighten it more')
  generate()
  await waitFor(() => expect(mocks.refreshProposal).toHaveBeenCalledTimes(3))
  const [first, retry, changed] = sentKeys()
  expect(retry).toBe(first)
  expect(changed).not.toBe(first)
})

it('sends one request for a double click and locks the inputs until it settles', async () => {
  let settle: (assignment: { status: string }) => void = () => undefined
  mocks.refreshProposal.mockReturnValue(new Promise((resolve) => (settle = resolve)))
  await openRevisionPrompt()
  instruct('Tighten it')
  generate()
  generate()
  await waitFor(() => expect(instructionInput().disabled).toBe(true))
  expect(mocks.refreshProposal).toHaveBeenCalledOnce()
  expect(screen.getByLabelText<HTMLInputElement>(/dismissal note/i).disabled).toBe(true)
  await act(async () => settle({ status: 'pending' }))
  await waitFor(() => expect(screen.queryByLabelText('What should be revised?')).toBeNull())
})

it('hands off to chat once, and unlocks when chat cannot open', async () => {
  let fail: (error: Error) => void = () => undefined
  mocks.navigate.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)))
  await openRevisionPrompt()
  instruct('Tighten it')
  const handOff = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Prepare revision request in chat' }))
  handOff()
  handOff()
  expect(mocks.navigate).toHaveBeenCalledOnce()
  expect(instructionInput().disabled).toBe(true)
  await act(async () => fail(new Error('blocked')))
  expect(screen.getByText('Chat could not be opened')).toBeTruthy()
  expect(instructionInput().disabled).toBe(false)
})

it('refreshes the inbox once per completed assignment', async () => {
  const completed = (id: string) => ({ assignment_id: id, status: 'completed' })
  mocks.proposalAssignments.mockResolvedValue([completed('one')])
  await openRevisionPrompt()
  await waitFor(() => expect(mocks.listChatProposals).toHaveBeenCalledTimes(2))
  const refetchAssignments = () =>
    act(() => client.refetchQueries({ predicate: (query) => query.state.data !== undefined }))

  mocks.proposalAssignments.mockResolvedValue([completed('one'), completed('two')])
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  await refetchAssignments()
  await waitFor(() => expect(invalidate).toHaveBeenCalledOnce())
  mocks.proposalAssignments.mockResolvedValue([completed('two'), completed('one')])
  await refetchAssignments()
  expect(invalidate).toHaveBeenCalledOnce()
})
