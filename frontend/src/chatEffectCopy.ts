import { z } from 'zod'
import {
  chatMemoryChangeSchema,
  chatProfileUpdateSchema,
  taskCorrectionPreviewSchema,
  type ChatEffect,
  type OrganizationOperation,
} from './api'

/** Enough of an ID to recognise it when its name is not known. */
export function shortId(value: string): string {
  return value.length > 12 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value
}

/** Names of the documents, projects, and tags a change can point at, by ID. */
export type ResourceNames = ReadonlyMap<string, string>
const noNames: ResourceNames = new Map()
const nameOf = (names: ResourceNames, id: string) => names.get(id) ?? shortId(id)

export function organizationOperationTitle(operation: OrganizationOperation, names = noNames) {
  if (operation.kind === 'create_folder') return `Create folder ${operation.path}`
  if (operation.kind === 'create_tag') return `Create tag "${operation.name}"`
  if (operation.kind === 'move_folder') return `Move folder ${operation.expected_source_path}`
  if (operation.kind === 'update_folder_metadata')
    return `Update details of folder ${nameOf(names, operation.folder_id)}`
  const document = nameOf(names, operation.document_id)
  if (operation.kind === 'materialize_document') return `Save draft ${document} to a file`
  if (operation.kind === 'move_document') return `Move document ${document}`
  if (operation.kind === 'trash_document') return `Move document ${document} to Trash`
  if (operation.kind === 'restore_document') return `Restore document ${document}`
  if (operation.kind === 'duplicate_document') return `Duplicate document ${document}`
  return `Update details of document ${document}`
}

export function organizationOperationDetail(operation: OrganizationOperation, names = noNames): string[] {
  const tags = (ids: string[]) => ids.map((id) => nameOf(names, id)).join(', ') || 'none'
  if (operation.kind === 'create_folder')
    return [
      ...(operation.category ? [`Category ${operation.category}`] : []),
      ...(operation.tag_ids.length ? [`Tags ${tags(operation.tag_ids)}`] : []),
    ]
  if (operation.kind === 'materialize_document') return [`To ${operation.destination_path}`]
  if (operation.kind === 'move_document')
    return [`From ${operation.expected_source_path} to ${operation.destination_path}`]
  if (operation.kind === 'trash_document') return [`From ${operation.expected_source_path}`]
  if (operation.kind === 'create_tag') return [`Color ${operation.color}`]
  if (operation.kind === 'restore_document') return [`Brings back version ${shortId(operation.revision_id)}`]
  if (operation.kind === 'duplicate_document')
    return [
      operation.destination_path ? `To ${operation.destination_path}` : 'To an unsaved draft',
      ...(operation.title ? [`Titled "${operation.title}"`] : []),
    ]
  if (operation.kind === 'move_folder')
    return [
      `From ${operation.expected_source_path} to ${operation.destination_path}`,
      `Moves ${operation.expected_descendant_documents} document${operation.expected_descendant_documents === 1 ? '' : 's'}`,
    ]
  return [
    `Category from ${operation.expected_category ?? 'none'} to ${operation.category ?? 'none'}`,
    `Tags from ${tags(operation.expected_tag_ids)} to ${tags(operation.tag_ids)}`,
  ]
}

const projectRoleSchema = z.enum(['source', 'draft', 'output', 'note', 'decision'])

export const projectChangeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('create_project'),
    name: z.string(),
    description: z.string().nullable().optional(),
    create_brief: z.boolean().optional().default(true),
  }),
  z.object({
    kind: z.literal('add_document'),
    project_id: z.string(),
    document_id: z.string(),
    role: projectRoleSchema.optional().default('source'),
    pinned_page: z.number().nullable().optional(),
    notes: z.string().nullable().optional(),
  }),
  z.object({
    kind: z.literal('remove_document'),
    project_id: z.string(),
    document_id: z.string(),
  }),
  z.object({
    kind: z.literal('update_details'),
    project_id: z.string(),
    expected_version: z.number().nullable().optional(),
    name: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    brief_document_id: z.string().nullable().optional(),
    active_document_id: z.string().nullable().optional(),
    active_thread_id: z.string().nullable().optional(),
  }),
  z.object({
    kind: z.literal('update_member'),
    project_id: z.string(),
    document_id: z.string(),
    role: projectRoleSchema.nullable().optional(),
    pinned_page: z.number().nullable().optional(),
    notes: z.string().nullable().optional(),
  }),
  z.object({
    kind: z.enum(['add_thread', 'remove_thread']),
    project_id: z.string(),
    thread_id: z.string(),
  }),
  z.object({
    kind: z.enum(['add_annotation', 'remove_annotation']),
    project_id: z.string(),
    annotation_id: z.string(),
  }),
])

export type ProjectChange = z.infer<typeof projectChangeSchema>

/** Read the project change out of a pending effect's preview; null when it is not one. */
export function parseProjectChange(preview: ChatEffect['preview']): ProjectChange | null {
  const parsed = z.object({ change: projectChangeSchema }).safeParse(preview)
  return parsed.success ? parsed.data.change : null
}

export function projectChangeTitle(change: ProjectChange, names = noNames) {
  const project = 'project_id' in change ? nameOf(names, change.project_id) : ''
  switch (change.kind) {
    case 'create_project':
      return `Create project "${change.name}"`
    case 'add_document':
      return `Add document ${nameOf(names, change.document_id)} to project ${project}`
    case 'remove_document':
      return `Remove document ${nameOf(names, change.document_id)} from project ${project}`
    case 'update_details':
      return `Update project ${project}`
    case 'update_member':
      return `Change document ${nameOf(names, change.document_id)} in project ${project}`
    case 'add_thread':
      return `Add chat ${shortId(change.thread_id)} to project ${project}`
    case 'remove_thread':
      return `Remove chat ${shortId(change.thread_id)} from project ${project}`
    case 'add_annotation':
      return `Add annotation ${shortId(change.annotation_id)} to project ${project}`
    case 'remove_annotation':
      return `Remove annotation ${shortId(change.annotation_id)} from project ${project}`
  }
}

const projectApproveLabel = {
  create_project: 'Create project',
  add_document: 'Add document',
  remove_document: 'Remove document',
  update_details: 'Update project',
  update_member: 'Change document',
  add_thread: 'Add chat',
  remove_thread: 'Remove chat',
  add_annotation: 'Add annotation',
  remove_annotation: 'Remove annotation',
} satisfies Record<ProjectChange['kind'], string>

export function projectChangeDetail(change: ProjectChange, names = noNames): string[] {
  switch (change.kind) {
    case 'create_project':
      return present([change.description, change.create_brief ? 'Includes a brief' : 'No brief'])
    case 'add_document':
    case 'update_member':
      return presentOrNoChange([
        change.role && `Role: ${change.role}`,
        change.pinned_page && `Page ${change.pinned_page}`,
        change.notes && `Note: ${change.notes}`,
      ])
    case 'remove_document':
      return ['The document itself is kept.']
    case 'update_details':
      return presentOrNoChange([
        change.name && `Name: ${change.name}`,
        change.description && `Purpose: ${change.description}`,
        change.brief_document_id && `Brief: ${nameOf(names, change.brief_document_id)}`,
        change.active_document_id && `Current document: ${nameOf(names, change.active_document_id)}`,
        change.active_thread_id && `Current chat: ${shortId(change.active_thread_id)}`,
      ])
    case 'remove_thread':
      return ['The chat itself is kept.']
    case 'remove_annotation':
      return ['The annotation itself is kept.']
    case 'add_thread':
    case 'add_annotation':
      return []
  }
}

function present(facts: Array<string | number | boolean | null | undefined>): string[] {
  return facts.filter(Boolean).map(String)
}

function presentOrNoChange(facts: Parameters<typeof present>[0]): string[] {
  const shown = present(facts)
  return shown.length > 0 ? shown : ['No change']
}

export const accessLabel = {
  private: 'Only me',
  unlisted: 'Anyone with the link',
  public: 'Public',
} as const

const publicationChangeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('unpublish'),
    publication_id: z.string(),
    expected_version: z.number(),
  }),
  z.object({
    kind: z.literal('update'),
    publication_id: z.string(),
    expected_version: z.number(),
    slug: z.string().nullable().optional(),
    access_policy: z.enum(['private', 'unlisted', 'public']).nullable().optional(),
    revision_id: z.string().nullable().optional(),
  }),
])

const annotationChangeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('create'),
    document_id: z.string(),
    page_number: z.number(),
    annotation_type: z.enum(['comment', 'page_note', 'bookmark', 'citation_marker']),
    note: z.string().nullable().optional(),
  }),
  z.object({
    kind: z.literal('update'),
    annotation_id: z.string(),
    expected_version: z.number(),
    note: z.string().nullable().optional(),
    tags: z.array(z.string()).nullable().optional(),
    color: z.string().nullable().optional(),
  }),
  z.object({
    kind: z.literal('delete'),
    annotation_id: z.string(),
    expected_version: z.number(),
  }),
])

export type EffectReview = {
  title: string
  detail: string[]
  approveLabel: string
}

const NOTE_LIMIT = 160
const annotationTypeLabel = {
  comment: 'comment',
  page_note: 'page note',
  bookmark: 'bookmark',
  citation_marker: 'citation marker',
} as const
const memoryVerb = {
  forget: 'Forget',
  accept: 'Save',
  suggest: 'Suggest',
  save: 'Save',
} as const

/**
 * The review card text for the effects that are one exact change to one resource.
 * Returns null when the effect is not one of them or its preview is malformed, so the
 * caller can refuse to show an approval it cannot describe.
 */
export function describeEffectReview(effect: ChatEffect, names = noNames): EffectReview | null {
  if (effect.capability_id === 'correct_task_state') {
    const parsed = taskCorrectionPreviewSchema.safeParse(effect.preview)
    return parsed.success
      ? { title: 'Correct what chat remembers about this task?', detail: [], approveLabel: 'Save correction' }
      : null
  }
  if (effect.capability_id === 'update_chat_memory') {
    const parsed = chatMemoryChangeSchema.safeParse(effect.preview)
    if (!parsed.success) return null
    const { action, project_id: projectId } = parsed.data
    const verb = memoryVerb[action]
    return {
      title: `${verb} this fact?`,
      detail: projectId ? [`For project ${nameOf(names, projectId)}`] : [],
      approveLabel: `${verb} fact`,
    }
  }
  if (effect.capability_id === 'update_chat_profile') {
    const parsed = chatProfileUpdateSchema.safeParse(effect.preview)
    if (!parsed.success) return null
    const { project_id: projectId } = parsed.data
    return {
      title: projectId
        ? `Change instructions for project ${nameOf(names, projectId)}?`
        : 'Change your instructions?',
      detail: [],
      approveLabel: 'Save instructions',
    }
  }
  if (effect.capability_id === 'update_project') {
    const change = parseProjectChange(effect.preview)
    return change
      ? {
          title: projectChangeTitle(change, names),
          detail: projectChangeDetail(change, names),
          approveLabel: projectApproveLabel[change.kind],
        }
      : null
  }
  if (effect.capability_id === 'update_publication') {
    const parsed = z.object({ change: publicationChangeSchema }).safeParse(effect.preview)
    if (!parsed.success) return null
    const change = parsed.data.change
    const publication = nameOf(names, change.publication_id)
    if (change.kind === 'unpublish')
      return {
        title: `Unpublish ${publication}`,
        detail: ['Readers lose access immediately.'],
        approveLabel: 'Unpublish',
      }
    return {
      title: `Change publication ${publication}`,
      detail: present([
        change.slug && `Address: /p/${change.slug}`,
        change.access_policy && `Who can open it: ${accessLabel[change.access_policy]}`,
        change.revision_id && `Publishes version ${shortId(change.revision_id)}`,
      ]),
      approveLabel: 'Change publication',
    }
  }
  if (effect.capability_id === 'annotate_pdf') {
    const parsed = z.object({ change: annotationChangeSchema }).safeParse(effect.preview)
    if (!parsed.success) return null
    const change = parsed.data.change
    if (change.kind === 'create') {
      const note = change.note ?? ''
      return {
        title: `Add a ${annotationTypeLabel[change.annotation_type]} to page ${change.page_number} of document ${nameOf(names, change.document_id)}`,
        detail: present([note.length > NOTE_LIMIT ? `${note.slice(0, NOTE_LIMIT)}…` : note]),
        approveLabel: 'Add annotation',
      }
    }
    const id = shortId(change.annotation_id)
    if (change.kind === 'delete')
      return { title: `Delete annotation ${id}`, detail: [], approveLabel: 'Delete annotation' }
    return {
      title: `Edit annotation ${id}`,
      detail: present([
        change.note != null && `Note: ${change.note.slice(0, NOTE_LIMIT) || 'none'}`,
        change.tags && `Tags: ${change.tags.join(', ') || 'none'}`,
        change.color && `Color: ${change.color}`,
      ]),
      approveLabel: 'Save annotation',
    }
  }
  return null
}
