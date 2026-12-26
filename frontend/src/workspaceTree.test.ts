import { describe, expect, it } from 'vitest'
import type { DocumentSummary, Folder } from './api'
import {
  buildWorkspaceTree,
  DRAFTS_ID,
  ensureDocumentExtension,
  ensureMarkdownExtension,
  joinWorkspacePath,
  parentWorkspacePath,
  visibleWorkspaceRows,
  type WorkspaceNode,
} from './workspaceTree'

const materializedDocument: DocumentSummary = {
  document_id: 'doc-1',
  title: 'Plan',
  content_type: 'text/markdown',
  path: 'projects/plan.md',
  current_revision_id: 'rev-1',
  content_hash: 'hash-1',
  size_bytes: 4,
  materialization_state: 'clean',
  file_hash: 'hash-1',
  deleted: false,
  created_by: 'human:jay',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  updated_by: 'human:jay',
  updated_by_name: 'Jay',
  revision_summary: null,
  category: null,
  metadata_version: 1,
  trust_level: 'untrusted',
  trust_version: 0,
  tags: [],
  pdf_page_count: null,
  pdf_extraction_status: null,
  pdf_extraction_error: null,
  supersedes_document_id: null,
}

const folder: Folder = {
  folder_id: 'folder-1',
  path: 'projects',
  name: 'projects',
  category: null,
  tags: [],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  document_count: 1,
  metadata_version: 1,
}

const documentAt = (path: string, updatedAt = '2026-01-01T00:00:00Z'): DocumentSummary => ({
  ...materializedDocument,
  document_id: path,
  path,
  updated_at: updatedAt,
})
const folderAt = (path: string): Folder => ({ ...folder, folder_id: `id:${path}`, path, name: path })
const names = (roots: WorkspaceNode[], collapsed: string[] = []) =>
  visibleWorkspaceRows(roots, new Set(collapsed)).map(({ node, level }) => `${level} ${node.name}`)

describe('buildWorkspaceTree', () => {
  it('identifies nodes by database ID, so a rename keeps identity', () => {
    const before = buildWorkspaceTree([materializedDocument], [folder], 'modified')
    const after = buildWorkspaceTree(
      [{ ...materializedDocument, path: 'archive/renamed.md' }],
      [{ ...folder, path: 'archive', name: 'archive' }],
      'modified',
    )
    expect([...before.nodeById.keys()]).toEqual(['folder-1', 'doc-1'])
    expect([...after.nodeById.keys()]).toEqual(['folder-1', 'doc-1'])
    expect(after.nodeById.get('doc-1')).toMatchObject({ name: 'renamed.md', parentId: 'folder-1' })
  })

  it('groups unmaterialized documents under Drafts and keeps duplicate titles and slashes', () => {
    const draft = { ...materializedDocument, document_id: 'draft-1', path: null, title: 'Notes/Ideas' }
    const tree = buildWorkspaceTree([draft, { ...draft, document_id: 'draft-2' }], [], 'modified')
    expect(tree.roots[0]).toMatchObject({ id: DRAFTS_ID, name: 'Drafts', editable: false })
    expect(names(tree.roots)).toEqual(['1 Drafts', '2 Notes/Ideas', '2 Notes/Ideas'])
  })

  it('tells the virtual Drafts folder apart from a real one', () => {
    const draft = { ...materializedDocument, document_id: 'draft-1', path: null }
    const tree = buildWorkspaceTree([draft], [folderAt('Drafts')], 'name-asc')
    expect(tree.roots.map((node) => [node.id, node.name])).toEqual([
      ['id:Drafts', 'Drafts'],
      [DRAFTS_ID, 'Drafts (Sangam)'],
    ])
  })

  it('shows a document whose parent folder has no record', () => {
    const tree = buildWorkspaceTree([documentAt('a/b/note.md')], [], 'name-asc')
    expect(names(tree.roots)).toEqual(['1 a', '2 b', '3 note.md'])
  })

  it('sorts folders first, then by the newest descendant at any depth', () => {
    const tree = buildWorkspaceTree(
      [
        documentAt('old/doc.md', '2026-01-01T00:00:00Z'),
        documentAt('new/deep/er/doc.md', '2026-08-01T00:00:00Z'),
        documentAt('newest.md', '2026-09-01T00:00:00Z'),
        documentAt('b.md', '2026-02-01T00:00:00Z'),
        documentAt('a.md', '2026-02-01T00:00:00Z'),
      ],
      ['new', 'new/deep', 'new/deep/er', 'old'].map(folderAt),
      'modified',
    )
    expect(tree.roots.map((node) => node.name)).toEqual(['new', 'old', 'newest.md', 'a.md', 'b.md'])
  })

  it('sorts names in both directions with folders first', () => {
    const documents = [documentAt('note 10.md'), documentAt('note 2.md'), documentAt('zeta/alpha.md')]
    const folders = [folderAt('alpha'), folderAt('zeta')]
    const order = (sort: 'name-asc' | 'name-desc') =>
      buildWorkspaceTree(documents, folders, sort).roots.map((node) => node.name)
    expect(order('name-asc')).toEqual(['alpha', 'zeta', 'note 2.md', 'note 10.md'])
    expect(order('name-desc')).toEqual(['zeta', 'alpha', 'note 10.md', 'note 2.md'])
  })
})

describe('visibleWorkspaceRows', () => {
  it('hides the contents of collapsed folders and reports sibling positions', () => {
    const tree = buildWorkspaceTree(
      [documentAt('a/one.md'), documentAt('a/two.md'), documentAt('root.md')],
      [folderAt('a')],
      'name-asc',
    )
    expect(names(tree.roots, ['id:a'])).toEqual(['1 a', '1 root.md'])
    expect(
      visibleWorkspaceRows(tree.roots, new Set()).map(({ node, position, setSize }) => [
        node.name,
        position,
        setSize,
      ]),
    ).toEqual([
      ['a', 1, 2],
      ['one.md', 1, 2],
      ['two.md', 2, 2],
      ['root.md', 2, 2],
    ])
  })
})

describe('workspace path helpers', () => {
  it('join, split and name workspace paths', () => {
    expect(joinWorkspacePath('/projects/', '/notes.md')).toBe('projects/notes.md')
    expect(parentWorkspacePath('projects/research/notes.md')).toBe('projects/research')
    expect(ensureMarkdownExtension('notes')).toBe('notes.md')
    expect(ensureMarkdownExtension('notes.MD')).toBe('notes.MD')
    expect(ensureDocumentExtension('notes', 'text/markdown')).toBe('notes.md')
    expect(ensureDocumentExtension('page', 'text/html')).toBe('page.html')
    expect(ensureDocumentExtension('page.htm', 'text/html')).toBe('page.htm')
    expect(ensureDocumentExtension('report', 'application/pdf')).toBe('report.pdf')
    expect(ensureDocumentExtension('report.PDF', 'application/pdf')).toBe('report.PDF')
  })
})
