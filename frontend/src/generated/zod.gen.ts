import * as z from 'zod'

export const acknowledgeChatEffectsRequestSchema = z.object({
  effect_ids: z.array(z.string()).min(1).max(100),
})

export type AcknowledgeChatEffectsRequest = z.infer<typeof acknowledgeChatEffectsRequestSchema>

export const activityActorSummarySchema = z.object({
  accepted_changes: z.int(),
  actor_display_name: z.string(),
  actor_id: z.string(),
  conflict: z.int(),
  denied: z.int(),
  failed: z.int(),
  last_activity_at: z.string(),
  reads: z.int(),
})

export type ActivityActorSummary = z.infer<typeof activityActorSummarySchema>

export const activityBucketSchema = z.object({
  accepted: z.int(),
  conflict: z.int(),
  denied: z.int(),
  failed: z.int(),
  start: z.string(),
})

export type ActivityBucket = z.infer<typeof activityBucketSchema>

export const activityDocumentSummarySchema = z.object({
  count: z.int(),
  current_path: z.string().nullable(),
  document_id: z.string(),
  historical_path: z.string().nullable(),
  title: z.string().nullable(),
})

export type ActivityDocumentSummary = z.infer<typeof activityDocumentSummarySchema>

export const activityOutcomeCountsSchema = z.object({
  accepted: z.int(),
  active_actors: z.int(),
  conflict: z.int(),
  denied: z.int(),
  failed: z.int(),
  operations: z.int(),
  total: z.int(),
})

export type ActivityOutcomeCounts = z.infer<typeof activityOutcomeCountsSchema>

export const activityProblemAcknowledgementSchema = z.object({
  acknowledged_at: z.string(),
  acknowledged_by: z.string(),
  event_id: z.string(),
})

export type ActivityProblemAcknowledgement = z.infer<typeof activityProblemAcknowledgementSchema>

export const activityProblemSummarySchema = z.object({
  acknowledged_at: z.string().nullable(),
  acknowledged_by: z.string().nullable(),
  action: z.string(),
  actor_display_name: z.string(),
  actor_id: z.string(),
  capability: z.string().nullable(),
  category: z.enum(['access', 'conflict', 'publication', 'failure']),
  count: z.int(),
  current_revision_id: z.string().nullable(),
  error_code: z.string().nullable(),
  expected_revision_id: z.string().nullable(),
  first_at: z.string(),
  latest_at: z.string(),
  latest_event_id: z.string(),
  path: z.string().nullable(),
  resource_id: z.string().nullable(),
  resource_type: z.string(),
  token_id: z.string().nullable(),
  token_label: z.string().nullable(),
})

export type ActivityProblemSummary = z.infer<typeof activityProblemSummarySchema>

export const activityPublicationSummarySchema = z.object({
  access_policy: z.enum(['public', 'unlisted']).nullable(),
  action: z.string(),
  active: z.boolean().nullable(),
  actor_id: z.string(),
  created_at: z.string(),
  document_id: z.string().nullable(),
  document_title: z.string().nullable(),
  outcome: z.enum(['accepted', 'denied', 'conflict', 'failed']),
  publication_id: z.string(),
  slug: z.string().nullable(),
})

export type ActivityPublicationSummary = z.infer<typeof activityPublicationSummarySchema>

export const actorSchema = z.object({
  actor_id: z.string(),
  created_at: z.string(),
  display_name: z.string(),
  identity_kind: z.enum(['human', 'agent', 'integration', 'client', 'system']),
})

export type Actor = z.infer<typeof actorSchema>

export const addProjectAnnotationSchema = z.object({
  annotation_id: z.string(),
})

export type AddProjectAnnotation = z.infer<typeof addProjectAnnotationSchema>

export const addProjectDocumentSchema = z.object({
  document_id: z.string(),
  notes: z.string().max(2000).nullish(),
  pinned_page: z.int().gte(1).nullish(),
  role: z.enum(['source', 'draft', 'output', 'note', 'decision']).optional().default('source'),
})

export type AddProjectDocument = z.infer<typeof addProjectDocumentSchema>

export const addProjectThreadSchema = z.object({
  thread_id: z.string(),
})

export type AddProjectThread = z.infer<typeof addProjectThreadSchema>

export const agentAccessHealthSchema = z.object({
  active_tokens: z.int(),
  attention_count: z.int(),
  expired_tokens: z.int(),
  expiring_soon_tokens: z.int(),
  latest_activity_at: z.string().nullable(),
  recent_denied: z.int(),
})

export type AgentAccessHealth = z.infer<typeof agentAccessHealthSchema>

export const activitySummarySchema = z.object({
  access_health: agentAccessHealthSchema,
  acknowledged_problems: z.array(activityProblemSummarySchema),
  acknowledged_problems_truncated: z.boolean(),
  actors: z.array(activityActorSummarySchema),
  actors_truncated: z.boolean(),
  attention_count: z.int(),
  buckets: z.array(activityBucketSchema),
  changed_documents: z.array(activityDocumentSummarySchema),
  counts: activityOutcomeCountsSchema,
  documents_truncated: z.boolean(),
  problem_documents: z.array(activityDocumentSummarySchema),
  problems: z.array(activityProblemSummarySchema),
  problems_truncated: z.boolean(),
  publications: z.array(activityPublicationSummarySchema),
  publications_truncated: z.boolean(),
  read_documents: z.array(activityDocumentSummarySchema),
})

export type ActivitySummary = z.infer<typeof activitySummarySchema>

export const appDecisionAnswerSchema = z.object({
  choice: z.string(),
  confidence: z.number().nullish(),
  probabilities: z.record(z.string(), z.number()).optional(),
  type: z.literal('choice'),
})

export type AppDecisionAnswer = z.infer<typeof appDecisionAnswerSchema>

export const appInvocationResponseSchema = z.object({
  answers: z.record(z.string(), appDecisionAnswerSchema),
  kind: z.literal('openrouter_decisions'),
  model: z.string(),
})

export type AppInvocationResponse = z.infer<typeof appInvocationResponseSchema>

export const appManifestReferenceSchema = z.object({
  document_id: z.string(),
  revision_id: z.string(),
})

export type AppManifestReference = z.infer<typeof appManifestReferenceSchema>

export const applyChatProposalSchema = z.object({
  content: z.string().max(2000000).nullish(),
  expected_revision_id: z.string(),
})

export type ApplyChatProposal = z.infer<typeof applyChatProposalSchema>

export const applyKarakeepRefreshSchema = z.object({
  content: z.string().nullish(),
  expected_revision_id: z.string(),
})

export type ApplyKarakeepRefresh = z.infer<typeof applyKarakeepRefreshSchema>

export const assignmentControlSchema = z.object({
  action: z.enum(['steer', 'pause', 'resume', 'stop']),
  content: z.string().max(4000).optional().default(''),
})

export type AssignmentControl = z.infer<typeof assignmentControlSchema>

export const assignmentUsageSchema = z.object({
  consumed_budget_cents: z.int().optional().default(0),
  input_tokens: z.int().optional().default(0),
  output_tokens: z.int().optional().default(0),
})

export type AssignmentUsage = z.infer<typeof assignmentUsageSchema>

export const backupArtifactSchema = z.object({
  name: z.string(),
  sha256: z.string(),
  size_bytes: z.int(),
})

export type BackupArtifact = z.infer<typeof backupArtifactSchema>

export const backupSetSchema = z.object({
  artifacts: z.array(backupArtifactSchema),
  backup_id: z.string(),
  created_at: z.string(),
  document_count: z.int(),
  revision_count: z.int(),
  verified_at: z.string().nullish(),
})

export type BackupSet = z.infer<typeof backupSetSchema>

export const backupVerificationSchema = z.object({
  backup_id: z.string(),
  database_integrity: z.string(),
  valid: z.boolean(),
  verified_at: z.string(),
  workspace_members: z.int(),
})

export type BackupVerification = z.infer<typeof backupVerificationSchema>

export const briefingChangeSchema = z.object({
  document_id: z.string(),
  kind: z.enum(['source_changed', 'document_changed', 'applied_edit', 'pending_proposal']),
  occurred_at: z.string(),
  previous_revision_id: z.string().nullish(),
  proposal_id: z.string().nullish(),
  revision_id: z.string(),
  title: z.string(),
})

export type BriefingChange = z.infer<typeof briefingChangeSchema>

export const capabilitySchema = z.enum([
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
])

export type Capability = z.infer<typeof capabilitySchema>

export const captureUrlRequestSchema = z.object({
  path: z.string().max(500).nullish(),
  project_id: z.string().max(100).nullish(),
  title: z.string().max(240).nullish(),
  url: z.string().min(1).max(2000),
})

export type CaptureUrlRequest = z.infer<typeof captureUrlRequestSchema>

export const chatAgentSettingsSchema = z.object({
  effective_max_steps: z.int(),
  effective_reasoning_effort: z.enum(['none', 'low', 'medium', 'high', 'xhigh', 'max']),
  effective_web_research: z.boolean(),
  max_steps: z.int().nullable(),
  reasoning_effort: z.enum(['none', 'low', 'medium', 'high', 'xhigh', 'max']).nullable(),
  version: z.int(),
  web_research: z.boolean().nullable(),
  web_research_available: z.boolean(),
  workspace_agent: z.boolean(),
  workspace_agent_active: z.boolean(),
})

export type ChatAgentSettings = z.infer<typeof chatAgentSettingsSchema>

export const chatEffectSchema = z.object({
  acknowledged_at: z.string().nullish(),
  acknowledged_by: z.string().nullish(),
  argument_digest: z.string(),
  capability_id: z.enum([
    'create_document',
    'update_chat_profile',
    'update_chat_memory',
    'correct_task_state',
    'publish_document',
    'apply_workspace_organization_plan',
    'update_project',
    'update_publication',
    'annotate_pdf',
  ]),
  capability_version: z.int(),
  completed_at: z.string().nullable(),
  created_at: z.string(),
  decided_at: z.string().nullable(),
  effect_class: z.enum(['write', 'external']),
  effect_id: z.string(),
  expires_at: z.string(),
  failure: z.record(z.string(), z.unknown()).nullable(),
  preview: z.record(z.string(), z.unknown()),
  requested_by: z.string(),
  resource_id: z.string().nullable(),
  resource_type: z.string().nullable(),
  result: z.record(z.string(), z.unknown()).nullable(),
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
  thread_id: z.string(),
})

export type ChatEffect = z.infer<typeof chatEffectSchema>

export const chatEffectDecisionSchema = z.object({
  argument_digest: z.string().regex(/^[a-f0-9]{64}$/),
  reason: z.string().max(500).nullish(),
  verdict: z.enum(['approve', 'deny']),
})

export type ChatEffectDecision = z.infer<typeof chatEffectDecisionSchema>

export const chatEffectDecisionResultSchema = z.object({
  client_result: z.record(z.string(), z.unknown()),
  effect: chatEffectSchema,
})

export type ChatEffectDecisionResult = z.infer<typeof chatEffectDecisionResultSchema>

export const chatEffectsAcknowledgementResultSchema = z.object({
  acknowledged_at: z.string(),
  acknowledged_ids: z.array(z.string()),
  effects: z.array(chatEffectSchema),
})

export type ChatEffectsAcknowledgementResult = z.infer<typeof chatEffectsAcknowledgementResultSchema>

export const chatEffectsSummarySchema = z.object({
  recovering_active: z.int(),
  retryable_failures: z.int(),
  terminal_failures: z.int(),
  thread_id: z.string(),
  total_attention: z.int(),
  total_history: z.int(),
})

export type ChatEffectsSummary = z.infer<typeof chatEffectsSummarySchema>

export const chatModelInfoSchema = z.object({
  compatibility: z.enum(['verified', 'unknown', 'unsupported']),
  connection_id: z.string(),
  connection_name: z.string(),
  enabled: z.boolean(),
  id: z.string(),
  model_id: z.string(),
  name: z.string(),
  operator_override: z.boolean(),
  protocol: z.enum(['openai_responses', 'openai_chat_completions']),
  publisher: z.string(),
  supports_images: z.boolean().nullable(),
  supports_reasoning: z.boolean().nullable(),
  supports_tools: z.boolean().nullable(),
})

export type ChatModelInfo = z.infer<typeof chatModelInfoSchema>

export const chatModelSelectionUpdateSchema = z.object({
  autonomy_mode: z.enum(['review', 'private', 'workspace']).optional().default('review'),
  default_model: z.string().min(1).max(320),
  enabled_models: z.array(z.string()).min(1).max(100),
  expected_version: z.int().gte(1),
  unknown_model_overrides: z.array(z.string()).max(100).optional(),
  workspace_enabled: z.boolean(),
})

export type ChatModelSelectionUpdate = z.infer<typeof chatModelSelectionUpdateSchema>

export const chatModelSettingsSchema = z.object({
  autonomy_mode: z.enum(['review', 'private', 'workspace']),
  catalog: z.array(chatModelInfoSchema),
  catalog_fetched_at: z.string().nullable(),
  default_model: z.string(),
  enabled_models: z.array(z.string()),
  version: z.int(),
  workspace_enabled: z.boolean(),
})

export type ChatModelSettings = z.infer<typeof chatModelSettingsSchema>

export const chatProposalCitationSchema = z.object({
  annotation_id: z.string().nullish(),
  available: z.boolean().optional().default(true),
  document_id: z.string(),
  location: z.string().nullish(),
  page_number: z.int().nullish(),
  path: z.string().nullish(),
  quote_end: z.int().nullish(),
  quote_start: z.int().nullish(),
  revision_id: z.string().nullish(),
  snippet: z.string().optional().default(''),
  title: z.string().nullish(),
})

export type ChatProposalCitation = z.infer<typeof chatProposalCitationSchema>

export const chatProposalEvidenceSchema = z.object({
  annotation_id: z.string().nullable(),
  context_id: z.string(),
  document_id: z.string(),
  pdf_page_number: z.int().nullable(),
  revision_id: z.string(),
  selected_text: z.string(),
})

export type ChatProposalEvidence = z.infer<typeof chatProposalEvidenceSchema>

export const chatProposalSourceSchema = z.object({
  document_id: z.string(),
  page_number: z.int().nullish(),
  path: z.string(),
  revision_id: z.string().nullish(),
  title: z.string(),
})

export type ChatProposalSource = z.infer<typeof chatProposalSourceSchema>

export const chatProposalSchema = z.object({
  applied_at: z.string().nullable(),
  applied_content: z.string().nullish(),
  applied_revision_id: z.string().nullable(),
  citations: z.array(chatProposalCitationSchema).optional(),
  content: z.string(),
  created_at: z.string(),
  document_id: z.string(),
  evidence: chatProposalEvidenceSchema.nullish(),
  evidence_status: z.enum(['not_recorded', 'recorded', 'unavailable']).optional().default('not_recorded'),
  expected_revision_id: z.string(),
  judgment_needed: z.string().nullish(),
  model_opinion: z.string().nullish(),
  proposal_id: z.string(),
  rationale: z.string().nullish(),
  run_id: z.string().nullish(),
  sources_retrieved: z.array(chatProposalSourceSchema).optional(),
  sources_retrieved_truncated: z.boolean().optional().default(false),
  status: z.enum(['pending', 'applied', 'stale', 'dismissed']),
  summary: z.string().nullable(),
  thread_id: z.string().nullable(),
})

export type ChatProposal = z.infer<typeof chatProposalSchema>

export const chatRuntimeConfigSchema = z.object({
  autonomy_mode: z.enum(['review', 'private', 'workspace']),
  available_models: z.array(chatModelInfoSchema),
  chat_enabled: z.boolean(),
  default_model: z.string(),
  domain_key: z.string(),
  inference_enabled: z.boolean(),
  message: z.string(),
  reasoning_effort: z.enum(['none', 'low', 'medium', 'high', 'xhigh', 'max']),
  status: z.enum(['disabled', 'missing_credential', 'ready', 'unreachable', 'incompatible']),
  transport: z.literal('chatkit').optional().default('chatkit'),
  transport_message: z.string(),
  transport_status: z.enum(['ready', 'misconfigured']),
  workspace_agent: z.boolean(),
})

export type ChatRuntimeConfig = z.infer<typeof chatRuntimeConfigSchema>

export const chatTurnContextSchema = z.object({
  annotation_id: z.string().nullable(),
  context_id: z.string(),
  created_at: z.string(),
  document_id: z.string().nullable(),
  entry_point: z.enum(['workspace', 'document']),
  pdf_page_number: z.int().nullable(),
  revision_id: z.string().nullable(),
  selected_characters: z.int(),
  selection_digest: z.string(),
})

export type ChatTurnContext = z.infer<typeof chatTurnContextSchema>

export const createAssignmentSchema = z.object({
  document_ids: z.array(z.string()).min(1).max(40),
  instructions: z.string().min(1).max(4000),
  max_budget_cents: z.int().gte(1).lte(100000).nullish(),
  max_seconds: z.int().gte(10).lte(600).optional().default(180),
  max_steps: z.int().gte(1).lte(10).optional().default(3),
  parent_assignment_id: z.string().nullish(),
  resume_after_restart: z.boolean().optional().default(true),
})

export type CreateAssignment = z.infer<typeof createAssignmentSchema>

export const createChatTurnContextSchema = z.object({
  annotation_id: z.string().max(200).nullish(),
  document_id: z.string().max(200).nullish(),
  entry_point: z.enum(['workspace', 'document']),
  instructions_override: z.string().max(2000).nullish(),
  pdf_page_number: z.int().gte(1).nullish(),
  project_id: z.string().min(1).max(200).nullish(),
  revision_id: z.string().max(200).nullish(),
  selected_text: z.string().max(20000).optional().default(''),
  timezone: z.string().max(100).nullish(),
})

export type CreateChatTurnContext = z.infer<typeof createChatTurnContextSchema>

export const createDocumentSchema = z.object({
  content: z.string().optional().default(''),
  content_type: z.enum(['text/markdown', 'text/html', 'text/csv']).optional().default('text/markdown'),
  path: z.string().nullish(),
  title: z.string().min(1).max(240),
})

export type CreateDocument = z.infer<typeof createDocumentSchema>

export const createDocumentCommentRequestSchema = z.object({
  body: z.string().min(1).max(50000),
  end: z.int().gte(0),
  exact: z.string().min(1).max(20000),
  prefix: z.string().max(2000).optional().default(''),
  revision_id: z.string(),
  start: z.int().gte(0),
  suffix: z.string().max(2000).optional().default(''),
})

export type CreateDocumentCommentRequest = z.infer<typeof createDocumentCommentRequestSchema>

export const createFolderSchema = z.object({
  category: z.string().max(120).nullish(),
  path: z.string().min(1).max(500),
  tag_ids: z.array(z.string()).max(50).optional(),
})

export type CreateFolder = z.infer<typeof createFolderSchema>

export const createProjectSchema = z.object({
  brief_document_id: z.string().nullish(),
  create_brief: z.boolean().optional().default(true),
  description: z.string().max(2000).nullish(),
  name: z.string().min(1).max(120),
})

export type CreateProject = z.infer<typeof createProjectSchema>

export const createProviderConnectionSchema = z.object({
  base_url: z.string().min(8).max(500),
  connection_id: z.string().min(2).max(64),
  credential_env: z.string().max(128).nullish(),
  enabled: z.boolean().optional().default(true),
  name: z.string().min(1).max(120),
  protocol: z.enum(['openai_responses', 'openai_chat_completions']),
})

export type CreateProviderConnection = z.infer<typeof createProviderConnectionSchema>

export const createTagSchema = z.object({
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  name: z.string().min(1).max(60),
})

export type CreateTag = z.infer<typeof createTagSchema>

export const deleteDocumentSchema = z.object({
  expected_revision_id: z.string().nullish(),
  summary: z.string().max(500).nullish(),
})

export type DeleteDocument = z.infer<typeof deleteDocumentSchema>

export const dismissChatProposalSchema = z.object({
  reason: z.string().max(500).nullish(),
})

export type DismissChatProposal = z.infer<typeof dismissChatProposalSchema>

export const documentAssetSchema = z.object({
  markdown: z.string(),
  media_type: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']),
  reference: z.string(),
  size_bytes: z.int(),
})

export type DocumentAsset = z.infer<typeof documentAssetSchema>

export const documentChangeSchema = z.object({
  changed_at: z.string(),
  changed_by: z.string(),
  changed_by_name: z.string(),
  content_type: z.string(),
  current_revision_id: z.string(),
  deleted: z.boolean(),
  document_id: z.string(),
  operation: z.string(),
  path: z.string().nullable(),
  revision_id: z.string(),
  summary: z.string().nullable(),
  title: z.string(),
})

export type DocumentChange = z.infer<typeof documentChangeSchema>

export const documentCommentSchema = z.object({
  body: z.string(),
  comment_id: z.string(),
  created_at: z.string(),
  created_by: z.string(),
  document_id: z.string(),
  end: z.int(),
  exact: z.string(),
  prefix: z.string().optional().default(''),
  resolved_at: z.string().nullish(),
  revision_id: z.string(),
  start: z.int(),
  suffix: z.string().optional().default(''),
  version: z.int().optional().default(1),
})

export type DocumentComment = z.infer<typeof documentCommentSchema>

export const duplicateDocumentSchema = z.object({
  expected_revision_id: z.string().nullish(),
  path: z.string().max(500).nullish(),
  title: z.string().min(1).max(240).nullish(),
})

export type DuplicateDocument = z.infer<typeof duplicateDocumentSchema>

export const errorBodySchema = z.object({
  code: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
  message: z.string(),
})

export type ErrorBody = z.infer<typeof errorBodySchema>

export const errorResponseSchema = z.object({
  error: errorBodySchema,
})

export type ErrorResponse = z.infer<typeof errorResponseSchema>

export const exposePublicationRevisionSchema = z.object({
  revision_id: z.string(),
})

export type ExposePublicationRevision = z.infer<typeof exposePublicationRevisionSchema>

export const historyEntrySchema = z.object({
  citation: z.string(),
  item_id: z.string(),
  offset: z.int().optional().default(0),
  role: z.enum(['user', 'assistant']),
  text: z.string().max(1200),
  thread_id: z.string(),
  total_chars: z.int(),
  truncated: z.boolean(),
})

export type HistoryEntry = z.infer<typeof historyEntrySchema>

export const historyPageSchema = z.object({
  entries: z.array(historyEntrySchema).max(10),
  has_more: z.boolean().optional().default(false),
})

export type HistoryPage = z.infer<typeof historyPageSchema>

export const htmlJavascriptSettingsSchema = z.object({
  enabled: z.boolean(),
  updated_at: z.string(),
  updated_by: z.string(),
  version: z.int().gte(1),
})

export type HtmlJavascriptSettings = z.infer<typeof htmlJavascriptSettingsSchema>

export const importKarakeepBookmarkSchema = z.object({
  bookmark_id: z.string().min(1).max(240),
})

export type ImportKarakeepBookmark = z.infer<typeof importKarakeepBookmarkSchema>

export const karakeepAssetSchema = z.object({
  asset_id: z.string(),
  asset_type: z.string(),
  file_name: z.string().nullish(),
})

export type KarakeepAsset = z.infer<typeof karakeepAssetSchema>

export const karakeepBookmarkSchema = z.object({
  assets: z.array(karakeepAssetSchema).optional(),
  author: z.string().nullish(),
  bookmark_id: z.string(),
  content_type: z.enum(['link', 'text', 'asset', 'unknown']),
  created_at: z.string(),
  import_status: z.string().nullish(),
  imported_document_id: z.string().nullish(),
  modified_at: z.string().nullish(),
  source_url: z.string().nullish(),
  tags: z.array(z.string()).optional(),
  title: z.string(),
})

export type KarakeepBookmark = z.infer<typeof karakeepBookmarkSchema>

export const karakeepBookmarkPageSchema = z.object({
  bookmarks: z.array(karakeepBookmarkSchema),
  next_cursor: z.string().nullish(),
})

export type KarakeepBookmarkPage = z.infer<typeof karakeepBookmarkPageSchema>

export const karakeepConnectionSchema = z.object({
  configured: z.boolean(),
  connected: z.boolean(),
  message: z.string(),
})

export type KarakeepConnection = z.infer<typeof karakeepConnectionSchema>

export const karakeepImportSchema = z.object({
  assets: z.array(karakeepAssetSchema).optional(),
  author: z.string().nullish(),
  bookmark_id: z.string(),
  created_at: z.string(),
  document_id: z.string().nullable(),
  import_id: z.string(),
  last_attempt_at: z.string(),
  last_error: z.string().nullable(),
  last_success_at: z.string().nullable(),
  source_created_at: z.string().nullish(),
  source_modified_at: z.string().nullish(),
  source_url: z.string().nullish(),
  status: z.enum(['importing', 'current', 'review_required', 'failed']),
  tags: z.array(z.string()).optional(),
  title: z.string().nullish(),
  updated_at: z.string(),
})

export type KarakeepImport = z.infer<typeof karakeepImportSchema>

export const karakeepImportDetailSchema = z.object({
  accepted_markdown: z.string().nullish(),
  assets: z.array(karakeepAssetSchema).optional(),
  author: z.string().nullish(),
  bookmark_id: z.string(),
  created_at: z.string(),
  current_revision_id: z.string().nullish(),
  document_id: z.string().nullable(),
  document_title: z.string().nullish(),
  import_id: z.string(),
  last_attempt_at: z.string(),
  last_error: z.string().nullable(),
  last_success_at: z.string().nullable(),
  pending_markdown: z.string().nullish(),
  source_created_at: z.string().nullish(),
  source_modified_at: z.string().nullish(),
  source_url: z.string().nullish(),
  status: z.enum(['importing', 'current', 'review_required', 'failed']),
  tags: z.array(z.string()).optional(),
  title: z.string().nullish(),
  updated_at: z.string(),
  working_copy: z.string().nullish(),
})

export type KarakeepImportDetail = z.infer<typeof karakeepImportDetailSchema>

export const mcpSettingsSchema = z.object({
  enabled: z.boolean(),
})

export type McpSettings = z.infer<typeof mcpSettingsSchema>

export const memoryChangeSchema = z.object({
  action: z.enum(['save', 'suggest', 'accept', 'forget']).optional().default('save'),
  content: z.string().max(2000).optional().default(''),
  expected_version: z.int().gte(0),
  memory_id: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-zA-Z0-9_-]+$/),
  project_id: z.string().min(1).max(200).nullish(),
  source_item_id: z.string().min(1).max(200).nullish(),
  source_thread_id: z.string().min(1).max(200).nullish(),
})

export type MemoryChange = z.infer<typeof memoryChangeSchema>

export const memoryEntrySchema = z.object({
  content: z.string().max(2000),
  kind: z.literal('fact').optional().default('fact'),
  memory_id: z.string(),
  project_id: z.string().nullish(),
  source_item_id: z.string().nullish(),
  source_thread_id: z.string().nullish(),
  state: z.enum(['active', 'suggested', 'forgotten']),
  version: z.int().gte(1),
})

export type MemoryEntry = z.infer<typeof memoryEntrySchema>

export const memoryPageSchema = z.object({
  entries: z.array(memoryEntrySchema).max(20),
  has_more: z.boolean().optional().default(false),
})

export type MemoryPage = z.infer<typeof memoryPageSchema>

export const moveFolderSchema = z.object({
  path: z.string(),
})

export type MoveFolder = z.infer<typeof moveFolderSchema>

export const operationEventSchema = z.object({
  action: z.string(),
  actor_display_name: z.string(),
  actor_id: z.string(),
  actor_kind: z.string(),
  created_at: z.string(),
  details: z.record(z.string(), z.unknown()),
  error_code: z.string().nullable(),
  event_id: z.string(),
  operation_id: z.string(),
  outcome: z.enum(['accepted', 'denied', 'conflict', 'failed']),
  path: z.string().nullable(),
  resource_id: z.string().nullable(),
  resource_type: z.string(),
  revision_id: z.string().nullable(),
  token_id: z.string().nullable(),
  token_label: z.string().nullable(),
})

export type OperationEvent = z.infer<typeof operationEventSchema>

export const organizationCreateFolderSchema = z.object({
  category: z.string().max(120).nullish(),
  kind: z.literal('create_folder'),
  path: z.string().min(1).max(500),
  tag_ids: z.array(z.string()).max(50).optional(),
})

export type OrganizationCreateFolder = z.infer<typeof organizationCreateFolderSchema>

export const organizationCreateTagSchema = z.object({
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional()
    .default('#527ea3'),
  kind: z.literal('create_tag'),
  name: z.string().min(1).max(60),
})

export type OrganizationCreateTag = z.infer<typeof organizationCreateTagSchema>

export const organizationDuplicateDocumentSchema = z.object({
  destination_path: z.string().max(500).nullish(),
  document_id: z.string().min(1).max(200),
  expected_revision_id: z.string().min(1).max(200),
  kind: z.literal('duplicate_document'),
  title: z.string().min(1).max(240).nullish(),
})

export type OrganizationDuplicateDocument = z.infer<typeof organizationDuplicateDocumentSchema>

export const organizationMaterializeDocumentSchema = z.object({
  destination_path: z.string().min(1).max(500),
  document_id: z.string().min(1).max(200),
  expected_revision_id: z.string().min(1).max(200),
  kind: z.literal('materialize_document'),
})

export type OrganizationMaterializeDocument = z.infer<typeof organizationMaterializeDocumentSchema>

export const organizationMoveDocumentSchema = z.object({
  destination_path: z.string().min(1).max(500),
  document_id: z.string().min(1).max(200),
  expected_revision_id: z.string().min(1).max(200),
  expected_source_path: z.string().min(1).max(500),
  kind: z.literal('move_document'),
})

export type OrganizationMoveDocument = z.infer<typeof organizationMoveDocumentSchema>

export const organizationMoveFolderSchema = z.object({
  destination_path: z.string().min(1).max(500),
  expected_descendant_documents: z.int().gte(0).lte(100000),
  expected_source_path: z.string().min(1).max(500),
  folder_id: z.string().min(1).max(200),
  kind: z.literal('move_folder'),
})

export type OrganizationMoveFolder = z.infer<typeof organizationMoveFolderSchema>

export const organizationPlanItemResultSchema = z.object({
  index: z.int().gte(0),
  kind: z.string(),
  message: z.string(),
  operation_key: z.string().nullish(),
  path: z.string().nullish(),
  resource_id: z.string().nullish(),
  resource_type: z.enum(['document', 'folder', 'tag']),
  status: z.enum(['completed', 'skipped', 'conflicted', 'failed']),
})

export type OrganizationPlanItemResult = z.infer<typeof organizationPlanItemResultSchema>

export const organizationPlanResultSchema = z.object({
  argument_digest: z.string().regex(/^[a-f0-9]{64}$/),
  completed: z.int().gte(0),
  conflicted: z.int().gte(0),
  failed: z.int().gte(0),
  items: z.array(organizationPlanItemResultSchema).max(100),
  skipped: z.int().gte(0),
  status: z.enum(['completed', 'partial', 'failed']),
})

export type OrganizationPlanResult = z.infer<typeof organizationPlanResultSchema>

export const organizationRestoreDocumentSchema = z.object({
  document_id: z.string().min(1).max(200),
  expected_revision_id: z.string().min(1).max(200),
  kind: z.literal('restore_document'),
  revision_id: z.string().min(1).max(200),
})

export type OrganizationRestoreDocument = z.infer<typeof organizationRestoreDocumentSchema>

export const organizationTagSnapshotSchema = z.object({
  color: z.string(),
  kind: z.literal('tag').optional().default('tag'),
  name: z.string(),
  tag_id: z.string(),
})

export type OrganizationTagSnapshot = z.infer<typeof organizationTagSnapshotSchema>

export const organizationTrashDocumentSchema = z.object({
  document_id: z.string().min(1).max(200),
  expected_revision_id: z.string().min(1).max(200),
  expected_source_path: z.string().min(1).max(500),
  kind: z.literal('trash_document'),
})

export type OrganizationTrashDocument = z.infer<typeof organizationTrashDocumentSchema>

export const organizationUpdateDocumentMetadataSchema = z.object({
  category: z.string().max(120).nullish(),
  document_id: z.string().min(1).max(200),
  expected_category: z.string().max(120).nullish(),
  expected_metadata_version: z.int().gte(0),
  expected_tag_ids: z.array(z.string()).max(50).optional(),
  kind: z.literal('update_document_metadata'),
  tag_ids: z.array(z.string()).max(50).optional(),
})

export type OrganizationUpdateDocumentMetadata = z.infer<typeof organizationUpdateDocumentMetadataSchema>

export const organizationUpdateFolderMetadataSchema = z.object({
  category: z.string().max(120).nullish(),
  expected_category: z.string().max(120).nullish(),
  expected_metadata_version: z.int().gte(0),
  expected_tag_ids: z.array(z.string()).max(50).optional(),
  folder_id: z.string().min(1).max(200),
  kind: z.literal('update_folder_metadata'),
  tag_ids: z.array(z.string()).max(50).optional(),
})

export type OrganizationUpdateFolderMetadata = z.infer<typeof organizationUpdateFolderMetadataSchema>

export const applyOrganizationPlanSchema = z.object({
  operations: z
    .array(
      z.union([
        organizationCreateFolderSchema,
        organizationMoveDocumentSchema,
        organizationMaterializeDocumentSchema,
        organizationTrashDocumentSchema,
        organizationMoveFolderSchema,
        organizationUpdateDocumentMetadataSchema,
        organizationUpdateFolderMetadataSchema,
        organizationRestoreDocumentSchema,
        organizationDuplicateDocumentSchema,
        organizationCreateTagSchema,
      ]),
    )
    .min(1)
    .max(100),
})

export type ApplyOrganizationPlan = z.infer<typeof applyOrganizationPlanSchema>

export const pathMutationSchema = z.object({
  expected_revision_id: z.string().nullish(),
  path: z.string(),
  summary: z.string().max(500).nullish(),
})

export type PathMutation = z.infer<typeof pathMutationSchema>

export const pdfPageSchema = z.object({
  document_id: z.string(),
  page_number: z.int(),
  text: z.string(),
})

export type PdfPage = z.infer<typeof pdfPageSchema>

export const pdfRectSchema = z.object({
  height: z.number().gt(0).lte(1),
  width: z.number().gt(0).lte(1),
  x: z.number().gte(0).lte(1),
  y: z.number().gte(0).lte(1),
})

export type PdfRect = z.infer<typeof pdfRectSchema>

export const annotationSchema = z.object({
  annotation_id: z.string(),
  annotation_type: z.enum([
    'text_highlight',
    'area_highlight',
    'comment',
    'page_note',
    'bookmark',
    'citation_marker',
  ]),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional()
    .default('#f0c75e'),
  created_at: z.string(),
  created_by: z.string(),
  created_by_name: z.string(),
  deleted: z.boolean(),
  document_id: z.string(),
  geometry: z.array(pdfRectSchema).max(100).optional(),
  note: z.string().max(20000).nullish(),
  page_number: z.int(),
  selected_text: z.string().max(20000).nullish(),
  tags: z.array(z.string()).max(50).optional(),
  updated_at: z.string(),
  updated_by: z.string(),
  updated_by_name: z.string(),
  version: z.int(),
})

export type Annotation = z.infer<typeof annotationSchema>

export const annotationSnapshotSchema = z.object({
  annotation_id: z.string(),
  annotation_type: z.enum([
    'text_highlight',
    'area_highlight',
    'comment',
    'page_note',
    'bookmark',
    'citation_marker',
  ]),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional()
    .default('#f0c75e'),
  deleted: z.boolean(),
  document_id: z.string(),
  geometry: z.array(pdfRectSchema).max(100).optional(),
  note: z.string().max(20000).nullish(),
  page_number: z.int(),
  selected_text: z.string().max(20000).nullish(),
  tags: z.array(z.string()).max(50).optional(),
  version: z.int(),
})

export type AnnotationSnapshot = z.infer<typeof annotationSnapshotSchema>

export const annotationEventSchema = z.object({
  actor_display_name: z.string(),
  actor_id: z.string(),
  actor_kind: z.string(),
  annotation_id: z.string(),
  created_at: z.string(),
  document_id: z.string(),
  event_id: z.string(),
  operation: z.enum(['create', 'update', 'delete']),
  snapshot: annotationSnapshotSchema,
  version: z.int(),
})

export type AnnotationEvent = z.infer<typeof annotationEventSchema>

export const createAnnotationSchema = z.object({
  annotation_type: z.enum([
    'text_highlight',
    'area_highlight',
    'comment',
    'page_note',
    'bookmark',
    'citation_marker',
  ]),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional()
    .default('#f0c75e'),
  geometry: z.array(pdfRectSchema).max(100).optional(),
  note: z.string().max(20000).nullish(),
  page_number: z.int().gte(1),
  selected_text: z.string().max(20000).nullish(),
  tags: z.array(z.string()).max(50).optional(),
})

export type CreateAnnotation = z.infer<typeof createAnnotationSchema>

export const pdfSearchResultSchema = z.object({
  document_id: z.string(),
  page_number: z.int(),
  snippet: z.string(),
  text: z.string(),
})

export type PdfSearchResult = z.infer<typeof pdfSearchResultSchema>

export const profileEntrySchema = z.object({
  content: z.string().max(4000).optional().default(''),
  project_id: z.string().nullish(),
  version: z.int().gte(0).optional().default(0),
})

export type ProfileEntry = z.infer<typeof profileEntrySchema>

export const profileContextSchema = z.object({
  entries: z.array(profileEntrySchema).max(2),
  instructions_override: z.string().max(2000).optional().default(''),
  memories: z.array(memoryEntrySchema).max(20).optional(),
  project_id: z.string().nullish(),
})

export type ProfileContext = z.infer<typeof profileContextSchema>

export const projectAnnotationItemSchema = z.object({
  annotation_id: z.string(),
  annotation_type: z.string(),
  created_at: z.string(),
  document_id: z.string(),
  note: z.string().nullish(),
  page_number: z.int(),
  project_id: z.string(),
  selected_text: z.string().nullish(),
})

export type ProjectAnnotationItem = z.infer<typeof projectAnnotationItemSchema>

export const projectBriefingSchema = z.object({
  as_of: z.string(),
  changes: z.array(briefingChangeSchema),
  project_id: z.string(),
  since: z.string().nullable(),
  truncated: z.boolean().optional().default(false),
})

export type ProjectBriefing = z.infer<typeof projectBriefingSchema>

export const projectDocumentItemSchema = z.object({
  content_type: z.string(),
  created_at: z.string(),
  current_revision_id: z.string().nullish(),
  document_id: z.string(),
  document_path: z.string().nullable(),
  document_title: z.string(),
  excerpt: z.string().optional().default(''),
  notes: z.string().nullish(),
  pinned_page: z.int().nullish(),
  project_id: z.string(),
  role: z.enum(['source', 'draft', 'output', 'note', 'decision']),
  source_revision_id: z.string().nullish(),
  source_updated: z.boolean().optional().default(false),
  superseded_by_document_id: z.string().nullish(),
  superseded_by_title: z.string().nullish(),
  updated_at: z.string(),
})

export type ProjectDocumentItem = z.infer<typeof projectDocumentItemSchema>

export const projectSummarySchema = z.object({
  active_document_id: z.string().nullish(),
  active_thread_id: z.string().nullish(),
  annotation_count: z.int().optional().default(0),
  brief_document_id: z.string().nullish(),
  brief_document_title: z.string().nullish(),
  created_at: z.string(),
  created_by: z.string(),
  description: z.string().nullish(),
  document_count: z.int().optional().default(0),
  last_worked_at: z.string().nullish(),
  name: z.string(),
  project_id: z.string(),
  thread_count: z.int().optional().default(0),
  updated_at: z.string(),
  version: z.int().optional().default(1),
})

export type ProjectSummary = z.infer<typeof projectSummarySchema>

export const projectThreadItemSchema = z.object({
  created_at: z.string(),
  project_id: z.string(),
  thread_id: z.string(),
  title: z.string().nullish(),
})

export type ProjectThreadItem = z.infer<typeof projectThreadItemSchema>

export const projectDetailSchema = z.object({
  active_document_id: z.string().nullish(),
  active_thread_id: z.string().nullish(),
  annotation_count: z.int().optional().default(0),
  annotations: z.array(projectAnnotationItemSchema).optional(),
  brief_document_id: z.string().nullish(),
  brief_document_title: z.string().nullish(),
  created_at: z.string(),
  created_by: z.string(),
  description: z.string().nullish(),
  document_count: z.int().optional().default(0),
  documents: z.array(projectDocumentItemSchema).optional(),
  last_worked_at: z.string().nullish(),
  name: z.string(),
  project_id: z.string(),
  thread_count: z.int().optional().default(0),
  threads: z.array(projectThreadItemSchema).optional(),
  updated_at: z.string(),
  version: z.int().optional().default(1),
  workbench_state_json: z.string().max(200000).nullish(),
})

export type ProjectDetail = z.infer<typeof projectDetailSchema>

export const providerConnectionSchema = z.object({
  base_url: z.string(),
  connection_id: z.string(),
  credential_env: z.string().nullable(),
  credential_present: z.boolean(),
  enabled: z.boolean(),
  last_checked_at: z.string().nullable(),
  last_error: z.string().nullable(),
  name: z.string(),
  preset: z.string().nullable(),
  protocol: z.enum(['openai_responses', 'openai_chat_completions']),
  status: z.enum(['disabled', 'missing_credential', 'ready', 'unreachable', 'incompatible']),
  version: z.int(),
})

export type ProviderConnection = z.infer<typeof providerConnectionSchema>

export const providerConnectionTestSchema = z.object({
  connection: providerConnectionSchema,
  discovered_models: z.int(),
  message: z.string(),
})

export type ProviderConnectionTest = z.infer<typeof providerConnectionTestSchema>

export const publicationRevisionSchema = z.object({
  exposed_at: z.string(),
  exposed_by: z.string(),
  publication_id: z.string(),
  revision_id: z.string(),
})

export type PublicationRevision = z.infer<typeof publicationRevisionSchema>

export const publishedEvidenceItemSchema = z.object({
  claim: z.string().nullish(),
  id: z.string(),
  note: z.string().nullish(),
  page_number: z.int().nullish(),
  pinned_revision_id: z.string().nullish(),
  selected_text: z.string(),
  source_document_id: z.string().nullish(),
  source_is_public: z.boolean().optional().default(false),
  source_slug: z.string().nullish(),
  source_title: z.string(),
})

export type PublishedEvidenceItem = z.infer<typeof publishedEvidenceItemSchema>

export const createPublicationSchema = z.object({
  access_policy: z.enum(['private', 'public', 'unlisted']).optional().default('private'),
  app_manifest: appManifestReferenceSchema.nullish(),
  document_id: z.string(),
  evidence: z.array(publishedEvidenceItemSchema).nullish(),
  revision_id: z.string().nullish(),
  slug: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/),
})

export type CreatePublication = z.infer<typeof createPublicationSchema>

export const issuedPublicationSchema = z.object({
  access_policy: z.enum(['private', 'public', 'unlisted']),
  active: z.boolean(),
  app_manifest: appManifestReferenceSchema.nullish(),
  created_at: z.string(),
  created_by: z.string(),
  document_id: z.string(),
  document_path: z.string().nullable(),
  document_revision_id: z.string(),
  document_title: z.string(),
  evidence: z.array(publishedEvidenceItemSchema).optional(),
  has_active_token: z.boolean(),
  publication_id: z.string(),
  revision_id: z.string(),
  slug: z.string(),
  token: z.string().nullish(),
  updated_at: z.string(),
  updated_by: z.string(),
  url: z.string(),
  version: z.int(),
})

export type IssuedPublication = z.infer<typeof issuedPublicationSchema>

export const publicationSchema = z.object({
  access_policy: z.enum(['private', 'public', 'unlisted']),
  active: z.boolean(),
  app_manifest: appManifestReferenceSchema.nullish(),
  created_at: z.string(),
  created_by: z.string(),
  document_id: z.string(),
  document_path: z.string().nullable(),
  document_revision_id: z.string(),
  document_title: z.string(),
  evidence: z.array(publishedEvidenceItemSchema).optional(),
  has_active_token: z.boolean(),
  publication_id: z.string(),
  revision_id: z.string(),
  slug: z.string(),
  updated_at: z.string(),
  updated_by: z.string(),
  url: z.string(),
  version: z.int(),
})

export type Publication = z.infer<typeof publicationSchema>

export const reconciliationConflictSchema = z.object({
  actual_hash: z.string().nullable(),
  candidate_path: z.string().nullable(),
  conflict_id: z.string(),
  conflict_type: z.string(),
  created_at: z.string(),
  document_id: z.string().nullable(),
  expected_hash: z.string().nullable(),
  path: z.string(),
  resolved_at: z.string().nullable(),
  status: z.string(),
})

export type ReconciliationConflict = z.infer<typeof reconciliationConflictSchema>

export const reconciliationReportSchema = z.object({
  conflicts: z.array(reconciliationConflictSchema),
  repaired_document_ids: z.array(z.string()),
})

export type ReconciliationReport = z.infer<typeof reconciliationReportSchema>

export const refreshProposalSchema = z.object({
  feedback: z.string().min(1).max(4000),
  reviewed_content: z.string().max(200000),
})

export type RefreshProposal = z.infer<typeof refreshProposalSchema>

export const registerSkillRequestSchema = z.object({
  document_id: z.string().min(1).max(200),
  project_id: z.string().min(1).max(200).nullish(),
})

export type RegisterSkillRequest = z.infer<typeof registerSkillRequestSchema>

export const reindexPathSchema = z.object({
  path: z.string(),
})

export type ReindexPath = z.infer<typeof reindexPathSchema>

export const resolveDocumentCommentRequestSchema = z.object({
  expected_version: z.int().gte(1),
  resolved: z.boolean().optional().default(true),
})

export type ResolveDocumentCommentRequest = z.infer<typeof resolveDocumentCommentRequestSchema>

export const restoreDocumentSchema = z.object({
  expected_revision_id: z.string().nullish(),
  revision_id: z.string(),
  summary: z.string().max(500).nullish(),
})

export type RestoreDocument = z.infer<typeof restoreDocumentSchema>

export const reviewCitationSchema = z.object({
  document_id: z.string().min(1).max(200),
  page_number: z.int().gte(1).nullish(),
  revision_id: z.string().min(1).max(200),
  snippet: z.string().min(1).max(2000),
})

export type ReviewCitation = z.infer<typeof reviewCitationSchema>

export const findingSchema = z.object({
  citations: z.array(reviewCitationSchema).max(10).optional(),
  explanation: z.string().min(1).max(2000),
  kind: z.enum(['weak_claim', 'counterexample', 'missing_experiment']),
  missing_evidence: z.string().max(2000).nullish(),
})

export type Finding = z.infer<typeof findingSchema>

export const reviewResultSchema = z.object({
  findings: z.array(findingSchema).max(20).optional(),
  proposed_content: z.string().max(200000).nullish(),
  rationale: z.string().max(1000).optional().default(''),
})

export type ReviewResult = z.infer<typeof reviewResultSchema>

export const revisionSchema = z.object({
  actor_display_name: z.string().nullish(),
  actor_id: z.string(),
  actor_kind: z.string().nullish(),
  content: z.string(),
  content_hash: z.string(),
  created_at: z.string(),
  document_id: z.string(),
  operation: z.string(),
  operation_id: z.string().nullish(),
  parent_revision_id: z.string().nullable(),
  revision_id: z.string(),
  size_bytes: z.int(),
  summary: z.string().nullable(),
})

export type Revision = z.infer<typeof revisionSchema>

export const revisionDiffSchema = z.object({
  additions: z.int(),
  deletions: z.int(),
  document_id: z.string(),
  from_revision_id: z.string(),
  to_revision_id: z.string(),
  unified_diff: z.string(),
})

export type RevisionDiff = z.infer<typeof revisionDiffSchema>

export const revisionSummarySchema = z.object({
  actor_display_name: z.string().nullish(),
  actor_id: z.string(),
  actor_kind: z.string().nullish(),
  content_hash: z.string(),
  created_at: z.string(),
  document_id: z.string(),
  operation: z.string(),
  operation_id: z.string().nullish(),
  parent_revision_id: z.string().nullable(),
  revision_id: z.string(),
  size_bytes: z.int(),
  summary: z.string().nullable(),
})

export type RevisionSummary = z.infer<typeof revisionSummarySchema>

export const revisionPageSchema = z.object({
  items: z.array(revisionSummarySchema),
  next_cursor: z.string().nullish(),
})

export type RevisionPage = z.infer<typeof revisionPageSchema>

export const searchFiltersSchema = z.object({
  content_type: z.enum(['text/markdown', 'text/html', 'text/csv', 'application/pdf']).nullish(),
  query: z.string().max(500).optional().default(''),
  sort: z.enum(['relevance', 'updated', 'title', 'path']).optional().default('relevance'),
  tag_id: z.string().max(200).nullish(),
})

export type SearchFilters = z.infer<typeof searchFiltersSchema>

export const saveViewSchema = z.object({
  filters: searchFiltersSchema,
  name: z.string().min(1).max(120),
})

export type SaveView = z.infer<typeof saveViewSchema>

export const savedViewSchema = z.object({
  created_at: z.string(),
  created_by: z.string(),
  filters: searchFiltersSchema,
  name: z.string(),
  updated_at: z.string(),
  view_id: z.string(),
})

export type SavedView = z.infer<typeof savedViewSchema>

export const searchMatchSchema = z.object({
  annotation_id: z.string().nullish(),
  exact: z.string().nullish(),
  heading: z.string().nullish(),
  line: z.int().nullish(),
  page_number: z.int().nullish(),
  snippet: z.string(),
  source: z.enum(['content', 'pdf_page', 'annotation', 'title', 'path', 'metadata']),
})

export type SearchMatch = z.infer<typeof searchMatchSchema>

export const skillSummarySchema = z.object({
  current_revision_id: z.string(),
  description: z.string(),
  diagnostics: z.array(z.string()).optional(),
  document_id: z.string(),
  has_scripts: z.boolean().optional().default(false),
  name: z.string(),
  origin: z.enum(['project', 'personal']),
  project_id: z.string().nullish(),
  skill_id: z.string(),
  valid: z.boolean().optional().default(true),
})

export type SkillSummary = z.infer<typeof skillSummarySchema>

export const sourceSchema = z.object({
  content: z.string(),
  document_id: z.string(),
  page_number: z.int().nullish(),
  revision_id: z.string(),
  title: z.string(),
  truncated: z.boolean().optional().default(false),
})

export type Source = z.infer<typeof sourceSchema>

export const assignmentSchema = z.object({
  actor_id: z.string(),
  artifact_ids: z.array(z.string()).optional(),
  assignment_id: z.string(),
  attempt_started_at: z.string().nullish(),
  child_assignments: z.array(z.string()).optional(),
  consumed_budget_cents: z.int().optional().default(0),
  consumed_input: z.int().optional().default(0),
  created_at: z.string(),
  current_finding: z.string().nullish(),
  document_ids: z.array(z.string()),
  elapsed_seconds: z.number().optional().default(0),
  error: z.string().nullish(),
  input_tokens: z.int().optional().default(0),
  instructions: z.string(),
  max_budget_cents: z.int().nullish(),
  max_seconds: z.int(),
  max_steps: z.int(),
  needs_judgment: z.string().nullish(),
  output_tokens: z.int().optional().default(0),
  parent_assignment_id: z.string().nullish(),
  produced_artifacts: z.array(z.string()).optional(),
  project_id: z.string().nullable(),
  proposal_ids: z.array(z.string()).optional(),
  refresh_proposal_id: z.string().nullish(),
  result: reviewResultSchema.nullish(),
  resume_after_restart: z.boolean(),
  reviewed_content: z.string().nullish(),
  run_id: z.string().nullish(),
  sources: z.array(sourceSchema).optional(),
  status: z.enum(['queued', 'running', 'paused', 'stopped', 'completed', 'failed', 'exhausted']),
  steps: z.int().optional().default(0),
  target_revision_id: z.string().nullish(),
  thread_id: z.string(),
  token_id: z.string().nullish(),
  updated_at: z.string(),
  usage_reported_to_parent: assignmentUsageSchema.nullish(),
  working_on: z.string().nullish(),
})

export type Assignment = z.infer<typeof assignmentSchema>

export const tagSchema = z.object({
  color: z.string(),
  created_at: z.string(),
  name: z.string(),
  tag_id: z.string(),
})

export type Tag = z.infer<typeof tagSchema>

export const documentSchema = z.object({
  category: z.string().nullable(),
  content: z.string(),
  content_hash: z.string(),
  content_type: z.enum(['text/markdown', 'text/html', 'text/csv', 'application/pdf']),
  created_at: z.string(),
  created_by: z.string(),
  current_revision_id: z.string(),
  deleted: z.boolean(),
  document_id: z.string(),
  file_hash: z.string().nullable(),
  materialization_state: z.enum(['none', 'pending', 'clean', 'conflict']),
  metadata_version: z.int(),
  path: z.string().nullable(),
  pdf_extraction_error: z.string().nullish(),
  pdf_extraction_status: z.enum(['pending', 'processing', 'ready', 'failed']).nullish(),
  pdf_page_count: z.int().nullish(),
  revision_summary: z.string().nullable(),
  search_matches: z.array(searchMatchSchema).nullish(),
  search_snippet: z.string().nullish(),
  size_bytes: z.int(),
  supersedes_document_id: z.string().nullish(),
  tags: z.array(tagSchema).optional(),
  title: z.string(),
  trust_level: z.enum(['untrusted', 'trusted_interactive']),
  trust_version: z.int(),
  updated_at: z.string(),
  updated_by: z.string(),
  updated_by_name: z.string(),
})

export type Document = z.infer<typeof documentSchema>

export const documentSummarySchema = z.object({
  category: z.string().nullable(),
  content_hash: z.string(),
  content_type: z.enum(['text/markdown', 'text/html', 'text/csv', 'application/pdf']),
  created_at: z.string(),
  created_by: z.string(),
  current_revision_id: z.string(),
  deleted: z.boolean(),
  document_id: z.string(),
  file_hash: z.string().nullable(),
  materialization_state: z.enum(['none', 'pending', 'clean', 'conflict']),
  metadata_version: z.int(),
  path: z.string().nullable(),
  pdf_extraction_error: z.string().nullish(),
  pdf_extraction_status: z.enum(['pending', 'processing', 'ready', 'failed']).nullish(),
  pdf_page_count: z.int().nullish(),
  revision_summary: z.string().nullable(),
  search_matches: z.array(searchMatchSchema).nullish(),
  search_snippet: z.string().nullish(),
  size_bytes: z.int(),
  supersedes_document_id: z.string().nullish(),
  tags: z.array(tagSchema).optional(),
  title: z.string(),
  trust_level: z.enum(['untrusted', 'trusted_interactive']),
  trust_version: z.int(),
  updated_at: z.string(),
  updated_by: z.string(),
  updated_by_name: z.string(),
})

export type DocumentSummary = z.infer<typeof documentSummarySchema>

export const folderSchema = z.object({
  category: z.string().nullable(),
  created_at: z.string(),
  document_count: z.int().optional().default(0),
  folder_id: z.string(),
  metadata_version: z.int(),
  name: z.string(),
  path: z.string(),
  tags: z.array(tagSchema).optional(),
  updated_at: z.string(),
})

export type Folder = z.infer<typeof folderSchema>

export const organizationDocumentSnapshotSchema = z.object({
  category: z.string().nullable(),
  content_type: z.enum(['text/markdown', 'text/html', 'text/csv', 'application/pdf']),
  current_revision_id: z.string(),
  deleted: z.boolean(),
  document_id: z.string(),
  kind: z.literal('document').optional().default('document'),
  metadata_version: z.int(),
  path: z.string().nullable(),
  tags: z.array(tagSchema),
  title: z.string(),
})

export type OrganizationDocumentSnapshot = z.infer<typeof organizationDocumentSnapshotSchema>

export const organizationFolderSnapshotSchema = z.object({
  category: z.string().nullable(),
  descendant_document_count: z.int().gte(0),
  folder_id: z.string(),
  kind: z.literal('folder').optional().default('folder'),
  metadata_version: z.int(),
  path: z.string(),
  tags: z.array(tagSchema),
})

export type OrganizationFolderSnapshot = z.infer<typeof organizationFolderSnapshotSchema>

export const organizationSnapshotPageSchema = z.object({
  items: z
    .array(
      z.union([
        organizationDocumentSnapshotSchema,
        organizationFolderSnapshotSchema,
        organizationTagSnapshotSchema,
      ]),
    )
    .max(100),
  limit: z.int().gte(1).lte(100),
  next_offset: z.int().gte(0).nullish(),
  offset: z.int().gte(0),
})

export type OrganizationSnapshotPage = z.infer<typeof organizationSnapshotPageSchema>

export const taskCorrectionSchema = z.object({
  expected_version: z.int().gte(0),
  key: z.string().min(1).max(60),
  text: z.string().max(600),
  thread_id: z.string().min(1).max(200),
})

export type TaskCorrection = z.infer<typeof taskCorrectionSchema>

export const taskNoteSchema = z.object({
  corrected: z.boolean().optional().default(false),
  key: z
    .string()
    .min(1)
    .max(60)
    .regex(/^[a-zA-Z0-9_-]+$/),
  kind: z.enum(['objective', 'constraint', 'assumption', 'question', 'decision', 'artifact']),
  source_item_ids: z.array(z.string().min(1).max(200)).min(1).max(4),
  text: z.string().min(1).max(600),
})

export type TaskNote = z.infer<typeof taskNoteSchema>

export const taskStateSchema = z.object({
  coverage_incomplete: z.boolean().optional().default(false),
  dismissed_keys: z.array(z.string()).max(12).optional(),
  effects: z.array(z.record(z.string(), z.string())).optional(),
  history_generation: z.int().optional().default(0),
  notes: z.array(taskNoteSchema).max(12),
  run_status: z.string().nullish(),
  source_hashes: z.record(z.string(), z.string()).optional(),
  stale: z.boolean().optional().default(false),
  thread_id: z.string(),
  through_item_id: z.string().nullish(),
  version: z.int().optional().default(0),
})

export type TaskState = z.infer<typeof taskStateSchema>

export const tokenScopeSchema = z.object({
  capability: capabilitySchema,
  path_prefix: z.string().nullish(),
})

export type TokenScope = z.infer<typeof tokenScopeSchema>

export const agentTokenSchema = z.object({
  actor_display_name: z.string(),
  actor_id: z.string(),
  created_at: z.string(),
  expires_at: z.string().nullable(),
  label: z.string(),
  last_used_at: z.string().nullable(),
  recent_denied_count: z.int().optional().default(0),
  revoked_at: z.string().nullable(),
  rotated_from_token_id: z.string().nullable(),
  scopes: z.array(tokenScopeSchema),
  token_id: z.string(),
  version: z.int(),
})

export type AgentToken = z.infer<typeof agentTokenSchema>

export const createAgentTokenSchema = z.object({
  actor_id: z.string().regex(/^agent:[a-z0-9][a-z0-9._-]{1,63}$/),
  display_name: z.string().min(1).max(120),
  expires_at: z.string().nullish(),
  label: z.string().min(1).max(120),
  scopes: z.array(tokenScopeSchema).min(1).max(50),
})

export type CreateAgentToken = z.infer<typeof createAgentTokenSchema>

export const issuedAgentTokenSchema = z.object({
  actor_display_name: z.string(),
  actor_id: z.string(),
  created_at: z.string(),
  expires_at: z.string().nullable(),
  label: z.string(),
  last_used_at: z.string().nullable(),
  recent_denied_count: z.int().optional().default(0),
  revoked_at: z.string().nullable(),
  rotated_from_token_id: z.string().nullable(),
  scopes: z.array(tokenScopeSchema),
  token: z.string(),
  token_id: z.string(),
  version: z.int(),
})

export type IssuedAgentToken = z.infer<typeof issuedAgentTokenSchema>

export const trustedPreviewGrantSchema = z.object({
  expires_at: z.string(),
  token: z.string(),
  url: z.string(),
})

export type TrustedPreviewGrant = z.infer<typeof trustedPreviewGrantSchema>

export const publicationContentSchema = z.object({
  app_invocation_enabled: z.boolean().optional().default(false),
  asset_base_url: z.string(),
  content: z.string(),
  content_type: z.enum(['text/markdown', 'text/html', 'text/csv']),
  document_id: z.string(),
  evidence: z.array(publishedEvidenceItemSchema).optional(),
  interactive_preview: trustedPreviewGrantSchema.nullish(),
  is_latest: z.boolean(),
  javascript_enabled: z.boolean(),
  publication_id: z.string(),
  revision_id: z.string(),
  slug: z.string(),
  title: z.string(),
  trust_level: z.enum(['untrusted', 'trusted_interactive']),
})

export type PublicationContent = z.infer<typeof publicationContentSchema>

export const updateAgentTokenSchema = z.object({
  expected_version: z.int().gte(1),
  expires_at: z.string().nullish(),
  label: z.string().min(1).max(120),
  scopes: z.array(tokenScopeSchema).min(1).max(50),
})

export type UpdateAgentToken = z.infer<typeof updateAgentTokenSchema>

export const updateAnnotationSchema = z.object({
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional()
    .default('#f0c75e'),
  expected_version: z.int().gte(1),
  geometry: z.array(pdfRectSchema).max(100).optional(),
  note: z.string().max(20000).nullish(),
  selected_text: z.string().max(20000).nullish(),
  tags: z.array(z.string()).max(50).optional(),
})

export type UpdateAnnotation = z.infer<typeof updateAnnotationSchema>

export const updateChatAgentSettingsSchema = z.object({
  expected_version: z.int().gte(1),
  max_steps: z.int().gte(1).lte(200).nullish(),
  reasoning_effort: z.enum(['none', 'low', 'medium', 'high', 'xhigh', 'max']).nullish(),
  web_research: z.boolean().nullish(),
  workspace_agent: z.boolean(),
})

export type UpdateChatAgentSettings = z.infer<typeof updateChatAgentSettingsSchema>

export const updateDocumentSchema = z.object({
  content: z.string(),
  expected_revision_id: z.string().nullish(),
  summary: z.string().max(500).nullish(),
  title: z.string().min(1).max(240).nullish(),
})

export type UpdateDocument = z.infer<typeof updateDocumentSchema>

export const updateDocumentMetadataSchema = z.object({
  category: z.string().max(120).nullish(),
  expected_metadata_version: z.int().gte(0),
  tag_ids: z.array(z.string()).max(50).optional(),
})

export type UpdateDocumentMetadata = z.infer<typeof updateDocumentMetadataSchema>

export const updateDocumentTrustSchema = z.object({
  expected_trust_version: z.int().gte(0),
  trust_level: z.enum(['untrusted', 'trusted_interactive']),
})

export type UpdateDocumentTrust = z.infer<typeof updateDocumentTrustSchema>

export const updateFolderMetadataSchema = z.object({
  category: z.string().max(120).nullish(),
  expected_metadata_version: z.int().gte(0),
  tag_ids: z.array(z.string()).max(50).optional(),
})

export type UpdateFolderMetadata = z.infer<typeof updateFolderMetadataSchema>

export const updateHtmlJavascriptSettingsSchema = z.object({
  enabled: z.boolean(),
  expected_version: z.int().gte(1),
})

export type UpdateHtmlJavascriptSettings = z.infer<typeof updateHtmlJavascriptSettingsSchema>

export const updateProfileSchema = z.object({
  content: z.string().max(4000),
  expected_version: z.int().gte(0),
  project_id: z.string().min(1).max(200).nullish(),
})

export type UpdateProfile = z.infer<typeof updateProfileSchema>

export const updateProjectSchema = z.object({
  active_document_id: z.string().nullish(),
  active_thread_id: z.string().nullish(),
  brief_document_id: z.string().nullish(),
  description: z.string().max(2000).nullish(),
  expected_version: z.int().gte(1).nullish(),
  name: z.string().min(1).max(120).nullish(),
  workbench_state_json: z.string().max(200000).nullish(),
})

export type UpdateProject = z.infer<typeof updateProjectSchema>

export const updateProjectDocumentSchema = z.object({
  expected_version: z.int().gte(1).nullish(),
  notes: z.string().max(2000).nullish(),
  pinned_page: z.int().gte(1).nullish(),
  role: z.enum(['source', 'draft', 'output', 'note', 'decision']).nullish(),
  source_revision_id: z.string().nullish(),
})

export type UpdateProjectDocument = z.infer<typeof updateProjectDocumentSchema>

export const updateProviderConnectionSchema = z.object({
  base_url: z.string().min(8).max(500),
  credential_env: z.string().max(128).nullish(),
  enabled: z.boolean(),
  expected_version: z.int().gte(1),
  name: z.string().min(1).max(120),
  protocol: z.enum(['openai_responses', 'openai_chat_completions']),
})

export type UpdateProviderConnection = z.infer<typeof updateProviderConnectionSchema>

export const updatePublicationSchema = z.object({
  access_policy: z.enum(['private', 'public', 'unlisted']),
  app_manifest: appManifestReferenceSchema.nullish(),
  evidence: z.array(publishedEvidenceItemSchema).nullish(),
  expected_version: z.int().gte(0),
  revision_id: z.string().nullish(),
  slug: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/),
})

export type UpdatePublication = z.infer<typeof updatePublicationSchema>
