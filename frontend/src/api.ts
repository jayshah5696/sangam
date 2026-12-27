import { z } from 'zod'
import * as contract from './generated/zod.gen'

export const taskNoteSchema = contract.taskNoteSchema
export const taskStateSchema = contract.taskStateSchema
  .required({ through_item_id: true, source_hashes: true, run_status: true })
  .extend({
    dismissed_keys: z.array(z.string()).max(12).default([]),
    effects: z
      .array(z.object({ effect_id: z.string(), capability_id: z.string(), status: z.string() }))
      .max(10),
  })
export const taskCorrectionSchema = contract.taskCorrectionSchema
export const taskCorrectionPreviewSchema = taskCorrectionSchema.extend({ before: taskStateSchema })
export const historyPageSchema = contract.historyPageSchema
export type TaskState = z.infer<typeof taskStateSchema>
export type TaskNote = z.infer<typeof taskNoteSchema>

export const skillSummarySchema = contract.skillSummarySchema.extend({
  project_id: z.string().nullable().default(null),
  diagnostics: z.array(z.string()).default([]),
})
export type SkillSummary = z.infer<typeof skillSummarySchema>

export const chatMemoryEntrySchema = contract.memoryEntrySchema.required({
  project_id: true,
  source_thread_id: true,
  source_item_id: true,
})
export const chatMemoryChangeSchema = contract.memoryChangeSchema.required({
  project_id: true,
  source_thread_id: true,
  source_item_id: true,
})
export const chatMemoryPageSchema = contract.memoryPageSchema.extend({
  entries: z.array(chatMemoryEntrySchema).max(20),
})
export const chatMemoryPreviewSchema = chatMemoryChangeSchema.extend({
  previous_content: z.string().max(2000).nullable(),
})
export type ChatMemoryEntry = z.infer<typeof chatMemoryEntrySchema>
export type ChatMemoryChange = z.infer<typeof chatMemoryChangeSchema>

export const chatProfileEntrySchema = contract.profileEntrySchema.required({ project_id: true })
export const chatProfileUpdateSchema = contract.updateProfileSchema.required({ project_id: true })
export const chatProfileContextSchema = contract.profileContextSchema.required({ project_id: true }).extend({
  entries: z.array(chatProfileEntrySchema).max(2),
  memories: z.array(chatMemoryEntrySchema).max(20).default([]),
})
export type ChatProfileEntry = z.infer<typeof chatProfileEntrySchema>

export const searchMatchSchema = contract.searchMatchSchema.required({
  exact: true,
  line: true,
  heading: true,
  page_number: true,
  annotation_id: true,
})
export type SearchMatch = z.infer<typeof searchMatchSchema>

export const tagSchema = contract.tagSchema
export type Tag = z.infer<typeof tagSchema>

export const documentSchema = contract.documentSchema
  .required({
    tags: true,
    pdf_page_count: true,
    pdf_extraction_status: true,
    pdf_extraction_error: true,
    supersedes_document_id: true,
  })
  .extend({ search_matches: z.array(searchMatchSchema).nullish() })
export type Document = z.infer<typeof documentSchema>

export const documentSummarySchema = documentSchema.omit({ content: true })
export type DocumentSummary = z.infer<typeof documentSummarySchema>

export const karakeepAssetSchema = contract.karakeepAssetSchema.required({ file_name: true })

export const karakeepBookmarkSchema = contract.karakeepBookmarkSchema
  .required({
    source_url: true,
    author: true,
    modified_at: true,
    tags: true,
    imported_document_id: true,
    import_status: true,
  })
  .extend({ assets: z.array(karakeepAssetSchema) })
export type KarakeepBookmark = z.infer<typeof karakeepBookmarkSchema>

export const karakeepBookmarkPageSchema = contract.karakeepBookmarkPageSchema
  .required({ next_cursor: true })
  .extend({ bookmarks: z.array(karakeepBookmarkSchema) })

export const karakeepConnectionSchema = contract.karakeepConnectionSchema

export const karakeepImportSchema = contract.karakeepImportSchema
  .required({
    source_url: true,
    title: true,
    author: true,
    source_created_at: true,
    source_modified_at: true,
    tags: true,
  })
  .extend({ assets: z.array(karakeepAssetSchema) })
export type KarakeepImport = z.infer<typeof karakeepImportSchema>

export const karakeepImportDetailSchema = contract.karakeepImportDetailSchema
  .required({
    source_url: true,
    title: true,
    author: true,
    source_created_at: true,
    source_modified_at: true,
    tags: true,
    document_title: true,
    current_revision_id: true,
    working_copy: true,
    accepted_markdown: true,
    pending_markdown: true,
  })
  .extend({ assets: z.array(karakeepAssetSchema) })
export type KarakeepImportDetail = z.infer<typeof karakeepImportDetailSchema>

export const folderSchema = contract.folderSchema.required({ tags: true })
export type Folder = z.infer<typeof folderSchema>

const organizationMetadataFields = {
  expected_category: true,
  expected_tag_ids: true,
  category: true,
  tag_ids: true,
} as const

export const organizationOperationSchema = z.discriminatedUnion('kind', [
  contract.organizationCreateFolderSchema.required({ category: true, tag_ids: true }),
  contract.organizationMoveDocumentSchema,
  contract.organizationMaterializeDocumentSchema,
  contract.organizationTrashDocumentSchema,
  contract.organizationCreateTagSchema,
  contract.organizationRestoreDocumentSchema,
  contract.organizationDuplicateDocumentSchema.required({ title: true, destination_path: true }),
  contract.organizationMoveFolderSchema,
  contract.organizationUpdateDocumentMetadataSchema.required(organizationMetadataFields),
  contract.organizationUpdateFolderMetadataSchema.required(organizationMetadataFields),
])
export type OrganizationOperation = z.infer<typeof organizationOperationSchema>

export const organizationPlanResultSchema = contract.organizationPlanResultSchema.extend({
  items: z
    .array(
      contract.organizationPlanItemResultSchema.required({
        resource_id: true,
        path: true,
        operation_key: true,
      }),
    )
    .max(100),
})
export type OrganizationPlanResult = z.infer<typeof organizationPlanResultSchema>

export const revisionSchema = contract.revisionSchema.required({
  actor_display_name: true,
  actor_kind: true,
  operation_id: true,
})
export type Revision = z.infer<typeof revisionSchema>

export const revisionSummarySchema = revisionSchema.omit({ content: true })
export type RevisionSummary = z.infer<typeof revisionSummarySchema>

export const revisionPageSchema = contract.revisionPageSchema
  .required({ next_cursor: true })
  .extend({ items: z.array(revisionSummarySchema) })
export type RevisionPage = z.infer<typeof revisionPageSchema>

export const revisionDiffSchema = contract.revisionDiffSchema
export type RevisionDiff = z.infer<typeof revisionDiffSchema>

export const documentCommentSchema = contract.documentCommentSchema.required({ resolved_at: true })
export type DocumentComment = z.infer<typeof documentCommentSchema>

export const createDocumentCommentRequestSchema = contract.createDocumentCommentRequestSchema
export type CreateDocumentCommentRequest = z.input<typeof createDocumentCommentRequestSchema>

export const resolveDocumentCommentRequestSchema = contract.resolveDocumentCommentRequestSchema
export type ResolveDocumentCommentRequest = z.infer<typeof resolveDocumentCommentRequestSchema>

export const reconciliationConflictSchema = contract.reconciliationConflictSchema.extend({
  conflict_type: z.enum(['unexpected_hash', 'possible_move', 'unknown_file']),
})
export type ReconciliationConflict = z.infer<typeof reconciliationConflictSchema>

export const reconciliationReportSchema = contract.reconciliationReportSchema.extend({
  conflicts: z.array(reconciliationConflictSchema),
})

export const backupSetSchema = contract.backupSetSchema.required({ verified_at: true })
export type BackupSet = z.infer<typeof backupSetSchema>

export const tokenScopeSchema = contract.tokenScopeSchema.required({ path_prefix: true })
export type TokenScope = z.infer<typeof tokenScopeSchema>

export const agentTokenSchema = contract.agentTokenSchema.extend({ scopes: z.array(tokenScopeSchema) })
export type AgentToken = z.infer<typeof agentTokenSchema>

export const issuedAgentTokenSchema = contract.issuedAgentTokenSchema.extend({
  scopes: z.array(tokenScopeSchema),
})
export type IssuedAgentToken = z.infer<typeof issuedAgentTokenSchema>

export const operationEventSchema = contract.operationEventSchema.extend({
  details: z.object({
    current_revision_id: z.string().optional(),
    expected_revision_id: z.string().optional(),
    current_metadata_version: z.number().optional(),
    expected_metadata_version: z.number().optional(),
    capability: z.string().optional(),
    via: z.string().optional(),
    approved_by: z.string().optional(),
  }),
})
export type OperationEvent = z.infer<typeof operationEventSchema>

const activityProblemAcknowledgementSchema = contract.activityProblemAcknowledgementSchema

export const agentAccessHealthSchema = contract.agentAccessHealthSchema

export const activitySummarySchema = contract.activitySummarySchema
export type ActivitySummary = z.infer<typeof activitySummarySchema>
export type ActivityFilters = {
  actorId?: string
  outcome?: OperationEvent['outcome']
  tokenId?: string
  action?: string
  resourceType?: string
  resourceId?: string
  path?: string
  errorCode?: string
  operationId?: string
  via?: 'chat' | 'mcp'
  attention?: boolean
  since?: string
  until?: string
}

function activityParams(filters: ActivityFilters): URLSearchParams {
  const params = new URLSearchParams()
  const fields = [
    ['actor_id', filters.actorId],
    ['outcome', filters.outcome],
    ['token_id', filters.tokenId],
    ['action', filters.action],
    ['resource_type', filters.resourceType],
    ['resource_id', filters.resourceId],
    ['path', filters.path],
    ['error_code', filters.errorCode],
    ['operation_id', filters.operationId],
    ['via', filters.via],
    ['since', filters.since],
    ['until', filters.until],
  ] as const
  for (const [key, value] of fields) if (value) params.set(key, value)
  if (filters.attention) params.set('attention', 'true')
  return params
}

export const publishedEvidenceItemSchema = contract.publishedEvidenceItemSchema
export type PublishedEvidenceItem = z.infer<typeof publishedEvidenceItemSchema>

export const appManifestReferenceSchema = contract.appManifestReferenceSchema
export type AppManifestReference = z.infer<typeof appManifestReferenceSchema>

export const publicationSchema = contract.publicationSchema.extend({
  evidence: z.array(publishedEvidenceItemSchema).default([]),
  app_manifest: appManifestReferenceSchema.nullable().default(null),
})
export type Publication = z.infer<typeof publicationSchema>

export const documentAssetSchema = contract.documentAssetSchema
export type DocumentAsset = z.infer<typeof documentAssetSchema>

export const SUPPORTED_IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

export type SearchSort = z.infer<typeof contract.searchFiltersSchema>['sort']

/** Filters the server applies to a workspace search; also the shape a saved view stores. */
export type SearchFilters = {
  query: string
  sort: SearchSort
  tagId?: string
  contentType?: Document['content_type']
}

const searchFiltersSchema = contract.searchFiltersSchema.transform((filters): SearchFilters => ({
  query: filters.query,
  sort: filters.sort,
  tagId: filters.tag_id ?? undefined,
  contentType: filters.content_type ?? undefined,
}))

export const savedViewSchema = contract.savedViewSchema.extend({ filters: searchFiltersSchema })
export type SavedView = z.infer<typeof savedViewSchema>

export const htmlJavascriptSettingsSchema = contract.htmlJavascriptSettingsSchema
export type HtmlJavascriptSettings = z.infer<typeof htmlJavascriptSettingsSchema>

export const issuedPublicationSchema = contract.issuedPublicationSchema.required({ token: true }).extend({
  evidence: z.array(publishedEvidenceItemSchema).default([]),
  app_manifest: appManifestReferenceSchema.nullable().default(null),
})
export type IssuedPublication = z.infer<typeof issuedPublicationSchema>

export const trustedPreviewGrantSchema = contract.trustedPreviewGrantSchema
export type TrustedPreviewGrant = z.infer<typeof trustedPreviewGrantSchema>

export const publicationContentSchema = contract.publicationContentSchema
  .required({ interactive_preview: true })
  .extend({ evidence: z.array(publishedEvidenceItemSchema).default([]) })
export type PublicationContent = z.infer<typeof publicationContentSchema>

export const appInvocationInputSchema = z.record(
  z.string(),
  z.union([z.string(), z.number().finite(), z.boolean()]),
)
export type AppInvocationInput = z.infer<typeof appInvocationInputSchema>

export const appDecisionAnswerSchema = contract.appDecisionAnswerSchema.extend({
  probabilities: z.record(z.string(), z.number()).default({}),
})

export const appInvocationResponseSchema = contract.appInvocationResponseSchema.extend({
  answers: z.record(z.string(), appDecisionAnswerSchema),
})
export type AppInvocationResponse = z.infer<typeof appInvocationResponseSchema>

export const pdfRectSchema = contract.pdfRectSchema
export type PdfRect = z.infer<typeof pdfRectSchema>

export const pdfPageSchema = contract.pdfPageSchema

export const pdfSearchResultSchema = contract.pdfSearchResultSchema
export type PdfSearchResult = z.infer<typeof pdfSearchResultSchema>

export const annotationSchema = contract.annotationSchema.required({
  selected_text: true,
  note: true,
  geometry: true,
  tags: true,
})
export type Annotation = z.infer<typeof annotationSchema>

export const annotationEventSchema = contract.annotationEventSchema
export type AnnotationEvent = z.infer<typeof annotationEventSchema>

export const chatRuntimeConfigSchema = contract.chatRuntimeConfigSchema
export type ChatRuntimeConfig = z.infer<typeof chatRuntimeConfigSchema>

export const chatModelInfoSchema = contract.chatModelInfoSchema
export const chatModelSettingsSchema = contract.chatModelSettingsSchema
export type ChatModelInfo = z.infer<typeof chatModelInfoSchema>
export type ChatModelSettings = z.infer<typeof chatModelSettingsSchema>

export type ChatAgentSettings = z.infer<typeof contract.chatAgentSettingsSchema>
export type ChatAgentSettingsUpdate = z.input<typeof contract.updateChatAgentSettingsSchema>

export type ChatModelSelectionUpdate = Required<z.input<typeof contract.chatModelSelectionUpdateSchema>>

export const providerConnectionSchema = contract.providerConnectionSchema
export type ProviderConnection = z.infer<typeof providerConnectionSchema>
export type ProviderConnectionInput = Pick<
  ProviderConnection,
  'name' | 'protocol' | 'base_url' | 'credential_env' | 'enabled'
>

export const chatProposalCitationSchema = contract.chatProposalCitationSchema
export type ChatProposalCitation = z.infer<typeof chatProposalCitationSchema>

export const chatProposalSourceSchema = contract.chatProposalSourceSchema
export type ChatProposalSource = z.infer<typeof chatProposalSourceSchema>

export const chatProposalSchema = contract.chatProposalSchema.required({ evidence: true }).extend({
  citations: z.array(chatProposalCitationSchema).default([]),
  sources_retrieved: z.array(chatProposalSourceSchema).default([]),
})
export type ChatProposal = z.infer<typeof chatProposalSchema>

export const chatTurnContextSchema = contract.chatTurnContextSchema

export const jsonScalarSchema = z.union([z.string(), z.number(), z.boolean(), z.null()])
export type JsonScalar = z.infer<typeof jsonScalarSchema>
export type JsonPayload = JsonScalar | JsonPayload[] | { [key: string]: JsonPayload }

const jsonRecordSchema = z.record(z.string(), z.json())

export const chatEffectSchema = contract.chatEffectSchema.extend({
  preview: jsonRecordSchema,
  result: jsonRecordSchema.nullable(),
  failure: jsonRecordSchema.nullable(),
})
export type ChatEffect = z.infer<typeof chatEffectSchema>

export const chatEffectsAcknowledgementResultSchema = contract.chatEffectsAcknowledgementResultSchema.extend({
  effects: z.array(chatEffectSchema),
})
export type ChatEffectsAcknowledgementResult = z.infer<typeof chatEffectsAcknowledgementResultSchema>

const chatEffectDecisionResultSchema = contract.chatEffectDecisionResultSchema.extend({
  effect: chatEffectSchema,
  client_result: jsonRecordSchema,
})

export const chatEffectsSummarySchema = contract.chatEffectsSummarySchema
export type ChatEffectsSummary = z.infer<typeof chatEffectsSummarySchema>

export const projectRoleSchema = z.enum(['source', 'draft', 'note', 'output', 'decision'])
export type ProjectRole = z.infer<typeof projectRoleSchema>

export const projectDocumentItemSchema = contract.projectDocumentItemSchema
export type ProjectDocumentItem = z.infer<typeof projectDocumentItemSchema>

export const projectThreadItemSchema = contract.projectThreadItemSchema
export type ProjectThreadItem = z.infer<typeof projectThreadItemSchema>

export const projectAnnotationItemSchema = contract.projectAnnotationItemSchema
export type ProjectAnnotationItem = z.infer<typeof projectAnnotationItemSchema>

export const projectSummarySchema = contract.projectSummarySchema
export type ProjectSummary = z.infer<typeof projectSummarySchema>

export const projectDetailSchema = contract.projectDetailSchema.required({
  documents: true,
  threads: true,
  annotations: true,
})
export type ProjectDetail = z.infer<typeof projectDetailSchema>

export const assignmentSchema = contract.assignmentSchema
  .required({ artifact_ids: true, proposal_ids: true, error: true })
  .extend({
    produced_artifacts: z.array(z.string()).default([]),
    child_assignments: z.array(z.string()).default([]),
  })
export type Assignment = z.infer<typeof assignmentSchema>

export const projectBriefingSchema = contract.projectBriefingSchema.extend({
  changes: z.array(contract.briefingChangeSchema.required({ previous_revision_id: true, proposal_id: true })),
})

export const backupVerificationSchema = contract.backupVerificationSchema

const errorSchema = z.object({
  error: contract.errorBodySchema.extend({ details: z.record(z.string(), jsonScalarSchema) }),
})

/**
 * What a failed request means for the person who made it:
 * - `conflict`: the resource changed since it was read; reload before retrying.
 * - `denied`: the session or token lacks authority.
 * - `invalid`: the request cannot succeed as sent (bad input or missing resource).
 * - `server`: Sangam or a proxy in front of it failed; the same request may succeed later.
 * - `offline`: no response arrived at all.
 */
export type ApiErrorKind = 'conflict' | 'denied' | 'invalid' | 'server' | 'offline'

function errorKind(status: number): ApiErrorKind {
  if (status === 0) return 'offline'
  if (status === 409 || status === 412) return 'conflict'
  if (status === 401 || status === 403) return 'denied'
  if (status >= 500) return 'server'
  return 'invalid'
}

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details: Record<string, JsonScalar>
  readonly kind: ApiErrorKind

  constructor(status: number, code: string, message: string, details: Record<string, JsonScalar>) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
    this.kind = errorKind(status)
  }
}

/**
 * Explain a failed write in terms of what the person should do next.
 * `fallback` names what failed, for example "The tags could not be saved."
 */
export function writeFailureMessage(error: Error | null, fallback: string): string {
  if (!error) return fallback
  if (!(error instanceof ApiError)) return `${fallback} ${error.message}`
  if (error.kind === 'conflict')
    return `${fallback} It changed somewhere else; reload to see the latest version.`
  if (error.kind === 'offline') return `${fallback} Sangam could not be reached.`
  if (error.kind === 'denied' || error.kind === 'invalid') return `${fallback} ${error.message}`
  return fallback
}

async function readJson(response: Response): Promise<JsonPayload | undefined> {
  if (response.status === 204) return null
  const text = await response.text()
  if (!text) return null
  try {
    // SAFETY: JSON.parse returns a JSON value; callers validate its shape with Zod schemas.
    return JSON.parse(text) as JsonPayload
  } catch {
    return undefined
  }
}

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

async function request(path: string, init?: RequestInit): Promise<JsonPayload> {
  const headers = new Headers(init?.headers)
  if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  if (init?.method && init.method !== 'GET' && !headers.has('Idempotency-Key')) {
    headers.set('Idempotency-Key', crypto.randomUUID())
  }
  let response: Response
  try {
    response = await fetch(`/api/v1${path}`, { ...init, headers })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new ApiError(0, 'offline', 'Sangam could not be reached.', {})
  }
  const payload = await readJson(response)
  if (!response.ok) {
    const parsed = errorSchema.safeParse(payload)
    if (parsed.success) {
      throw new ApiError(
        response.status,
        parsed.data.error.code,
        parsed.data.error.message,
        parsed.data.error.details,
      )
    }
    throw new ApiError(response.status, 'request_failed', `Request failed (${response.status})`, {})
  }
  if (payload === undefined) {
    throw new ApiError(response.status, 'invalid_response', 'Sangam returned an unreadable response.', {})
  }
  return payload
}

export const DOCUMENT_PAGE_SIZE = 200
const PAGE_SIZE = DOCUMENT_PAGE_SIZE
const MAX_PAGES = 50
const MAX_DOCUMENT_PAGES = 500

export type DocumentPage = {
  items: DocumentSummary[]
  hasMore: boolean
}

export async function collectPages<T>(
  loadPage: (offset: number, limit: number) => Promise<T[]>,
  pageSize = PAGE_SIZE,
  maxPages = MAX_PAGES,
  maxItems?: number,
): Promise<T[]> {
  if (pageSize < 1 || maxPages < 1) throw new Error('Pagination bounds must be positive')
  if (maxItems !== undefined && maxItems < 1) throw new Error('Pagination item bounds must be positive')
  const items: T[] = []
  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const page = await loadPage(pageIndex * pageSize, pageSize)
    items.push(...page)
    if (maxItems !== undefined && items.length >= maxItems) return items.slice(0, maxItems)
    if (page.length < pageSize) return items
  }
  throw new Error(`Pagination exceeded the safety limit of ${maxPages * pageSize} items`)
}

export const api = {
  async listChatSkills(projectId?: string) {
    const params = new URLSearchParams()
    if (projectId) params.set('project_id', projectId)
    return z.array(skillSummarySchema).parse(await request(`/chat/skills?${params.toString()}`))
  },
  async getChatSkill(skillId: string) {
    return skillSummarySchema.parse(await request(`/chat/skills/${encodeURIComponent(skillId)}`))
  },
  async registerChatSkill(documentId: string, projectId?: string) {
    return skillSummarySchema.parse(
      await request('/chat/skills', {
        method: 'POST',
        body: JSON.stringify({ document_id: documentId, project_id: projectId || null }),
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      }),
    )
  },
  async unregisterChatSkill(skillId: string) {
    await request(`/chat/skills/${encodeURIComponent(skillId)}`, {
      method: 'DELETE',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
    })
  },
  async chatMemory(projectId?: string, offset = 0) {
    const params = new URLSearchParams({ offset: String(offset) })
    if (projectId) params.set('project_id', projectId)
    return chatMemoryPageSchema.parse(await request(`/chat/memory?${params}`))
  },
  async changeChatMemory(change: ChatMemoryChange) {
    return chatMemoryEntrySchema.parse(
      await request('/chat/memory', {
        method: 'PUT',
        body: JSON.stringify(change),
      }),
    )
  },
  async chatProfile(projectId?: string, threadId?: string) {
    const params = new URLSearchParams()
    if (projectId) params.set('project_id', projectId)
    if (threadId) params.set('thread_id', threadId)
    return chatProfileContextSchema.parse(await request(`/chat/profile?${params}`))
  },
  async chatTask(threadId: string) {
    return taskStateSchema.parse(await request(`/chat/threads/${encodeURIComponent(threadId)}/task`))
  },
  async correctChatTask(body: z.infer<typeof taskCorrectionSchema>) {
    return taskStateSchema.parse(
      await request(`/chat/threads/${encodeURIComponent(body.thread_id)}/task`, {
        method: 'PUT',
        body: JSON.stringify(body),
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      }),
    )
  },
  async readChatHistory(threadId: string, itemId: string, offset = 0) {
    return historyPageSchema.parse(
      await request(
        `/chat/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(itemId)}?offset=${offset}`,
      ),
    )
  },
  async saveChatProfile(entry: ChatProfileEntry, content: string) {
    return chatProfileEntrySchema.parse(
      await request('/chat/profile', {
        method: 'PUT',
        body: JSON.stringify({ project_id: entry.project_id, expected_version: entry.version, content }),
      }),
    )
  },
  async listAssignments(projectId: string) {
    return z.array(assignmentSchema).parse(await request(`/projects/${projectId}/assignments`))
  },
  async listDocumentAssignments(documentId: string) {
    return z.array(assignmentSchema).parse(await request(`/documents/${documentId}/assignments`))
  },
  async getAssignment(id: string) {
    return assignmentSchema.parse(await request(`/assignments/${id}`))
  },
  async proposalAssignments(id: string) {
    return z.array(assignmentSchema).parse(await request(`/chat/proposals/${id}/refresh`))
  },
  async createAssignment(
    projectId: string,
    input: {
      instructions: string
      document_ids: string[]
      max_steps: number
      max_seconds: number
      resume_after_restart: boolean
    },
    key: string,
  ) {
    return assignmentSchema.parse(
      await request(`/projects/${projectId}/assignments`, {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body: JSON.stringify(input),
      }),
    )
  },
  async createDocumentAssignment(
    documentId: string,
    input: {
      instructions: string
      document_ids: string[]
      max_steps: number
      max_seconds: number
      resume_after_restart: boolean
    },
    key: string,
  ) {
    return assignmentSchema.parse(
      await request(`/documents/${documentId}/assignments`, {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body: JSON.stringify(input),
      }),
    )
  },
  async controlAssignment(
    id: string,
    action: 'steer' | 'pause' | 'resume' | 'stop',
    content: string,
    key: string,
  ) {
    return assignmentSchema.parse(
      await request(`/assignments/${id}/control`, {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body: JSON.stringify({ action, content }),
      }),
    )
  },
  async refreshProposal(id: string, feedback: string, reviewedContent: string, key: string) {
    return assignmentSchema.parse(
      await request(`/chat/proposals/${id}/refresh`, {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body: JSON.stringify({ feedback, reviewed_content: reviewedContent }),
      }),
    )
  },
  async projectBriefing(projectId: string) {
    return projectBriefingSchema.parse(await request(`/projects/${projectId}/briefing`))
  },
  async recordProjectVisit(projectId: string, key: string) {
    return projectBriefingSchema.parse(
      await request(`/projects/${projectId}/visits`, { method: 'POST', headers: { 'Idempotency-Key': key } }),
    )
  },
  async chatConfig(): Promise<ChatRuntimeConfig> {
    return chatRuntimeConfigSchema.parse(await request('/chat/config'))
  },
  async chatModels(): Promise<ChatModelSettings> {
    return chatModelSettingsSchema.parse(await request('/chat/models'))
  },
  async updateChatModels(selection: ChatModelSelectionUpdate): Promise<ChatModelSettings> {
    return chatModelSettingsSchema.parse(
      await request('/chat/models', {
        method: 'PUT',
        body: JSON.stringify(selection),
      }),
    )
  },
  async chatAgentSettings(): Promise<ChatAgentSettings> {
    return contract.chatAgentSettingsSchema.parse(await request('/chat/agent-settings'))
  },
  async updateChatAgentSettings(change: ChatAgentSettingsUpdate): Promise<ChatAgentSettings> {
    return contract.chatAgentSettingsSchema.parse(
      await request('/chat/agent-settings', { method: 'PUT', body: JSON.stringify(change) }),
    )
  },
  async refreshChatModels(): Promise<ChatModelSettings> {
    return chatModelSettingsSchema.parse(await request('/chat/models/refresh', { method: 'POST' }))
  },
  async chatConnections(): Promise<ProviderConnection[]> {
    return z.array(providerConnectionSchema).parse(await request('/chat/connections'))
  },
  async createChatConnection(
    input: ProviderConnectionInput & { connection_id: string },
  ): Promise<ProviderConnection> {
    return providerConnectionSchema.parse(
      await request('/chat/connections', { method: 'POST', body: JSON.stringify(input) }),
    )
  },
  async updateChatConnection(
    connection: ProviderConnection,
    input: ProviderConnectionInput,
  ): Promise<ProviderConnection> {
    return providerConnectionSchema.parse(
      await request(`/chat/connections/${connection.connection_id}`, {
        method: 'PUT',
        body: JSON.stringify({ ...input, expected_version: connection.version }),
      }),
    )
  },
  async testChatConnection(connectionId: string): Promise<{ message: string; discovered_models: number }> {
    return contract.providerConnectionTestSchema.parse(
      await request(`/chat/connections/${connectionId}/test`, { method: 'POST' }),
    )
  },
  async refreshConnectionModels(connectionId: string): Promise<ChatModelSettings> {
    return chatModelSettingsSchema.parse(
      await request(`/chat/connections/${connectionId}/models/refresh`, { method: 'POST' }),
    )
  },
  /** Lists only proposals that still need a decision: pending or stale. */
  async listOpenChatProposals(documentId?: string, threadId?: string): Promise<ChatProposal[]> {
    const params = new URLSearchParams([
      ['status', 'pending'],
      ['status', 'stale'],
    ])
    if (documentId) params.set('document_id', documentId)
    if (threadId) params.set('thread_id', threadId)
    return z.array(chatProposalSchema).parse(await request(`/chat/proposals?${params.toString()}`))
  },
  async applyChatProposal(proposal: ChatProposal, content?: string): Promise<ChatProposal> {
    return chatProposalSchema.parse(
      await request(`/chat/proposals/${proposal.proposal_id}/apply`, {
        method: 'POST',
        headers: { 'Idempotency-Key': `chat-proposal:${proposal.proposal_id}` },
        body: JSON.stringify({
          expected_revision_id: proposal.expected_revision_id,
          content: content !== undefined ? content : null,
        }),
      }),
    )
  },
  async dismissChatProposal(proposalId: string, reason?: string): Promise<ChatProposal> {
    const trimmed = reason?.trim()
    return chatProposalSchema.parse(
      await request(`/chat/proposals/${proposalId}/dismiss`, {
        method: 'POST',
        body: JSON.stringify({ reason: trimmed ? trimmed.slice(0, 500) : null }),
      }),
    )
  },
  async createChatTurnContext(input: {
    entry_point: 'workspace' | 'document'
    document_id: string | null
    revision_id: string | null
    pdf_page_number?: number | null
    annotation_id?: string | null
    selected_text: string
    project_id?: string | null
    instructions_override?: string
    timezone?: string
  }): Promise<z.infer<typeof chatTurnContextSchema>> {
    return chatTurnContextSchema.parse(
      await request('/chat/contexts', { method: 'POST', body: JSON.stringify(input) }),
    )
  },
  async getChatEffect(effectId: string): Promise<ChatEffect> {
    return chatEffectSchema.parse(await request(`/chat/effects/${effectId}`))
  },
  async listChatEffects(
    threadId?: string,
    statuses: ChatEffect['status'][] = [],
    options?: {
      view?: 'attention' | 'history'
      limit?: number
      cursor?: string
    },
  ): Promise<ChatEffect[]> {
    const params = new URLSearchParams()
    if (threadId) params.set('thread_id', threadId)
    statuses.forEach((status) => params.append('status', status))
    if (options?.view) params.set('view', options.view)
    if (options?.limit !== undefined) params.set('limit', String(options.limit))
    if (options?.cursor) params.set('cursor', options.cursor)
    return z.array(chatEffectSchema).parse(await request(`/chat/effects?${params.toString()}`))
  },
  async getChatEffectsSummary(threadId: string): Promise<ChatEffectsSummary> {
    const params = new URLSearchParams({ thread_id: threadId })
    return chatEffectsSummarySchema.parse(await request(`/chat/effects/summary?${params.toString()}`))
  },
  async acknowledgeChatEffects(effectIds: string[]): Promise<ChatEffectsAcknowledgementResult> {
    return chatEffectsAcknowledgementResultSchema.parse(
      await request('/chat/effects/acknowledge', {
        method: 'POST',
        body: JSON.stringify({ effect_ids: effectIds }),
      }),
    )
  },
  async cancelChatRun(threadId: string): Promise<{ cancelled: boolean; run_id: string | null }> {
    return z
      .object({ cancelled: z.boolean(), run_id: z.string().nullable() })
      .parse(await request(`/chat/threads/${threadId}/cancel`, { method: 'POST' }))
  },
  async decideChatEffect(
    effect: ChatEffect,
    verdict: 'approve' | 'deny',
    reason?: string,
  ): Promise<{ effect: ChatEffect; client_result: Record<string, JsonPayload> }> {
    return chatEffectDecisionResultSchema.parse(
      await request(`/chat/effects/${effect.effect_id}/decision`, {
        method: 'POST',
        headers: { 'Idempotency-Key': `chat-effect:${effect.effect_id}:${verdict}` },
        body: JSON.stringify({
          verdict,
          argument_digest: effect.argument_digest,
          reason: reason?.trim() || null,
        }),
      }),
    )
  },
  async karakeepHealth(): Promise<z.infer<typeof karakeepConnectionSchema>> {
    return karakeepConnectionSchema.parse(await request('/karakeep/health'))
  },
  async searchKarakeep(query: string, cursor?: string): Promise<z.infer<typeof karakeepBookmarkPageSchema>> {
    const params = new URLSearchParams({ q: query, limit: '30' })
    if (cursor) params.set('cursor', cursor)
    return karakeepBookmarkPageSchema.parse(await request(`/karakeep/bookmarks?${params.toString()}`))
  },
  async listKarakeepImports(): Promise<KarakeepImport[]> {
    return z.array(karakeepImportSchema).parse(await request('/karakeep/imports'))
  },
  async getKarakeepImport(importId: string): Promise<KarakeepImportDetail> {
    return karakeepImportDetailSchema.parse(await request(`/karakeep/imports/${importId}`))
  },
  async importKarakeepBookmark(bookmarkId: string): Promise<KarakeepImportDetail> {
    return karakeepImportDetailSchema.parse(
      await request('/karakeep/imports', {
        method: 'POST',
        body: JSON.stringify({ bookmark_id: bookmarkId }),
      }),
    )
  },
  async refreshKarakeepImport(importId: string): Promise<KarakeepImportDetail> {
    return karakeepImportDetailSchema.parse(
      await request(`/karakeep/imports/${importId}/refresh`, { method: 'POST' }),
    )
  },
  async applyKarakeepRefresh(detail: KarakeepImportDetail, content: string): Promise<KarakeepImportDetail> {
    if (!detail.current_revision_id) throw new Error('The imported document has no current revision')
    return karakeepImportDetailSchema.parse(
      await request(`/karakeep/imports/${detail.import_id}/apply`, {
        method: 'POST',
        body: JSON.stringify({ expected_revision_id: detail.current_revision_id, content }),
      }),
    )
  },
  async listAgentTokens(): Promise<AgentToken[]> {
    return z.array(agentTokenSchema).parse(await request('/agent-tokens'))
  },
  async issueAgentToken(input: {
    actor_id: string
    display_name: string
    label: string
    scopes: TokenScope[]
    expires_at?: string | null
  }): Promise<IssuedAgentToken> {
    return issuedAgentTokenSchema.parse(
      await request('/agent-tokens', { method: 'POST', body: JSON.stringify(input) }),
    )
  },
  async updateAgentToken(
    tokenId: string,
    input: { expected_version: number; label: string; scopes: TokenScope[]; expires_at: string | null },
  ): Promise<AgentToken> {
    return agentTokenSchema.parse(
      await request(`/agent-tokens/${tokenId}`, { method: 'PATCH', body: JSON.stringify(input) }),
    )
  },
  async rotateAgentToken(tokenId: string): Promise<IssuedAgentToken> {
    return issuedAgentTokenSchema.parse(await request(`/agent-tokens/${tokenId}/rotate`, { method: 'POST' }))
  },
  async revokeAgentToken(tokenId: string): Promise<AgentToken> {
    return agentTokenSchema.parse(await request(`/agent-tokens/${tokenId}`, { method: 'DELETE' }))
  },
  async listActivity(filters: ActivityFilters = {}, limit = 100, offset = 0): Promise<OperationEvent[]> {
    const params = activityParams(filters)
    params.set('limit', String(limit))
    params.set('offset', String(offset))
    return z.array(operationEventSchema).parse(await request(`/activity?${params.toString()}`))
  },
  async activitySummary(filters: ActivityFilters = {}): Promise<ActivitySummary> {
    const params = activityParams(filters)
    return activitySummarySchema.parse(await request(`/activity/summary?${params.toString()}`))
  },
  async acknowledgeActivityProblem(eventId: string) {
    return activityProblemAcknowledgementSchema.parse(
      await request(`/activity/problems/${encodeURIComponent(eventId)}/acknowledgement`, {
        method: 'POST',
      }),
    )
  },
  async restoreActivityProblem(eventId: string): Promise<void> {
    await request(`/activity/problems/${encodeURIComponent(eventId)}/acknowledgement`, {
      method: 'DELETE',
    })
  },
  async listDocuments(): Promise<DocumentSummary[]> {
    return collectPages(
      async (offset, limit) =>
        z.array(documentSummarySchema).parse(await request(`/documents?limit=${limit}&offset=${offset}`)),
      PAGE_SIZE,
      MAX_DOCUMENT_PAGES,
    )
  },
  async listDocumentsPage(offset = 0, limit = PAGE_SIZE): Promise<DocumentPage> {
    const page = z
      .array(documentSummarySchema)
      .parse(await request(`/documents?limit=${limit}&offset=${offset}`))
    return { items: page, hasMore: page.length === limit }
  },
  async findDocumentsByName(name: string, limit: number, signal?: AbortSignal): Promise<DocumentSummary[]> {
    const params = new URLSearchParams({ limit: String(limit) })
    if (name) params.set('name', name)
    return z.array(documentSummarySchema).parse(await request(`/documents?${params}`, { signal }))
  },
  async listDeletedDocuments(): Promise<DocumentSummary[]> {
    return collectPages(async (offset, limit) =>
      z
        .array(documentSummarySchema)
        .parse(await request(`/documents?deleted_only=true&limit=${limit}&offset=${offset}`)),
    )
  },
  async searchDocuments(
    query = '',
    tagId?: string,
    sort: SearchSort = 'relevance',
  ): Promise<DocumentSummary[]> {
    return collectPages(async (offset, limit) => {
      return (await this.searchDocumentsPage({ query, tagId, sort }, offset, limit)).items
    })
  },
  async searchDocumentsPage(
    filters: SearchFilters,
    offset = 0,
    limit = PAGE_SIZE,
    signal?: AbortSignal,
  ): Promise<DocumentPage> {
    const params = new URLSearchParams()
    if (filters.query.trim()) params.set('q', filters.query.trim())
    if (filters.tagId) params.set('tag_id', filters.tagId)
    if (filters.contentType) params.set('content_type', filters.contentType)
    params.set('sort', filters.sort)
    params.set('limit', String(limit))
    params.set('offset', String(offset))
    const page = z
      .array(documentSummarySchema)
      .parse(await request(`/search?${params.toString()}`, { signal }))
    return { items: page, hasMore: page.length === limit }
  },
  async listSavedViews(): Promise<SavedView[]> {
    return z.array(savedViewSchema).parse(await request('/saved-views'))
  },
  /** Saving an existing name replaces that view's filters. */
  async saveView(name: string, filters: SearchFilters): Promise<SavedView> {
    return savedViewSchema.parse(
      await request('/saved-views', {
        method: 'POST',
        body: JSON.stringify({
          name,
          filters: {
            query: filters.query,
            sort: filters.sort,
            tag_id: filters.tagId ?? null,
            content_type: filters.contentType ?? null,
          },
        }),
      }),
    )
  },
  async deleteSavedView(viewId: string): Promise<void> {
    await request(`/saved-views/${encodeURIComponent(viewId)}`, { method: 'DELETE' })
  },
  async listTags(): Promise<Tag[]> {
    return z.array(tagSchema).parse(await request('/tags'))
  },
  async createTag(name: string, color: string): Promise<Tag> {
    return tagSchema.parse(await request('/tags', { method: 'POST', body: JSON.stringify({ name, color }) }))
  },
  async listFolders(): Promise<Folder[]> {
    return z.array(folderSchema).parse(await request('/folders'))
  },
  async createFolder(path: string): Promise<Folder> {
    return folderSchema.parse(await request('/folders', { method: 'POST', body: JSON.stringify({ path }) }))
  },
  async updateFolderMetadata(folder: Folder, category: string | null, tagIds: string[]): Promise<Folder> {
    return folderSchema.parse(
      await request(`/folders/${folder.folder_id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          expected_metadata_version: folder.metadata_version,
          category,
          tag_ids: tagIds,
        }),
      }),
    )
  },
  async renameFolder(folder: Folder, path: string): Promise<Folder> {
    return folderSchema.parse(
      await request(`/folders/${folder.folder_id}/move`, {
        method: 'POST',
        body: JSON.stringify({ path }),
      }),
    )
  },
  async applyOrganizationPlan(operations: OrganizationOperation[]): Promise<OrganizationPlanResult> {
    return organizationPlanResultSchema.parse(
      await request('/organization/plans', {
        method: 'POST',
        body: JSON.stringify({ operations }),
      }),
    )
  },
  async getDocument(documentId: string): Promise<Document> {
    return documentSchema.parse(await request(`/documents/${documentId}`))
  },
  async getBacklinks(documentId: string): Promise<DocumentSummary[]> {
    return z.array(documentSummarySchema).parse(await request(`/documents/${documentId}/backlinks`))
  },

  async createDocument(
    title: string,
    path?: string,
    contentType: Document['content_type'] = 'text/markdown',
    initialContent?: string,
    idempotencyKey?: string,
  ): Promise<Document> {
    const content =
      initialContent ??
      (contentType === 'text/html'
        ? `<!doctype html>\n<html>\n  <head><title>${title}</title></head>\n  <body>\n    <h1>${title}</h1>\n  </body>\n</html>\n`
        : contentType === 'text/csv'
          ? 'Column 1,Column 2\n'
          : `# ${title}\n\n`)
    return documentSchema.parse(
      await request('/documents', {
        method: 'POST',
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
        body: JSON.stringify({ title, content, path, content_type: contentType }),
      }),
    )
  },
  async captureUrl(
    url: string,
    options?: { title?: string; path?: string; projectId?: string; idempotencyKey?: string },
  ): Promise<Document> {
    return documentSchema.parse(
      await request('/captures/url', {
        method: 'POST',
        headers: options?.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : undefined,
        body: JSON.stringify({
          url,
          title: options?.title,
          path: options?.path,
          project_id: options?.projectId,
        }),
      }),
    )
  },
  /** Each sheet with values becomes one table document. */
  async importWorkbook(file: File, path: string): Promise<Document[]> {
    const params = new URLSearchParams({ path })
    return z.array(documentSchema).parse(
      await request(`/spreadsheets?${params.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': XLSX_TYPE },
        body: file,
      }),
    )
  },
  workbookUrl(documentIds: string[]): string {
    const params = new URLSearchParams(documentIds.map((id) => ['document_id', id]))
    return `/api/v1/spreadsheets?${params.toString()}`
  },
  async importPdf(file: File, title: string, path: string, supersedesDocumentId?: string): Promise<Document> {
    const params = new URLSearchParams({ title, path })
    if (supersedesDocumentId) params.set('supersedes_document_id', supersedesDocumentId)
    return documentSchema.parse(
      await request(`/pdfs?${params.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/pdf' },
        body: file,
      }),
    )
  },
  async attachDocumentAsset(documentId: string, file: Blob, filename: string): Promise<DocumentAsset> {
    const params = new URLSearchParams({ filename })
    return documentAssetSchema.parse(
      await request(`/documents/${encodeURIComponent(documentId)}/assets?${params.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': file.type },
        body: file,
      }),
    )
  },
  documentAssetUrl(documentId: string, reference: string): string {
    const params = new URLSearchParams({ path: reference })
    return `/api/v1/documents/${encodeURIComponent(documentId)}/assets?${params.toString()}`
  },
  pdfContentUrl(documentId: string): string {
    return `/api/v1/pdfs/${encodeURIComponent(documentId)}/content`
  },
  async pdfPages(documentId: string): Promise<z.infer<typeof pdfPageSchema>[]> {
    return z.array(pdfPageSchema).parse(await request(`/pdfs/${documentId}/pages`))
  },
  async searchPdf(documentId: string, query: string): Promise<PdfSearchResult[]> {
    return z
      .array(pdfSearchResultSchema)
      .parse(await request(`/pdfs/${documentId}/search?${new URLSearchParams({ q: query })}`))
  },
  async retryPdfExtraction(documentId: string): Promise<Document> {
    return documentSchema.parse(await request(`/pdfs/${documentId}/extract`, { method: 'POST' }))
  },
  async listAnnotations(documentId: string, query = '', includeDeleted = false): Promise<Annotation[]> {
    const params = new URLSearchParams()
    if (query) params.set('q', query)
    if (includeDeleted) params.set('include_deleted', 'true')
    const suffix = params.size ? `?${params.toString()}` : ''
    return z.array(annotationSchema).parse(await request(`/pdfs/${documentId}/annotations${suffix}`))
  },
  async createAnnotation(
    documentId: string,
    input: {
      page_number: number
      annotation_type: Annotation['annotation_type']
      selected_text?: string | null
      note?: string | null
      geometry?: PdfRect[]
      tags?: string[]
      color?: string
    },
  ): Promise<Annotation> {
    return annotationSchema.parse(
      await request(`/pdfs/${documentId}/annotations`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    )
  },
  async updateAnnotation(
    annotation: Annotation,
    input: Pick<Annotation, 'selected_text' | 'note' | 'geometry' | 'tags' | 'color'>,
  ): Promise<Annotation> {
    return annotationSchema.parse(
      await request(`/annotations/${annotation.annotation_id}`, {
        method: 'PATCH',
        body: JSON.stringify({ expected_version: annotation.version, ...input }),
      }),
    )
  },
  async deleteAnnotation(annotation: Annotation): Promise<Annotation> {
    return annotationSchema.parse(
      await request(`/annotations/${annotation.annotation_id}?expected_version=${annotation.version}`, {
        method: 'DELETE',
      }),
    )
  },
  async annotationHistory(annotationId: string): Promise<AnnotationEvent[]> {
    return z.array(annotationEventSchema).parse(await request(`/annotations/${annotationId}/history`))
  },
  async getMcpSettings() {
    return contract.mcpSettingsSchema.parse(await request('/settings/mcp'))
  },
  async getHtmlJavascriptSettings(): Promise<HtmlJavascriptSettings> {
    return htmlJavascriptSettingsSchema.parse(await request('/settings/html-javascript'))
  },
  async updateHtmlJavascriptSettings(
    settings: HtmlJavascriptSettings,
    enabled: boolean,
  ): Promise<HtmlJavascriptSettings> {
    return htmlJavascriptSettingsSchema.parse(
      await request('/settings/html-javascript', {
        method: 'PUT',
        body: JSON.stringify({ expected_version: settings.version, enabled }),
      }),
    )
  },
  async updateDocumentTrust(document: Document, trustLevel: Document['trust_level']): Promise<Document> {
    return documentSchema.parse(
      await request(`/documents/${document.document_id}/trust`, {
        method: 'PATCH',
        body: JSON.stringify({
          expected_trust_version: document.trust_version,
          trust_level: trustLevel,
        }),
      }),
    )
  },
  async issueTrustedPreview(document: Document, revisionId: string): Promise<TrustedPreviewGrant> {
    const params = new URLSearchParams({ revision_id: revisionId })
    return trustedPreviewGrantSchema.parse(
      await request(`/documents/${document.document_id}/trusted-preview?${params.toString()}`, {
        method: 'POST',
      }),
    )
  },
  async listPublications(): Promise<Publication[]> {
    return z.array(publicationSchema).parse(await request('/publications'))
  },
  async getDocumentPublication(documentId: string): Promise<Publication | null> {
    return publicationSchema.nullable().parse(await request(`/publications/by-document/${documentId}`))
  },
  async createPublication(
    documentId: string,
    slug: string,
    accessPolicy: Publication['access_policy'],
    revisionId?: string,
    evidence?: PublishedEvidenceItem[],
  ): Promise<IssuedPublication> {
    return issuedPublicationSchema.parse(
      await request('/publications', {
        method: 'POST',
        body: JSON.stringify({
          document_id: documentId,
          slug,
          access_policy: accessPolicy,
          revision_id: revisionId ?? null,
          evidence: evidence ?? null,
        }),
      }),
    )
  },
  /** Omit `revisionId` to keep the published revision; pass one to publish it. */
  async updatePublication(
    publication: Publication,
    slug: string,
    accessPolicy: Publication['access_policy'],
    revisionId?: string,
    evidence?: PublishedEvidenceItem[],
  ): Promise<IssuedPublication> {
    return issuedPublicationSchema.parse(
      await request(`/publications/${publication.publication_id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          expected_version: publication.version,
          slug,
          access_policy: accessPolicy,
          revision_id: revisionId ?? null,
          evidence: evidence ?? null,
        }),
      }),
    )
  },
  async unpublish(publication: Publication): Promise<Publication> {
    return publicationSchema.parse(
      await request(`/publications/${publication.publication_id}?expected_version=${publication.version}`, {
        method: 'DELETE',
      }),
    )
  },
  async exposePublicationRevision(publicationId: string, revisionId: string): Promise<void> {
    await request(`/publications/${publicationId}/revisions`, {
      method: 'POST',
      body: JSON.stringify({ revision_id: revisionId }),
    })
  },
  async rotatePublicationToken(publicationId: string): Promise<IssuedPublication> {
    return issuedPublicationSchema.parse(
      await request(`/publications/${publicationId}/rotate-token`, { method: 'POST' }),
    )
  },
  async invokeApp(
    slug: string,
    input: AppInvocationInput,
    token?: string,
    signal?: AbortSignal,
  ): Promise<AppInvocationResponse> {
    const headers = new Headers({ 'X-Sangam-App-Invoke': '1' })
    if (token) headers.set('Authorization', `Sangam-Publication ${token}`)
    return appInvocationResponseSchema.parse(
      await request(`/apps/${encodeURIComponent(slug)}/invoke`, {
        method: 'POST',
        body: JSON.stringify({ input }),
        headers,
        signal,
      }),
    )
  },
  async getPublicationContent(slug: string, revision?: string, token?: string): Promise<PublicationContent> {
    const params = new URLSearchParams()
    if (revision) params.set('revision', revision)
    const query = params.size ? `?${params.toString()}` : ''
    return publicationContentSchema.parse(
      await request(`/publications/${encodeURIComponent(slug)}/content${query}`, {
        headers: token ? { Authorization: `Sangam-Publication ${token}` } : undefined,
      }),
    )
  },
  async publicationAsset(url: string, reference: string, token?: string): Promise<string> {
    const response = await fetch(`${url}${encodeURIComponent(reference)}`, {
      headers: token ? { Authorization: `Sangam-Publication ${token}` } : undefined,
    })
    if (!response.ok) throw new Error('Publication asset could not be loaded')
    return URL.createObjectURL(await response.blob())
  },
  async updateDocument(document: Document, content: string, title?: string): Promise<Document> {
    return documentSchema.parse(
      await request(`/documents/${document.document_id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          expected_revision_id: document.current_revision_id,
          content,
          title,
          summary: 'Browser autosave',
        }),
      }),
    )
  },
  async updateDocumentMetadata(
    document: DocumentSummary,
    category: string | null,
    tagIds: string[],
  ): Promise<Document> {
    return documentSchema.parse(
      await request(`/documents/${document.document_id}/metadata`, {
        method: 'PATCH',
        body: JSON.stringify({
          expected_metadata_version: document.metadata_version,
          category,
          tag_ids: tagIds,
        }),
      }),
    )
  },
  async materializeDocument(document: DocumentSummary, path: string): Promise<Document> {
    return documentSchema.parse(
      await request(`/documents/${document.document_id}/materialize`, {
        method: 'POST',
        body: JSON.stringify({
          expected_revision_id: document.current_revision_id,
          path,
          summary: 'Saved to workspace',
        }),
      }),
    )
  },
  async moveDocument(document: DocumentSummary, path: string): Promise<Document> {
    return documentSchema.parse(
      await request(`/documents/${document.document_id}/move`, {
        method: 'POST',
        body: JSON.stringify({
          expected_revision_id: document.current_revision_id,
          path,
          summary: `Moved to ${path}`,
        }),
      }),
    )
  },
  async duplicateDocument(document: DocumentSummary, title?: string, path?: string): Promise<Document> {
    return documentSchema.parse(
      await request(`/documents/${document.document_id}/duplicate`, {
        method: 'POST',
        body: JSON.stringify({
          expected_revision_id: document.current_revision_id,
          title,
          path,
        }),
      }),
    )
  },
  async deleteDocument(document: DocumentSummary): Promise<Document> {
    return documentSchema.parse(
      await request(`/documents/${document.document_id}`, {
        method: 'DELETE',
        body: JSON.stringify({
          expected_revision_id: document.current_revision_id,
          summary: 'Moved to trash from browser',
        }),
      }),
    )
  },
  async history(documentId: string): Promise<Revision[]> {
    return z.array(revisionSchema).parse(await request(`/documents/${documentId}/history`))
  },
  async revisions(documentId: string, cursor?: string): Promise<RevisionPage> {
    const parameters = new URLSearchParams({ limit: '20' })
    if (cursor) parameters.set('cursor', cursor)
    return revisionPageSchema.parse(
      await request(`/documents/${documentId}/revisions?${parameters.toString()}`),
    )
  },
  async revision(documentId: string, revisionId: string): Promise<Revision> {
    return revisionSchema.parse(
      await request(`/documents/${documentId}/revisions/${encodeURIComponent(revisionId)}`),
    )
  },
  async revisionDiff(
    documentId: string,
    fromRevisionId: string,
    toRevisionId?: string,
  ): Promise<RevisionDiff> {
    const params = new URLSearchParams({ from_revision_id: fromRevisionId })
    if (toRevisionId) params.set('to_revision_id', toRevisionId)
    return revisionDiffSchema.parse(await request(`/documents/${documentId}/diff?${params.toString()}`))
  },
  async listComments(documentId: string, includeResolved = true): Promise<DocumentComment[]> {
    const params = new URLSearchParams()
    if (includeResolved) params.set('include_resolved', 'true')
    const query = params.size ? `?${params.toString()}` : ''
    return z.array(documentCommentSchema).parse(await request(`/documents/${documentId}/comments${query}`))
  },
  async createComment(
    documentId: string,
    input: CreateDocumentCommentRequest,
    idempotencyKey?: string,
  ): Promise<DocumentComment> {
    return documentCommentSchema.parse(
      await request(`/documents/${documentId}/comments`, {
        method: 'POST',
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
        body: JSON.stringify(input),
      }),
    )
  },
  async resolveComment(
    documentId: string,
    commentId: string,
    resolved = true,
    expectedVersion = 1,
  ): Promise<DocumentComment> {
    return documentCommentSchema.parse(
      await request(`/documents/${documentId}/comments/${commentId}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ resolved, expected_version: expectedVersion }),
      }),
    )
  },
  async restore(document: DocumentSummary, revisionId: string): Promise<Document> {
    return documentSchema.parse(
      await request(`/documents/${document.document_id}/restore`, {
        method: 'POST',
        body: JSON.stringify({
          expected_revision_id: document.current_revision_id,
          revision_id: revisionId,
        }),
      }),
    )
  },
  async reconciliation(): Promise<z.infer<typeof reconciliationReportSchema>> {
    return reconciliationReportSchema.parse(await request('/reconciliation'))
  },
  async scanWorkspace(): Promise<z.infer<typeof reconciliationReportSchema>> {
    return reconciliationReportSchema.parse(await request('/reconciliation/scan', { method: 'POST' }))
  },
  async importUnknown(path: string): Promise<Document> {
    return documentSchema.parse(
      await request('/reconciliation/reindex', {
        method: 'POST',
        body: JSON.stringify({ path }),
      }),
    )
  },
  async acceptDisk(conflictId: string): Promise<Document> {
    return documentSchema.parse(
      await request(`/reconciliation/${conflictId}/accept-disk`, { method: 'POST' }),
    )
  },
  async restoreDatabase(conflictId: string): Promise<Document> {
    return documentSchema.parse(
      await request(`/reconciliation/${conflictId}/restore-database`, { method: 'POST' }),
    )
  },
  async recognizeMove(conflictId: string): Promise<Document> {
    return documentSchema.parse(
      await request(`/reconciliation/${conflictId}/recognize-move`, { method: 'POST' }),
    )
  },
  async ignoreUnknown(conflictId: string): Promise<z.infer<typeof reconciliationReportSchema>> {
    return reconciliationReportSchema.parse(
      await request(`/reconciliation/${conflictId}/ignore`, { method: 'POST' }),
    )
  },
  async rebuildSearch(): Promise<number> {
    const result = z
      .object({ indexed_documents: z.number() })
      .parse(await request('/search/reindex', { method: 'POST' }))
    return result.indexed_documents
  },
  async listBackups(): Promise<BackupSet[]> {
    return z.array(backupSetSchema).parse(await request('/backups'))
  },
  async createBackup(): Promise<BackupSet> {
    return backupSetSchema.parse(await request('/backups', { method: 'POST' }))
  },
  async verifyBackup(backupId: string): Promise<z.infer<typeof backupVerificationSchema>> {
    return backupVerificationSchema.parse(await request(`/backups/${backupId}/verify`, { method: 'POST' }))
  },
  async deleteBackup(backupId: string): Promise<void> {
    await request(`/backups/${backupId}`, { method: 'DELETE' })
  },
  async listProjects(): Promise<ProjectSummary[]> {
    return z.array(projectSummarySchema).parse(await request('/projects'))
  },
  async getProject(projectId: string): Promise<ProjectDetail> {
    return projectDetailSchema.parse(await request(`/projects/${projectId}`))
  },
  async createProject(
    input: {
      name: string
      description?: string | null
      brief_document_id?: string | null
      create_brief?: boolean
    },
    idempotencyKey = crypto.randomUUID(),
  ): Promise<ProjectDetail> {
    return projectDetailSchema.parse(
      await request('/projects', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(input),
      }),
    )
  },
  async updateProject(
    projectId: string,
    input: {
      name?: string | null
      expected_version?: number
      active_document_id?: string | null
      description?: string | null
      brief_document_id?: string | null
      workbench_state_json?: string | null
      active_thread_id?: string | null
    },
  ): Promise<ProjectDetail> {
    return projectDetailSchema.parse(
      await request(`/projects/${projectId}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    )
  },
  async deleteProject(projectId: string): Promise<void> {
    await request(`/projects/${projectId}`, { method: 'DELETE' })
  },
  async addProjectDocument(
    projectId: string,
    input: {
      document_id: string
      role?: ProjectRole
      pinned_page?: number | null
      notes?: string | null
    },
  ): Promise<ProjectDocumentItem> {
    return projectDocumentItemSchema.parse(
      await request(`/projects/${projectId}/documents`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    )
  },
  async updateProjectDocument(
    projectId: string,
    documentId: string,
    input: {
      role?: ProjectRole
      expected_version?: number
      source_revision_id?: string | null
      pinned_page?: number | null
      notes?: string | null
    },
  ): Promise<ProjectDocumentItem> {
    return projectDocumentItemSchema.parse(
      await request(`/projects/${projectId}/documents/${documentId}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    )
  },
  async removeProjectDocument(projectId: string, documentId: string): Promise<void> {
    await request(`/projects/${projectId}/documents/${documentId}`, { method: 'DELETE' })
  },
  async addProjectThread(projectId: string, threadId: string): Promise<ProjectThreadItem> {
    return projectThreadItemSchema.parse(
      await request(`/projects/${projectId}/threads`, {
        method: 'POST',
        body: JSON.stringify({ thread_id: threadId }),
      }),
    )
  },
  async listProjectThreads(): Promise<ProjectThreadItem[]> {
    return z.array(projectThreadItemSchema).parse(await request('/projects/available-threads'))
  },
  async removeProjectThread(projectId: string, threadId: string): Promise<void> {
    await request(`/projects/${projectId}/threads/${threadId}`, { method: 'DELETE' })
  },
  async addProjectAnnotation(projectId: string, annotationId: string): Promise<ProjectAnnotationItem> {
    return projectAnnotationItemSchema.parse(
      await request(`/projects/${projectId}/annotations`, {
        method: 'POST',
        body: JSON.stringify({ annotation_id: annotationId }),
      }),
    )
  },
  async removeProjectAnnotation(projectId: string, annotationId: string): Promise<void> {
    await request(`/projects/${projectId}/annotations/${annotationId}`, { method: 'DELETE' })
  },
  async health(): Promise<{ status: string; version: string; karakeep_configured?: boolean }> {
    return z
      .object({
        status: z.string(),
        version: z.string(),
        karakeep_configured: z.boolean().optional(),
      })
      .parse(await request('/health'))
  },
}
