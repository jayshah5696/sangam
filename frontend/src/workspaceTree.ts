import type { DocumentSummary, Folder as WorkspaceFolder } from './api'

export type WorkspaceSort = 'modified' | 'name-asc' | 'name-desc'

/** A node is editable when it has its own record, so it can be renamed and has actions. */
export type WorkspaceNode = {
  id: string
  name: string
  kind: 'folder' | 'document'
  parentId: string | null
  count?: number
  countLabel: 'documents' | 'drafts'
  editable: boolean
  updatedAt: string
  children: WorkspaceNode[]
}

export type WorkspaceRow = { node: WorkspaceNode; level: number; position: number; setSize: number }

export type WorkspaceTreeModel = {
  roots: WorkspaceNode[]
  nodeById: Map<string, WorkspaceNode>
  documentById: Map<string, DocumentSummary>
  folderById: Map<string, WorkspaceFolder>
}

/** ID of the virtual folder that holds documents without a workspace path. */
export const DRAFTS_ID = 'drafts'

const nameOrder = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })

function siblingOrder(sort: WorkspaceSort) {
  return (left: WorkspaceNode, right: WorkspaceNode) => {
    if (left.kind !== right.kind) return left.kind === 'folder' ? -1 : 1
    if (sort === 'modified' && left.updatedAt !== right.updatedAt)
      return left.updatedAt < right.updatedAt ? 1 : -1
    const byName = nameOrder.compare(left.name, right.name) || (left.name < right.name ? -1 : 1)
    return sort === 'name-desc' ? -byName : byName
  }
}

/**
 * Builds the sidebar tree. Each node keeps its database ID, so a rename or a move never changes which
 * item is selected, focused or collapsed. A folder is as recent as its newest descendant.
 */
export function buildWorkspaceTree(
  documents: DocumentSummary[],
  folders: WorkspaceFolder[],
  sort: WorkspaceSort,
): WorkspaceTreeModel {
  const roots: WorkspaceNode[] = []
  const nodeById = new Map<string, WorkspaceNode>()
  const folderIdByPath = new Map(folders.map((folder) => [folder.path, folder.folder_id]))
  const folderByPath = new Map<string, WorkspaceNode>()

  const add = (node: WorkspaceNode, parent: WorkspaceNode | null) => {
    nodeById.set(node.id, node)
    ;(parent?.children ?? roots).push(node)
  }
  const folderAt = (path: string): WorkspaceNode | null => {
    if (!path) return null
    const existing = folderByPath.get(path)
    if (existing) return existing
    const parent = folderAt(parentWorkspacePath(path))
    const node: WorkspaceNode = {
      id: folderIdByPath.get(path) ?? `path:${path}`,
      name: workspaceBasename(path),
      kind: 'folder',
      parentId: parent?.id ?? null,
      countLabel: 'documents',
      editable: false,
      updatedAt: '',
      children: [],
    }
    folderByPath.set(path, node)
    add(node, parent)
    return node
  }
  for (const folder of folders) {
    const node = folderAt(folder.path)
    if (!node) continue
    node.count = folder.document_count
    node.editable = true
  }

  const draftCount = documents.filter((document) => !document.path).length
  const drafts: WorkspaceNode = {
    id: DRAFTS_ID,
    name: roots.some((node) => node.name === 'Drafts') ? 'Drafts (Sangam)' : 'Drafts',
    kind: 'folder',
    parentId: null,
    count: draftCount,
    countLabel: 'drafts',
    editable: false,
    updatedAt: '',
    children: [],
  }
  if (draftCount) add(drafts, null)
  for (const document of documents) {
    const parent = document.path ? folderAt(parentWorkspacePath(document.path)) : drafts
    add(
      {
        id: document.document_id,
        name: document.path ? workspaceBasename(document.path) : document.title.trim() || 'Untitled document',
        kind: 'document',
        parentId: parent?.id ?? null,
        countLabel: 'documents',
        editable: true,
        updatedAt: document.updated_at,
        children: [],
      },
      parent,
    )
  }

  const order = siblingOrder(sort)
  const finish = (nodes: WorkspaceNode[]) => {
    for (const node of nodes) {
      finish(node.children)
      for (const child of node.children)
        if (child.updatedAt > node.updatedAt) node.updatedAt = child.updatedAt
    }
    nodes.sort(order)
  }
  finish(roots)
  return {
    roots,
    nodeById,
    documentById: new Map(documents.map((document) => [document.document_id, document])),
    folderById: new Map(folders.map((folder) => [folder.folder_id, folder])),
  }
}

/** Lists the rows to show: every root, and the contents of each folder that is not collapsed. */
export function visibleWorkspaceRows(roots: WorkspaceNode[], collapsed: ReadonlySet<string>): WorkspaceRow[] {
  const rows: WorkspaceRow[] = []
  const visit = (siblings: WorkspaceNode[], level: number) => {
    siblings.forEach((node, index) => {
      rows.push({ node, level, position: index + 1, setSize: siblings.length })
      if (!collapsed.has(node.id)) visit(node.children, level + 1)
    })
  }
  visit(roots, 1)
  return rows
}

export function joinWorkspacePath(parent: string, child: string) {
  return [normalizeWorkspacePath(parent), normalizeWorkspacePath(child)].filter(Boolean).join('/')
}

export function parentWorkspacePath(path: string) {
  const normalized = normalizeWorkspacePath(path)
  return normalized.includes('/') ? normalized.slice(0, normalized.lastIndexOf('/')) : ''
}

export function workspaceBasename(path: string) {
  const normalized = normalizeWorkspacePath(path)
  return normalized.slice(normalized.lastIndexOf('/') + 1)
}

export function ensureMarkdownExtension(name: string) {
  const normalized = name.trim()
  return normalized.toLowerCase().endsWith('.md') ? normalized : `${normalized}.md`
}

export function ensureDocumentExtension(name: string, contentType: string) {
  const normalized = name.trim()
  if (contentType === 'application/pdf') {
    return normalized.toLowerCase().endsWith('.pdf') ? normalized : `${normalized}.pdf`
  }
  if (contentType === 'text/html') {
    return normalized.toLowerCase().endsWith('.html') || normalized.toLowerCase().endsWith('.htm')
      ? normalized
      : `${normalized}.html`
  }
  if (contentType === 'text/csv') {
    return normalized.toLowerCase().endsWith('.csv') ? normalized : `${normalized}.csv`
  }
  return ensureMarkdownExtension(name)
}

function normalizeWorkspacePath(path: string) {
  return path.replace(/^\/+|\/+$/g, '')
}
