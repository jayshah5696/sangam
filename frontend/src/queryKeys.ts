import type { ActivityFilters, SearchFilters } from './api'

export const queryKeys = {
  activity: {
    root: ['activity'] as const,
    list: (filters: ActivityFilters, page: number, refreshKey: number) =>
      ['activity', filters, page, refreshKey] as const,
    filterDirectory: ['activity-filter-directory'] as const,
    summaryRoot: ['activity-summary'] as const,
    summary: (filters: ActivityFilters, refreshKey: number) =>
      ['activity-summary', filters, refreshKey] as const,
    accessHealth: ['activity-summary', 'access-health'] as const,
  },
  agentTokens: {
    root: ['agent-tokens'] as const,
  },
  annotations: {
    root: ['annotations'] as const,
    forDocument: (documentId: string) => ['annotations', documentId] as const,
    list: (documentId: string, query: string) => ['annotations', documentId, query] as const,
    history: (annotationId: string) => ['annotation-history', annotationId] as const,
    historyRoot: ['annotation-history'] as const,
  },
  assignments: {
    root: ['assignments'] as const,
    forProject: (projectId: string) => ['assignments', projectId] as const,
    detailRoot: ['assignment'] as const,
    detail: (proposalId: string) => ['assignment', proposalId] as const,
    forDocumentRoot: ['document-assignments'] as const,
    forDocument: (documentId: string) => ['document-assignments', documentId] as const,
  },
  backlinks: {
    forDocument: (documentId: string) => ['backlinks', documentId] as const,
  },
  backups: {
    root: ['backups'] as const,
  },
  chat: {
    config: ['chat-config'] as const,
    agentSettings: ['chat-agent-settings'] as const,
    connections: ['chat-connections'] as const,
    models: ['chat-models'] as const,
    profileRoot: ['chat-profile'] as const,
    profile: (projectId: string | null | undefined) => ['chat-profile', projectId] as const,
    profileAppliedRoot: ['chat-profile-applied'] as const,
    profileApplied: (threadId: string | null | undefined) => ['chat-profile-applied', threadId] as const,
    skillsRoot: ['chat-skills'] as const,
    skills: (projectId: string | null | undefined) => ['chat-skills', projectId] as const,
    memoryRoot: ['chat-memory'] as const,
    memory: (projectId: string | null | undefined, offset: number) =>
      ['chat-memory', projectId, offset] as const,
    task: (threadId: string | null | undefined) => ['chat-task', threadId] as const,
    source: (threadId: string | null | undefined, itemId: string, offset: number) =>
      ['chat-source', threadId, itemId, offset] as const,
    effects: (threadId: string | null | undefined) => ['chat-effects', threadId] as const,
    effectsSummary: (threadId: string | null | undefined) => ['chat-effects-summary', threadId] as const,
    proposalsRoot: ['chat-proposals'] as const,
    workspaceReviewProposals: ['chat-proposals', 'workspace-review'] as const,
    proposals: (documentId: string | null | undefined, threadId: string | null | undefined) =>
      ['chat-proposals', documentId, threadId] as const,
  },
  document: {
    root: ['document'] as const,
    detail: (documentId: string | null | undefined) => ['document', documentId] as const,
    review: (documentId: string) => ['document', documentId, 'review'] as const,
    revisionReview: (documentId: string, revisionId: string) =>
      ['document', documentId, 'revision', revisionId, 'review'] as const,
    conflictHead: (documentId: string) => ['document-conflict-head', documentId] as const,
    history: (documentId: string) => ['history', documentId] as const,
    revision: (documentId: string | null | undefined, revisionId: string | null | undefined) =>
      ['revision', documentId, revisionId] as const,
    projectContext: (
      documentId: string,
      project: string | undefined,
      page: number | undefined,
      annotation: string | undefined,
    ) => ['project-document-context', documentId, project, page, annotation] as const,
  },
  documents: {
    root: ['documents'] as const,
    all: ['documents', 'all'] as const,
    tree: ['documents', 'tree'] as const,
    welcome: ['documents', 'welcome'] as const,
    names: (name: string) => ['documents', 'names', name] as const,
    searchPanelRoot: ['documents', 'search-panel'] as const,
    searchPanel: (filters: SearchFilters) => ['documents', 'search-panel', filters] as const,
    comments: (documentId: string) => ['documents', documentId, 'comments'] as const,
  },
  folders: {
    root: ['folders'] as const,
  },
  health: {
    root: ['health'] as const,
  },
  htmlJavascriptSettings: {
    root: ['html-javascript-settings'] as const,
  },
  karakeep: {
    health: ['karakeep', 'health'] as const,
    imports: ['karakeep', 'imports'] as const,
    bookmarksRoot: ['karakeep', 'bookmarks'] as const,
    bookmarks: (query: string) => ['karakeep', 'bookmarks', query] as const,
    import: (importId: string | null | undefined) => ['karakeep', 'import', importId] as const,
  },
  mcpSettings: {
    root: ['mcp-settings'] as const,
  },
  projects: {
    root: ['projects'] as const,
    detailRoot: ['project'] as const,
    detail: (projectId: string | null | undefined) => ['project', projectId] as const,
    briefing: (projectId: string) => ['project-briefing', projectId] as const,
    availableThreads: ['project-available-threads'] as const,
    availableAnnotations: (projectId: string, version: number | undefined) =>
      ['project-available-annotations', projectId, version] as const,
    draftsContent: (projectId: string, draftsSignature: string | undefined) =>
      ['project-drafts-content', projectId, draftsSignature] as const,
  },
  publications: {
    root: ['publications'] as const,
    forDocumentRoot: ['publication'] as const,
    forDocument: (documentId: string) => ['publication', documentId] as const,
    contentRoot: ['publication-content'] as const,
    content: (slug: string, revision: string | undefined, token: string | undefined) =>
      ['publication-content', slug, revision, token] as const,
  },
  reconciliation: {
    root: ['reconciliation'] as const,
  },
  savedViews: {
    root: ['saved-views'] as const,
  },
  tags: {
    root: ['tags'] as const,
  },
  trash: {
    root: ['trash'] as const,
  },
  trustedPreview: {
    root: ['trusted-preview'] as const,
    grant: (documentId: string, revisionId: string, trustOrToken: number | string | undefined) =>
      ['trusted-preview', documentId, revisionId, trustOrToken] as const,
  },
} as const
