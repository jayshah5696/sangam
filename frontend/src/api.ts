import { z } from 'zod'

export const taskNoteSchema = z.object({
  key: z.string().max(60),
  kind: z.enum(['objective', 'constraint', 'assumption', 'question', 'decision', 'artifact']),
  text: z.string().max(600),
  source_item_ids: z.array(z.string()).max(4),
  corrected: z.boolean(),
})
export const taskStateSchema = z.object({
  thread_id: z.string(),
  version: z.number().int().nonnegative(),
  notes: z.array(taskNoteSchema).max(12),
  through_item_id: z.string().nullable(),
  source_hashes: z.record(z.string(), z.string()),
  stale: z.boolean(),
  run_status: z.string().nullable(),
  history_generation: z.number().int().nonnegative().default(0),
  dismissed_keys: z.array(z.string()).max(12).default([]),
  coverage_incomplete: z.boolean().default(false),
  effects: z
    .array(z.object({ effect_id: z.string(), capability_id: z.string(), status: z.string() }))
    .max(10),
})
export const taskCorrectionSchema = z.object({
  thread_id: z.string(),
  expected_version: z.number().int().nonnegative(),
  key: z.string().max(60),
  text: z.string().max(600),
})
export const taskCorrectionPreviewSchema = taskCorrectionSchema.extend({ before: taskStateSchema })
export const historyPageSchema = z.object({
  entries: z
    .array(
      z.object({
        thread_id: z.string(),
        item_id: z.string(),
        role: z.enum(['user', 'assistant']),
        text: z.string().max(1200),
        citation: z.string(),
        offset: z.number().int(),
        total_chars: z.number().int(),
        truncated: z.boolean(),
      }),
    )
    .max(10),
  has_more: z.boolean(),
})
export type TaskState = z.infer<typeof taskStateSchema>
export type TaskNote = z.infer<typeof taskNoteSchema>

export const skillSummarySchema = z.object({
  skill_id: z.string(),
  document_id: z.string(),
  name: z.string(),
  description: z.string(),
  project_id: z.string().nullable().default(null),
  origin: z.enum(['project', 'personal']),
  current_revision_id: z.string(),
  has_scripts: z.boolean().default(false),
  valid: z.boolean().default(true),
  diagnostics: z.array(z.string()).default([]),
})
export type SkillSummary = z.infer<typeof skillSummarySchema>

export const chatMemoryEntrySchema = z.object({
  memory_id: z.string(),
  project_id: z.string().nullable(),
  kind: z.literal('fact'),
  content: z.string().max(2000),
  state: z.enum(['active', 'suggested', 'forgotten']),
  version: z.number().int().positive(),
  source_thread_id: z.string().nullable(),
  source_item_id: z.string().nullable(),
})
export const chatMemoryChangeSchema = z.object({
  memory_id: z.string(),
  project_id: z.string().nullable(),
  action: z.enum(['save', 'suggest', 'accept', 'forget']),
  content: z.string().max(2000),
  expected_version: z.number().int().nonnegative(),
  source_thread_id: z.string().nullable(),
  source_item_id: z.string().nullable(),
})
export const chatMemoryPageSchema = z.object({
  entries: z.array(chatMemoryEntrySchema).max(20),
  has_more: z.boolean(),
})
export const chatMemoryPreviewSchema = chatMemoryChangeSchema.extend({
  previous_content: z.string().max(2000).nullable(),
})
export type ChatMemoryEntry = z.infer<typeof chatMemoryEntrySchema>
export type ChatMemoryChange = z.infer<typeof chatMemoryChangeSchema>

export const chatProfileEntrySchema = z.object({
  project_id: z.string().nullable(),
  content: z.string().max(4000),
  version: z.number().int().nonnegative(),
})
export const chatProfileUpdateSchema = z.object({
  project_id: z.string().nullable(),
  content: z.string().max(4000),
  expected_version: z.number().int().nonnegative(),
})
export const chatProfileContextSchema = z.object({
  entries: z.array(chatProfileEntrySchema).max(2),
  project_id: z.string().nullable(),
  instructions_override: z.string().max(2000),
  memories: z.array(chatMemoryEntrySchema).max(20).default([]),
})
export type ChatProfileEntry = z.infer<typeof chatProfileEntrySchema>

export const searchMatchSchema = z.object({
  source: z.enum(['content', 'pdf_page', 'annotation', 'title', 'path', 'metadata']),
  snippet: z.string(),
  exact: z.string().nullable(),
  line: z.number().int().positive().nullable(),
  heading: z.string().nullable(),
  page_number: z.number().int().positive().nullable(),
  annotation_id: z.string().nullable(),
})

export type SearchMatch = z.infer<typeof searchMatchSchema>

export const documentSchema = z.object({
  document_id: z.string(),
  title: z.string(),
  content_type: z.enum(['text/markdown', 'text/html', 'application/pdf']),
  path: z.string().nullable(),
  current_revision_id: z.string(),
  content: z.string(),
  content_hash: z.string(),
  size_bytes: z.number(),
  materialization_state: z.enum(['none', 'pending', 'clean', 'conflict']),
  file_hash: z.string().nullable(),
  deleted: z.boolean(),
  created_by: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  updated_by: z.string(),
  updated_by_name: z.string(),
  revision_summary: z.string().nullable(),
  category: z.string().nullable(),
  metadata_version: z.number(),
  trust_level: z.enum(['untrusted', 'trusted_interactive']),
  trust_version: z.number(),
  tags: z.array(z.lazy(() => tagSchema)),
  search_snippet: z.string().nullable().optional(),
  search_matches: z.array(searchMatchSchema).nullable().optional(),
  pdf_page_count: z.number().nullable(),
  pdf_extraction_status: z.enum(['pending', 'processing', 'ready', 'failed']).nullable(),
  pdf_extraction_error: z.string().nullable(),
  supersedes_document_id: z.string().nullable(),
})

export type Document = z.infer<typeof documentSchema>

export const documentSummarySchema = documentSchema.omit({ content: true })

export type DocumentSummary = z.infer<typeof documentSummarySchema>

export const karakeepAssetSchema = z.object({
  asset_id: z.string(),
  asset_type: z.string(),
  file_name: z.string().nullable(),
})

export const karakeepBookmarkSchema = z.object({
  bookmark_id: z.string(),
  title: z.string(),
  content_type: z.enum(['link', 'text', 'asset', 'unknown']),
  source_url: z.string().nullable(),
  author: z.string().nullable(),
  created_at: z.string(),
  modified_at: z.string().nullable(),
  tags: z.array(z.string()),
  assets: z.array(karakeepAssetSchema),
  imported_document_id: z.string().nullable(),
  import_status: z.string().nullable(),
})

export type KarakeepBookmark = z.infer<typeof karakeepBookmarkSchema>

export const karakeepBookmarkPageSchema = z.object({
  bookmarks: z.array(karakeepBookmarkSchema),
  next_cursor: z.string().nullable(),
})

export const karakeepConnectionSchema = z.object({
  configured: z.boolean(),
  connected: z.boolean(),
  message: z.string(),
})

export const karakeepImportSchema = z.object({
  import_id: z.string(),
  bookmark_id: z.string(),
  document_id: z.string().nullable(),
  status: z.enum(['importing', 'current', 'review_required', 'failed']),
  last_error: z.string().nullable(),
  last_attempt_at: z.string(),
  last_success_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  source_url: z.string().nullable(),
  title: z.string().nullable(),
  author: z.string().nullable(),
  source_created_at: z.string().nullable(),
  source_modified_at: z.string().nullable(),
  tags: z.array(z.string()),
  assets: z.array(karakeepAssetSchema),
})

export type KarakeepImport = z.infer<typeof karakeepImportSchema>

export const karakeepImportDetailSchema = karakeepImportSchema.extend({
  document_title: z.string().nullable(),
  current_revision_id: z.string().nullable(),
  working_copy: z.string().nullable(),
  accepted_markdown: z.string().nullable(),
  pending_markdown: z.string().nullable(),
})

export type KarakeepImportDetail = z.infer<typeof karakeepImportDetailSchema>

export const tagSchema = z.object({
  tag_id: z.string(),
  name: z.string(),
  color: z.string(),
  created_at: z.string(),
})

export type Tag = z.infer<typeof tagSchema>

export const folderSchema = z.object({
  folder_id: z.string(),
  path: z.string(),
  name: z.string(),
  category: z.string().nullable(),
  metadata_version: z.number(),
  tags: z.array(tagSchema),
  document_count: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
})

export type Folder = z.infer<typeof folderSchema>

export const organizationOperationSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('create_folder'),
    path: z.string(),
    category: z.string().nullable(),
    tag_ids: z.array(z.string()),
  }),
  z.object({
    kind: z.literal('move_document'),
    document_id: z.string(),
    expected_revision_id: z.string(),
    expected_source_path: z.string(),
    destination_path: z.string(),
  }),
  z.object({
    kind: z.literal('materialize_document'),
    document_id: z.string(),
    expected_revision_id: z.string(),
    destination_path: z.string(),
  }),
  z.object({
    kind: z.literal('trash_document'),
    document_id: z.string(),
    expected_revision_id: z.string(),
    expected_source_path: z.string(),
  }),
  z.object({
    kind: z.literal('create_tag'),
    name: z.string(),
    color: z.string(),
  }),
  z.object({
    kind: z.literal('restore_document'),
    document_id: z.string(),
    expected_revision_id: z.string(),
    revision_id: z.string(),
  }),
  z.object({
    kind: z.literal('duplicate_document'),
    document_id: z.string(),
    expected_revision_id: z.string(),
    title: z.string().nullable(),
    destination_path: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('move_folder'),
    folder_id: z.string(),
    expected_source_path: z.string(),
    destination_path: z.string(),
    expected_descendant_documents: z.number(),
  }),
  z.object({
    kind: z.literal('update_document_metadata'),
    document_id: z.string(),
    expected_metadata_version: z.number(),
    expected_category: z.string().nullable(),
    expected_tag_ids: z.array(z.string()),
    category: z.string().nullable(),
    tag_ids: z.array(z.string()),
  }),
  z.object({
    kind: z.literal('update_folder_metadata'),
    folder_id: z.string(),
    expected_metadata_version: z.number(),
    expected_category: z.string().nullable(),
    expected_tag_ids: z.array(z.string()),
    category: z.string().nullable(),
    tag_ids: z.array(z.string()),
  }),
])

export type OrganizationOperation = z.infer<typeof organizationOperationSchema>

export const organizationPlanResultSchema = z.object({
  status: z.enum(['completed', 'partial', 'failed']),
  argument_digest: z.string(),
  completed: z.number(),
  skipped: z.number(),
  conflicted: z.number(),
  failed: z.number(),
  items: z.array(
    z.object({
      index: z.number(),
      kind: z.string(),
      status: z.enum(['completed', 'skipped', 'conflicted', 'failed']),
      resource_type: z.enum(['document', 'folder', 'tag']),
      resource_id: z.string().nullable(),
      path: z.string().nullable(),
      operation_key: z.string().nullable(),
      message: z.string(),
    }),
  ),
})

export type OrganizationPlanResult = z.infer<typeof organizationPlanResultSchema>

export const revisionSchema = z.object({
  revision_id: z.string(),
  document_id: z.string(),
  parent_revision_id: z.string().nullable(),
  content: z.string(),
  content_hash: z.string(),
  size_bytes: z.number(),
  actor_id: z.string(),
  actor_display_name: z.string().nullable(),
  actor_kind: z.string().nullable(),
  operation_id: z.string().nullable(),
  operation: z.string(),
  summary: z.string().nullable(),
  created_at: z.string(),
})

export type Revision = z.infer<typeof revisionSchema>

export const revisionSummarySchema = revisionSchema.omit({ content: true })

export type RevisionSummary = z.infer<typeof revisionSummarySchema>

export const revisionPageSchema = z.object({
  items: z.array(revisionSummarySchema),
  next_cursor: z.string().nullable(),
})

export type RevisionPage = z.infer<typeof revisionPageSchema>

export const revisionDiffSchema = z.object({
  document_id: z.string(),
  from_revision_id: z.string(),
  to_revision_id: z.string(),
  unified_diff: z.string(),
  additions: z.number(),
  deletions: z.number(),
})

export type RevisionDiff = z.infer<typeof revisionDiffSchema>

export const documentCommentSchema = z.object({
  comment_id: z.string(),
  document_id: z.string(),
  revision_id: z.string(),
  exact: z.string(),
  prefix: z.string().default(''),
  suffix: z.string().default(''),
  start: z.number().int(),
  end: z.number().int(),
  body: z.string(),
  resolved_at: z.string().nullable(),
  created_by: z.string(),
  created_at: z.string(),
  version: z.number().int(),
})

export type DocumentComment = z.infer<typeof documentCommentSchema>

export const createDocumentCommentRequestSchema = z.object({
  revision_id: z.string(),
  exact: z.string(),
  prefix: z.string().optional(),
  suffix: z.string().optional(),
  start: z.number().int(),
  end: z.number().int(),
  body: z.string(),
})

export type CreateDocumentCommentRequest = z.infer<typeof createDocumentCommentRequestSchema>

export const resolveDocumentCommentRequestSchema = z.object({
  resolved: z.boolean().default(true),
  expected_version: z.number().int(),
})

export type ResolveDocumentCommentRequest = z.infer<typeof resolveDocumentCommentRequestSchema>

export const reconciliationConflictSchema = z.object({
  conflict_id: z.string(),
  conflict_type: z.enum(['unexpected_hash', 'possible_move', 'unknown_file']),
  document_id: z.string().nullable(),
  path: z.string(),
  candidate_path: z.string().nullable(),
  expected_hash: z.string().nullable(),
  actual_hash: z.string().nullable(),
  status: z.string(),
  created_at: z.string(),
  resolved_at: z.string().nullable(),
})

export type ReconciliationConflict = z.infer<typeof reconciliationConflictSchema>

export const reconciliationReportSchema = z.object({
  repaired_document_ids: z.array(z.string()),
  conflicts: z.array(reconciliationConflictSchema),
})

export const backupSetSchema = z.object({
  backup_id: z.string(),
  created_at: z.string(),
  document_count: z.number(),
  revision_count: z.number(),
  artifacts: z.array(z.object({ name: z.string(), sha256: z.string(), size_bytes: z.number() })),
  verified_at: z.string().nullable(),
})

export type BackupSet = z.infer<typeof backupSetSchema>

export const tokenScopeSchema = z.object({
  capability: z.enum([
    'read',
    'search',
    'create',
    'update',
    'move',
    'tag',
    'restore',
    'delete',
    'publish',
    'inference',
  ]),
  path_prefix: z.string().nullable(),
})

export type TokenScope = z.infer<typeof tokenScopeSchema>

export const agentTokenSchema = z.object({
  token_id: z.string(),
  actor_id: z.string(),
  actor_display_name: z.string(),
  label: z.string(),
  scopes: z.array(tokenScopeSchema),
  version: z.number().int().positive(),
  created_at: z.string(),
  expires_at: z.string().nullable(),
  revoked_at: z.string().nullable(),
  last_used_at: z.string().nullable(),
  rotated_from_token_id: z.string().nullable(),
  recent_denied_count: z.number().int().nonnegative(),
})

export type AgentToken = z.infer<typeof agentTokenSchema>

export const issuedAgentTokenSchema = agentTokenSchema.extend({ token: z.string() })

export type IssuedAgentToken = z.infer<typeof issuedAgentTokenSchema>

export const operationEventSchema = z.object({
  event_id: z.string(),
  operation_id: z.string(),
  actor_id: z.string(),
  actor_display_name: z.string(),
  actor_kind: z.string(),
  token_id: z.string().nullable(),
  token_label: z.string().nullable(),
  action: z.string(),
  resource_type: z.string(),
  resource_id: z.string().nullable(),
  path: z.string().nullable(),
  outcome: z.enum(['accepted', 'denied', 'conflict', 'failed']),
  error_code: z.string().nullable(),
  revision_id: z.string().nullable(),
  details: z.object({
    current_revision_id: z.string().optional(),
    expected_revision_id: z.string().optional(),
    current_metadata_version: z.number().optional(),
    expected_metadata_version: z.number().optional(),
    capability: z.string().optional(),
    via: z.string().optional(),
    approved_by: z.string().optional(),
  }),
  created_at: z.string(),
})

export type OperationEvent = z.infer<typeof operationEventSchema>

const activityOutcomeCountsSchema = z.object({
  total: z.number().int().nonnegative(),
  operations: z.number().int().nonnegative(),
  accepted: z.number().int().nonnegative(),
  denied: z.number().int().nonnegative(),
  conflict: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  active_actors: z.number().int().nonnegative(),
})

const activityBucketSchema = z.object({
  start: z.string(),
  accepted: z.number().int().nonnegative(),
  denied: z.number().int().nonnegative(),
  conflict: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
})

const activityActorSummarySchema = z.object({
  actor_id: z.string(),
  actor_display_name: z.string(),
  accepted_changes: z.number().int().nonnegative(),
  reads: z.number().int().nonnegative(),
  denied: z.number().int().nonnegative(),
  conflict: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  last_activity_at: z.string(),
})

const activityDocumentSummarySchema = z.object({
  document_id: z.string(),
  title: z.string().nullable(),
  current_path: z.string().nullable(),
  historical_path: z.string().nullable(),
  count: z.number().int().nonnegative(),
})

const activityPublicationSummarySchema = z.object({
  publication_id: z.string(),
  document_id: z.string().nullable(),
  document_title: z.string().nullable(),
  slug: z.string().nullable(),
  active: z.boolean().nullable(),
  access_policy: z.enum(['public', 'unlisted']).nullable(),
  actor_id: z.string(),
  action: z.string(),
  outcome: z.enum(['accepted', 'denied', 'conflict', 'failed']),
  created_at: z.string(),
})

const activityProblemSummarySchema = z.object({
  category: z.enum(['access', 'conflict', 'publication', 'failure']),
  actor_id: z.string(),
  actor_display_name: z.string(),
  token_id: z.string().nullable(),
  token_label: z.string().nullable(),
  action: z.string(),
  resource_type: z.string(),
  resource_id: z.string().nullable(),
  path: z.string().nullable(),
  error_code: z.string().nullable(),
  capability: z.string().nullable(),
  current_revision_id: z.string().nullable(),
  expected_revision_id: z.string().nullable(),
  count: z.number().int().positive(),
  first_at: z.string(),
  latest_at: z.string(),
  latest_event_id: z.string(),
  acknowledged_at: z.string().nullable(),
  acknowledged_by: z.string().nullable(),
})

const activityProblemAcknowledgementSchema = z.object({
  event_id: z.string(),
  acknowledged_at: z.string(),
  acknowledged_by: z.string(),
})

export const agentAccessHealthSchema = z.object({
  active_tokens: z.number().int().nonnegative(),
  expired_tokens: z.number().int().nonnegative(),
  expiring_soon_tokens: z.number().int().nonnegative(),
  recent_denied: z.number().int().nonnegative(),
  latest_activity_at: z.string().nullable(),
  attention_count: z.number().int().nonnegative(),
})

export const activitySummarySchema = z.object({
  counts: activityOutcomeCountsSchema,
  buckets: z.array(activityBucketSchema),
  actors: z.array(activityActorSummarySchema),
  actors_truncated: z.boolean(),
  changed_documents: z.array(activityDocumentSummarySchema),
  read_documents: z.array(activityDocumentSummarySchema),
  problem_documents: z.array(activityDocumentSummarySchema),
  documents_truncated: z.boolean(),
  publications: z.array(activityPublicationSummarySchema),
  publications_truncated: z.boolean(),
  problems: z.array(activityProblemSummarySchema),
  problems_truncated: z.boolean(),
  acknowledged_problems: z.array(activityProblemSummarySchema),
  acknowledged_problems_truncated: z.boolean(),
  attention_count: z.number().int().nonnegative(),
  access_health: agentAccessHealthSchema,
})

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

export const publishedEvidenceItemSchema = z.object({
  id: z.string(),
  claim: z.string().nullable().optional(),
  selected_text: z.string(),
  note: z.string().nullable().optional(),
  source_title: z.string(),
  source_document_id: z.string().nullable().optional(),
  pinned_revision_id: z.string().nullable().optional(),
  page_number: z.number().nullable().optional(),
  source_is_public: z.boolean().default(false),
  source_slug: z.string().nullable().optional(),
})

export type PublishedEvidenceItem = z.infer<typeof publishedEvidenceItemSchema>

export const appManifestReferenceSchema = z.object({
  document_id: z.string(),
  revision_id: z.string(),
})

export type AppManifestReference = z.infer<typeof appManifestReferenceSchema>

export const publicationSchema = z.object({
  publication_id: z.string(),
  document_id: z.string(),
  document_title: z.string(),
  document_path: z.string().nullable(),
  slug: z.string(),
  access_policy: z.enum(['private', 'public', 'unlisted']),
  version: z.number(),
  active: z.boolean(),
  has_active_token: z.boolean(),
  created_by: z.string(),
  updated_by: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  url: z.string(),
  revision_id: z.string(),
  document_revision_id: z.string(),
  evidence: z.array(publishedEvidenceItemSchema).default([]),
  app_manifest: appManifestReferenceSchema.nullable().default(null),
})

export type Publication = z.infer<typeof publicationSchema>

export const documentAssetSchema = z.object({
  reference: z.string(),
  markdown: z.string(),
  media_type: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']),
  size_bytes: z.number(),
})

export type DocumentAsset = z.infer<typeof documentAssetSchema>

export const SUPPORTED_IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

export type SearchSort = 'relevance' | 'updated' | 'title' | 'path'

/** Filters the server applies to a workspace search; also the shape a saved view stores. */
export type SearchFilters = {
  query: string
  sort: SearchSort
  tagId?: string
  contentType?: Document['content_type']
}

const searchFiltersSchema = z
  .object({
    query: z.string(),
    sort: z.enum(['relevance', 'updated', 'title', 'path']),
    tag_id: z.string().nullable(),
    content_type: z.enum(['text/markdown', 'text/html', 'application/pdf']).nullable(),
  })
  .transform((filters): SearchFilters => ({
    query: filters.query,
    sort: filters.sort,
    tagId: filters.tag_id ?? undefined,
    contentType: filters.content_type ?? undefined,
  }))

export const savedViewSchema = z.object({
  view_id: z.string(),
  name: z.string(),
  filters: searchFiltersSchema,
  created_by: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
})

export type SavedView = z.infer<typeof savedViewSchema>

export const htmlJavascriptSettingsSchema = z.object({
  enabled: z.boolean(),
  version: z.number().int().positive(),
  updated_by: z.string(),
  updated_at: z.string(),
})

export type HtmlJavascriptSettings = z.infer<typeof htmlJavascriptSettingsSchema>

export const issuedPublicationSchema = publicationSchema.extend({ token: z.string().nullable() })
export type IssuedPublication = z.infer<typeof issuedPublicationSchema>

export const trustedPreviewGrantSchema = z.object({
  url: z.string(),
  token: z.string(),
  expires_at: z.string(),
})

export type TrustedPreviewGrant = z.infer<typeof trustedPreviewGrantSchema>

export const publicationContentSchema = z.object({
  publication_id: z.string(),
  document_id: z.string(),
  title: z.string(),
  slug: z.string(),
  revision_id: z.string(),
  content_type: z.enum(['text/markdown', 'text/html']),
  content: z.string(),
  trust_level: z.enum(['untrusted', 'trusted_interactive']),
  javascript_enabled: z.boolean(),
  is_latest: z.boolean(),
  asset_base_url: z.string(),
  interactive_preview: trustedPreviewGrantSchema.nullable(),
  evidence: z.array(publishedEvidenceItemSchema).default([]),
  app_invocation_enabled: z.boolean().default(false),
})

export type PublicationContent = z.infer<typeof publicationContentSchema>

export const appInvocationInputSchema = z.record(
  z.string(),
  z.union([z.string(), z.number().finite(), z.boolean()]),
)
export type AppInvocationInput = z.infer<typeof appInvocationInputSchema>

export const appDecisionAnswerSchema = z.object({
  type: z.literal('choice'),
  choice: z.string(),
  confidence: z.number().finite().nullish(),
  probabilities: z.record(z.string(), z.number().finite()).default({}),
})

export const appInvocationResponseSchema = z.object({
  kind: z.literal('openrouter_decisions'),
  model: z.string(),
  answers: z.record(z.string(), appDecisionAnswerSchema),
})
export type AppInvocationResponse = z.infer<typeof appInvocationResponseSchema>

export const pdfRectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
})

export type PdfRect = z.infer<typeof pdfRectSchema>

export const pdfPageSchema = z.object({
  document_id: z.string(),
  page_number: z.number(),
  text: z.string(),
})

export const pdfSearchResultSchema = pdfPageSchema.extend({ snippet: z.string() })
export type PdfSearchResult = z.infer<typeof pdfSearchResultSchema>

export const annotationSchema = z.object({
  annotation_id: z.string(),
  document_id: z.string(),
  page_number: z.number(),
  annotation_type: z.enum([
    'text_highlight',
    'area_highlight',
    'comment',
    'page_note',
    'bookmark',
    'citation_marker',
  ]),
  selected_text: z.string().nullable(),
  note: z.string().nullable(),
  geometry: z.array(pdfRectSchema),
  tags: z.array(z.string()),
  color: z.string(),
  version: z.number(),
  deleted: z.boolean(),
  created_by: z.string(),
  created_by_name: z.string(),
  updated_by: z.string(),
  updated_by_name: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
})

export type Annotation = z.infer<typeof annotationSchema>

export const annotationEventSchema = z.object({
  event_id: z.string(),
  annotation_id: z.string(),
  document_id: z.string(),
  actor_id: z.string(),
  actor_display_name: z.string(),
  actor_kind: z.string(),
  operation: z.enum(['create', 'update', 'delete']),
  version: z.number(),
  snapshot: z.record(z.string(), z.unknown()),
  created_at: z.string(),
})

export type AnnotationEvent = z.infer<typeof annotationEventSchema>

export const chatRuntimeConfigSchema = z.object({
  status: z.enum(['disabled', 'missing_credential', 'ready', 'unreachable', 'incompatible']),
  inference_enabled: z.boolean(),
  message: z.string(),
  transport: z.literal('chatkit'),
  transport_status: z.enum(['ready', 'misconfigured']),
  transport_message: z.string(),
  chat_enabled: z.boolean(),
  domain_key: z.string(),
  default_model: z.string(),
  available_models: z.array(z.lazy(() => chatModelInfoSchema)),
  reasoning_effort: z.enum(['none', 'low', 'medium', 'high', 'xhigh', 'max']),
  autonomy_mode: z.enum(['review', 'workspace']),
})

export type ChatRuntimeConfig = z.infer<typeof chatRuntimeConfigSchema>

export const chatModelInfoSchema = z.object({
  id: z.string(),
  model_id: z.string(),
  connection_id: z.string(),
  connection_name: z.string(),
  name: z.string(),
  publisher: z.string(),
  protocol: z.enum(['openai_responses', 'openai_chat_completions']),
  compatibility: z.enum(['verified', 'unknown', 'unsupported']),
  supports_tools: z.boolean().nullable(),
  supports_reasoning: z.boolean().nullable(),
  operator_override: z.boolean(),
  enabled: z.boolean(),
})

export const chatModelSettingsSchema = z.object({
  workspace_enabled: z.boolean(),
  autonomy_mode: z.enum(['review', 'workspace']),
  default_model: z.string(),
  enabled_models: z.array(z.string()),
  catalog: z.array(chatModelInfoSchema),
  catalog_fetched_at: z.string().nullable(),
  version: z.number(),
})

export type ChatModelInfo = z.infer<typeof chatModelInfoSchema>
export type ChatModelSettings = z.infer<typeof chatModelSettingsSchema>

export type ChatModelSelectionUpdate = {
  expected_version: number
  workspace_enabled: boolean
  autonomy_mode: 'review' | 'workspace'
  default_model: string
  enabled_models: string[]
  unknown_model_overrides: string[]
}

export const providerConnectionSchema = z.object({
  connection_id: z.string(),
  name: z.string(),
  preset: z.string().nullable(),
  protocol: z.enum(['openai_responses', 'openai_chat_completions']),
  base_url: z.string(),
  credential_env: z.string().nullable(),
  credential_present: z.boolean(),
  enabled: z.boolean(),
  version: z.number(),
  status: z.enum(['disabled', 'missing_credential', 'ready', 'unreachable', 'incompatible']),
  last_checked_at: z.string().nullable(),
  last_error: z.string().nullable(),
})

export type ProviderConnection = z.infer<typeof providerConnectionSchema>
export type ProviderConnectionInput = Pick<
  ProviderConnection,
  'name' | 'protocol' | 'base_url' | 'credential_env' | 'enabled'
>

export const chatProposalSchema = z.object({
  proposal_id: z.string(),
  thread_id: z.string().nullable(),
  document_id: z.string(),
  expected_revision_id: z.string(),
  content: z.string(),
  summary: z.string().nullable(),
  status: z.enum(['pending', 'applied', 'stale', 'dismissed']),
  applied_revision_id: z.string().nullable(),
  created_at: z.string(),
  applied_at: z.string().nullable(),
  applied_content: z.string().nullable().optional(),
  run_id: z.string().nullable().optional(),
  model_opinion: z.string().nullable().optional(),
  sources_retrieved_truncated: z.boolean().optional(),
  evidence: z
    .object({
      context_id: z.string(),
      document_id: z.string(),
      revision_id: z.string(),
      selected_text: z.string(),
      pdf_page_number: z.number().int().positive().nullable(),
      annotation_id: z.string().nullable(),
    })
    .nullable(),
  evidence_status: z.enum(['not_recorded', 'recorded', 'unavailable']),
  rationale: z.string().nullable().optional(),
  judgment_needed: z.string().nullable().optional(),
  citations: z
    .array(
      z.object({
        document_id: z.string(),
        revision_id: z.string().nullable().optional(),
        title: z.string().nullable().optional(),
        path: z.string().nullable().optional(),
        page_number: z.number().int().positive().nullable().optional(),
        annotation_id: z.string().nullable().optional(),
        snippet: z.string().default(''),
        location: z.string().nullable().optional(),
        quote_start: z.number().int().nonnegative().nullable().optional(),
        quote_end: z.number().int().nonnegative().nullable().optional(),
        available: z.boolean().optional(),
      }),
    )
    .default([]),
  sources_retrieved: z
    .array(
      z.object({
        document_id: z.string(),
        revision_id: z.string().nullable().optional(),
        title: z.string(),
        path: z.string(),
        page_number: z.number().int().positive().nullable().optional(),
      }),
    )
    .default([]),
})

export const chatProposalCitationSchema = z.object({
  document_id: z.string(),
  revision_id: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  path: z.string().nullable().optional(),
  page_number: z.number().int().positive().nullable().optional(),
  annotation_id: z.string().nullable().optional(),
  snippet: z.string().default(''),
  location: z.string().nullable().optional(),
  quote_start: z.number().int().nonnegative().nullable().optional(),
  quote_end: z.number().int().nonnegative().nullable().optional(),
  available: z.boolean().optional(),
})
export type ChatProposalCitation = z.infer<typeof chatProposalCitationSchema>

export const chatProposalSourceSchema = z.object({
  document_id: z.string(),
  revision_id: z.string().nullable().optional(),
  title: z.string(),
  path: z.string(),
  page_number: z.number().int().positive().nullable().optional(),
})
export type ChatProposalSource = z.infer<typeof chatProposalSourceSchema>

export type ChatProposal = z.infer<typeof chatProposalSchema>

export const chatTurnContextSchema = z.object({
  context_id: z.string(),
  entry_point: z.enum(['workspace', 'document']),
  document_id: z.string().nullable(),
  revision_id: z.string().nullable(),
  pdf_page_number: z.number().int().positive().nullable(),
  annotation_id: z.string().nullable(),
  selection_digest: z.string(),
  selected_characters: z.number(),
  created_at: z.string(),
})

export const jsonScalarSchema = z.union([z.string(), z.number(), z.boolean(), z.null()])
export type JsonScalar = z.infer<typeof jsonScalarSchema>
export type JsonPayload = JsonScalar | JsonPayload[] | { [key: string]: JsonPayload }

export const chatEffectSchema = z.object({
  effect_id: z.string(),
  thread_id: z.string(),
  requested_by: z.string(),
  capability_id: z.enum([
    'create_document',
    'publish_document',
    'apply_workspace_organization_plan',
    'update_project',
    'update_chat_profile',
    'update_chat_memory',
    'correct_task_state',
    'update_publication',
    'annotate_pdf',
  ]),
  capability_version: z.number(),
  argument_digest: z.string(),
  preview: z.record(z.string(), z.json()),
  effect_class: z.enum(['write', 'external']),
  risk: z.enum(['workspace', 'external']),
  status: z.enum([
    'proposed',
    'pending_approval',
    'approved',
    'denied',
    'executing',
    'completed',
    'failed',
    'expired',
    'cancelled',
  ]),
  expires_at: z.string(),
  resource_type: z.string().nullable(),
  resource_id: z.string().nullable(),
  result: z.record(z.string(), z.json()).nullable(),
  failure: z.record(z.string(), z.json()).nullable(),
  created_at: z.string(),
  decided_at: z.string().nullable(),
  completed_at: z.string().nullable(),
  acknowledged_at: z.string().nullable().optional(),
  acknowledged_by: z.string().nullable().optional(),
})

export type ChatEffect = z.infer<typeof chatEffectSchema>

export const chatEffectsAcknowledgementResultSchema = z.object({
  acknowledged_ids: z.array(z.string()),
  acknowledged_at: z.string(),
  effects: z.array(chatEffectSchema),
})

export type ChatEffectsAcknowledgementResult = z.infer<typeof chatEffectsAcknowledgementResultSchema>

export const chatEffectsSummarySchema = z.object({
  thread_id: z.string(),
  total_attention: z.number(),
  recovering_active: z.number(),
  retryable_failures: z.number(),
  terminal_failures: z.number(),
  total_history: z.number(),
})

export type ChatEffectsSummary = z.infer<typeof chatEffectsSummarySchema>

export const projectRoleSchema = z.enum(['source', 'draft', 'note', 'output', 'decision'])
export type ProjectRole = z.infer<typeof projectRoleSchema>

export const projectDocumentItemSchema = z.object({
  project_id: z.string(),
  document_id: z.string(),
  document_title: z.string(),
  document_path: z.string().nullable().optional(),
  content_type: z.string(),
  role: projectRoleSchema,
  pinned_page: z.number().nullable().optional(),
  notes: z.string().nullable().optional(),
  source_revision_id: z.string().nullable().optional(),
  current_revision_id: z.string().nullable().optional(),
  source_updated: z.boolean().default(false),
  superseded_by_document_id: z.string().nullable().optional(),
  superseded_by_title: z.string().nullable().optional(),
  excerpt: z.string().default(''),
  updated_at: z.string(),
  created_at: z.string(),
})
export type ProjectDocumentItem = z.infer<typeof projectDocumentItemSchema>

export const projectThreadItemSchema = z.object({
  project_id: z.string(),
  thread_id: z.string(),
  title: z.string().nullable().optional(),
  created_at: z.string(),
})
export type ProjectThreadItem = z.infer<typeof projectThreadItemSchema>

export const projectAnnotationItemSchema = z.object({
  project_id: z.string(),
  annotation_id: z.string(),
  document_id: z.string(),
  page_number: z.number(),
  annotation_type: z.string(),
  selected_text: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
  created_at: z.string(),
})
export type ProjectAnnotationItem = z.infer<typeof projectAnnotationItemSchema>

export const projectSummarySchema = z.object({
  project_id: z.string(),
  name: z.string(),
  description: z.string().nullable().optional(),
  brief_document_id: z.string().nullable().optional(),
  brief_document_title: z.string().nullable().optional(),
  active_thread_id: z.string().nullable().optional(),
  active_document_id: z.string().nullable().optional(),
  version: z.number().int().positive(),
  last_worked_at: z.string().nullable().optional(),
  document_count: z.number(),
  thread_count: z.number(),
  annotation_count: z.number(),
  created_by: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
})
export type ProjectSummary = z.infer<typeof projectSummarySchema>

export const projectDetailSchema = projectSummarySchema.extend({
  workbench_state_json: z.string().nullable().optional(),
  documents: z.array(projectDocumentItemSchema),
  threads: z.array(projectThreadItemSchema),
  annotations: z.array(projectAnnotationItemSchema),
})
export type ProjectDetail = z.infer<typeof projectDetailSchema>

export const assignmentSchema = z.object({
  assignment_id: z.string(),
  project_id: z.string().nullable(),
  parent_assignment_id: z.string().nullable().optional(),
  thread_id: z.string(),
  status: z.enum(['queued', 'running', 'paused', 'stopped', 'completed', 'failed', 'exhausted']),
  instructions: z.string(),
  document_ids: z.array(z.string()),
  max_steps: z.number(),
  max_seconds: z.number(),
  steps: z.number(),
  elapsed_seconds: z.number(),
  input_tokens: z.number(),
  output_tokens: z.number(),
  artifact_ids: z.array(z.string()),
  proposal_ids: z.array(z.string()),
  current_finding: z.string().nullable().optional(),
  working_on: z.string().nullable().optional(),
  needs_judgment: z.string().nullable().optional(),
  produced_artifacts: z.array(z.string()).default([]),
  child_assignments: z.array(z.string()).default([]),
  max_budget_cents: z.number().nullable().optional(),
  consumed_budget_cents: z.number().default(0),
  error: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
})
export type Assignment = z.infer<typeof assignmentSchema>
export const projectBriefingSchema = z.object({
  project_id: z.string(),
  since: z.string().nullable(),
  as_of: z.string(),
  truncated: z.boolean(),
  changes: z.array(
    z.object({
      kind: z.enum(['source_changed', 'document_changed', 'applied_edit', 'pending_proposal']),
      document_id: z.string(),
      title: z.string(),
      revision_id: z.string(),
      previous_revision_id: z.string().nullable(),
      proposal_id: z.string().nullable(),
      occurred_at: z.string(),
    }),
  ),
})

export const backupVerificationSchema = z.object({
  backup_id: z.string(),
  valid: z.boolean(),
  database_integrity: z.string(),
  workspace_members: z.number(),
  verified_at: z.string(),
})

const errorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.record(z.string(), z.string().or(z.number()).or(z.boolean()).or(z.null())),
  }),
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
    return z
      .object({ connection: providerConnectionSchema, message: z.string(), discovered_models: z.number() })
      .parse(await request(`/chat/connections/${connectionId}/test`, { method: 'POST' }))
  },
  async refreshConnectionModels(connectionId: string): Promise<ChatModelSettings> {
    return chatModelSettingsSchema.parse(
      await request(`/chat/connections/${connectionId}/models/refresh`, { method: 'POST' }),
    )
  },
  async listChatProposals(documentId?: string, threadId?: string): Promise<ChatProposal[]> {
    const params = new URLSearchParams()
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
    return z
      .object({
        effect: chatEffectSchema,
        client_result: z.record(z.string(), z.json()),
      })
      .parse(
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
    return collectPages(async (offset, limit) =>
      z.array(documentSummarySchema).parse(await request(`/documents?limit=${limit}&offset=${offset}`)),
    )
  },
  async listDocumentsPage(offset = 0, limit = PAGE_SIZE): Promise<DocumentPage> {
    const page = z
      .array(documentSummarySchema)
      .parse(await request(`/documents?limit=${limit}&offset=${offset}`))
    return { items: page, hasMore: page.length === limit }
  },
  async listDeletedDocuments(): Promise<DocumentSummary[]> {
    const documents = await collectPages(async (offset, limit) =>
      z
        .array(documentSummarySchema)
        .parse(await request(`/documents?include_deleted=true&limit=${limit}&offset=${offset}`)),
    )
    return documents.filter((document) => document.deleted)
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
  async searchDocumentsPage(filters: SearchFilters, offset = 0, limit = PAGE_SIZE): Promise<DocumentPage> {
    const params = new URLSearchParams()
    if (filters.query.trim()) params.set('q', filters.query.trim())
    if (filters.tagId) params.set('tag_id', filters.tagId)
    if (filters.contentType) params.set('content_type', filters.contentType)
    params.set('sort', filters.sort)
    params.set('limit', String(limit))
    params.set('offset', String(offset))
    const page = z.array(documentSummarySchema).parse(await request(`/search?${params.toString()}`))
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
    return z.object({ enabled: z.boolean() }).parse(await request('/settings/mcp'))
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
