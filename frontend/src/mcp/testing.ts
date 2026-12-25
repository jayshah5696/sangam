import { App } from '@modelcontextprotocol/ext-apps'
import type { z } from 'zod'
import type { AppAction, AssistantResult, proposalPassageSchema, Workspace } from './contracts'

type ActionOf<T extends AppAction['type']> = Extract<AppAction, { type: T }>
export type ToolReply = Awaited<ReturnType<App['callServerTool']>>

export function reply(structuredContent: ToolReply['structuredContent']): ToolReply {
  return { content: [], structuredContent }
}

export function failure(code: string, message: string, outcome?: 'rejected' | 'committed' | 'unknown') {
  return {
    ...reply({
      error: { code, message },
      mutation: outcome ? { operation_key: 'operation', outcome } : undefined,
    }),
    isError: true,
  }
}

export function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  let reject: (reason: Error) => void = () => {}
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

/** A tool server backed by a table of handlers. Every requested action is recorded in order. */
export function fakeServer() {
  const actions: AppAction[] = []
  const handlers = new Map<AppAction['type'], (action: AppAction) => ToolReply | Promise<ToolReply>>()
  const callServerTool: App['callServerTool'] = async (params) => {
    // SAFETY: The components under test send only typed AppAction arguments.
    const action = params.arguments?.action as AppAction
    actions.push(action)
    const handler = handlers.get(action.type)
    if (!handler) throw new Error(`No handler for ${action.type}`)
    return handler(action)
  }
  return {
    callServerTool,
    actions,
    on<T extends AppAction['type']>(
      type: T,
      handler: (action: ActionOf<T>) => ToolReply | Promise<ToolReply>,
    ) {
      // SAFETY: Handlers are stored under the action type that selects them.
      handlers.set(type, (action) => handler(action as ActionOf<T>))
    },
    count: (type: AppAction['type']) => actions.filter((action) => action.type === type).length,
  }
}

/** Builds an App whose tool calls go to the given fake server. */
export function appFor(server: ReturnType<typeof fakeServer>) {
  const app = new App({ name: 'test', version: '0' }, {})
  app.callServerTool = server.callServerTool
  return app
}

export function makeWorkspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    workspace_id: 'w1',
    version: 1,
    view_version: 1,
    location: { kind: 'text', anchor: 0, head: 0, scroll_top: 0 },
    base_revision_id: 'r1',
    draft: null,
    conflict: false,
    can_update: true,
    can_publish: false,
    can_annotate: false,
    document: makeDocument('d1', 'First', 'Saved text'),
    proposal_version: '1:1',
    can_infer: true,
    create_prefixes: null,
    assistant_request_key: null,
    assistant_status: null,
    assistant_unavailable: false,
    comparison: null,
    layout: {
      layout_id: 'l1',
      version: 1,
      active_workspace_id: 'w1',
      unavailable_count: 0,
      comparison_workspace_id: null,
      tabs: [makeTab('w1', 'd1', 'First'), makeTab('w2', 'd2', 'Second')],
    },
    ...overrides,
  }
}

export function makeDocument(documentId: string, title: string, content: string): Workspace['document'] {
  return {
    document_id: documentId,
    title,
    path: `${documentId}.md`,
    current_revision_id: 'r1',
    content_type: 'text/markdown',
    content,
  }
}

function makeTab(workspaceId: string, documentId: string, title: string) {
  return {
    workspace_id: workspaceId,
    document_id: documentId,
    title,
    path: `${documentId}.md`,
    has_draft: false,
    current_revision_id: 'r1',
  }
}

type ProposalPassage = z.infer<typeof proposalPassageSchema>

export function makeProposal(id: string, overrides: Partial<ProposalPassage> = {}): ProposalPassage {
  return {
    proposal_id: id,
    document_id: 'd1',
    expected_revision_id: 'r1',
    applied_revision_id: null,
    summary: `Proposal ${id}`,
    status: 'pending',
    content: `Wording ${id}`,
    content_kind: 'proposed',
    current_revision_id: 'r1',
    next_offset: null,
    sources_retrieved_truncated: false,
    evidence_status: 'not_recorded',
    evidence: null,
    rationale: null,
    citations: [],
    sources_retrieved: [],
    ...overrides,
  }
}

export function makeAssistantResult(overrides: Partial<AssistantResult> = {}): AssistantResult {
  return {
    request_key: 'k1',
    conversation_id: 'c1',
    status: 'completed',
    run_id: 'run1',
    answer: null,
    next_offset: null,
    error: null,
    proposals: [],
    effects: [],
    artifacts_truncated: false,
    resource_uri: 'sangam://assistant/k1',
    message: '',
    ...overrides,
  }
}
