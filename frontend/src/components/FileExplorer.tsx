import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { z } from 'zod'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate } from '@tanstack/react-router'
import { createPortal, flushSync } from 'react-dom'
import {
  ArrowDownAZ,
  ArrowUpZA,
  Clock,
  Copy,
  FilePlus2,
  FolderInput,
  FolderPlus,
  PanelRightOpen,
  Pencil,
  Tag as TagIcon,
  Trash2,
  X,
} from 'lucide-react'
import {
  api,
  DOCUMENT_PAGE_SIZE,
  writeFailureMessage,
  type DocumentSummary,
  type Folder,
  type OrganizationOperation,
  type Tag,
} from '../api'
import { adoptDocumentInCache } from '../documentCache'
import { useDocumentSessions } from '../documentSessions'
import { ModalDialog } from './ui/ModalDialog'
import { overlayContainer } from './ui/overlayContainer'
import { preferredSplitDirection } from '../splitPolicy'
import { findGroup, useWorkbench, useWorkbenchActions } from '../workbench'
import {
  buildWorkspaceTree,
  DRAFTS_ID,
  ensureDocumentExtension,
  ensureMarkdownExtension,
  joinWorkspacePath,
  parentWorkspacePath,
  workspaceBasename,
  type WorkspaceNode,
  type WorkspaceSort,
  type WorkspaceTreeModel,
} from '../workspaceTree'
import { WorkspaceTree, type WorkspaceTreeHandle } from './WorkspaceTree'
import { queryKeys } from '../queryKeys'

type CreateMode = { kind: 'file' | 'folder' } | null

const noFolders: Folder[] = []
const noDocuments: DocumentSummary[] = []

type OpenMenu = { id: string; anchor: HTMLElement; rect: DOMRect }

const sortStorageKey = 'sangam.explorer.sort.v1'
const collapsedStorageKey = 'sangam.explorer.collapsed.v1'

function sortLabel(sort: WorkspaceSort) {
  if (sort === 'modified') return 'Last modified'
  if (sort === 'name-asc') return 'Name A-Z'
  return 'Name Z-A'
}

export function FileExplorerPanel() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const workbench = useWorkbench()
  const sessions = useDocumentSessions()
  const workbenchActions = useWorkbenchActions()
  const showingDocument = useLocation({ select: ({ pathname }) => pathname.startsWith('/documents/') })
  const activeDocumentId = showingDocument
    ? findGroup(workbench.root, workbench.activeGroupId)?.activeTabId
    : undefined
  const documents = useInfiniteQuery({
    queryKey: queryKeys.documents.tree,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api.listDocumentsPage(pageParam),
    getNextPageParam: (lastPage, pages) => (lastPage.hasMore ? pages.length * DOCUMENT_PAGE_SIZE : undefined),
  })
  const documentItems = useMemo(
    () => documents.data?.pages.flatMap((page) => page.items) ?? [],
    [documents.data],
  )
  const folders = useQuery({ queryKey: queryKeys.folders.root, queryFn: api.listFolders })
  const tags = useQuery({ queryKey: queryKeys.tags.root, queryFn: api.listTags })
  const [movePickerOpen, setMovePickerOpen] = useState(false)
  const [metadataPickerOpen, setMetadataPickerOpen] = useState(false)
  const [createMode, setCreateMode] = useState<CreateMode>(null)
  const [createPath, setCreatePath] = useState('')
  const creatingRef = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [explorerSort, setExplorerSort] = useState<WorkspaceSort>(() => {
    try {
      const stored = localStorage.getItem(sortStorageKey)
      if (stored === 'name-asc' || stored === 'name-desc') return stored
      return 'modified'
    } catch {
      return 'modified'
    }
  })

  const folderItems = folders.data ?? noFolders
  const [settled, setSettled] = useState(() =>
    documents.data && folders.data
      ? { documents: documentItems, folders: folderItems }
      : { documents: noDocuments, folders: noFolders },
  )
  if (
    !documents.isFetching &&
    !folders.isFetching &&
    (settled.documents !== documentItems || settled.folders !== folderItems)
  )
    setSettled({ documents: documentItems, folders: folderItems })
  const tree = useMemo(
    () => buildWorkspaceTree(settled.documents, settled.folders, explorerSort),
    [settled, explorerSort],
  )
  const treeRef = useRef<WorkspaceTreeHandle>(null)
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set())
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(loadCollapsed)
  const [menu, setMenu] = useState<OpenMenu | null>(null)
  const [reveal, setReveal] = useState<{ id: string } | null>(null)
  const revealed = useRef<{ id: string } | null>(null)
  const [followedDocumentId, setFollowedDocumentId] = useState<string | null | undefined>(null)
  if (activeDocumentId !== followedDocumentId) {
    setFollowedDocumentId(activeDocumentId)
    if (!activeDocumentId) setSelection(new Set())
    else if (!selection.has(activeDocumentId)) {
      setSelection(new Set([activeDocumentId]))
      setReveal({ id: activeDocumentId })
    }
  }
  const selected = useMemo(() => {
    const present = [...selection].filter((id) => tree.nodeById.has(id))
    if (present.length) return new Set(present)
    return new Set(activeDocumentId && tree.nodeById.has(activeDocumentId) ? [activeDocumentId] : [])
  }, [activeDocumentId, selection, tree])
  const selectedIds = [...selected]
  const onlySelectedId = selectedIds.length === 1 ? selectedIds[0]! : null

  useEffect(() => {
    if (!reveal || revealed.current === reveal || !tree.nodeById.has(reveal.id)) return
    revealed.current = reveal
    treeRef.current?.scrollToItem(reveal.id)
  }, [reveal, tree])

  const changeCollapsed = (next: ReadonlySet<string>) => {
    setCollapsed(next)
    try {
      localStorage.setItem(collapsedStorageKey, JSON.stringify([...next]))
    } catch {
      setError('This browser could not save which folders are collapsed.')
    }
  }

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.documents.root }),
      queryClient.invalidateQueries({ queryKey: queryKeys.folders.root }),
    ])
  }

  const create = useMutation({
    mutationFn: async ({ mode, path }: { mode: Exclude<CreateMode, null>; path: string }) => {
      if (mode.kind === 'folder') return { folder: await api.createFolder(path) }
      const documentPath = ensureMarkdownExtension(path)
      const title = workspaceBasename(documentPath).replace(/\.md$/i, '').trim() || 'Untitled document'
      return { document: await api.createDocument(title, documentPath) }
    },
    onSuccess: async (result) => {
      setCreateMode(null)
      setCreatePath('')
      setError(null)
      if (!result.document) await refresh()
      else {
        sessions.openForWriting(result.document)
        adoptDocumentInCache(queryClient, result.document)
        await navigate({ to: '/documents/$documentId', params: { documentId: result.document.document_id } })
        workbench.ensureDocumentOpen(
          result.document.document_id,
          result.document.title,
          workbench.activeGroupId,
        )
      }
    },
    onError: (cause) => setError(writeFailureMessage(cause, 'The item could not be created.')),
    onSettled: () => {
      creatingRef.current = false
    },
  })

  const rename = useMutation({
    mutationFn: async ({ document, name }: { document: DocumentSummary; name: string }) =>
      document.path
        ? api.moveDocument(document, joinWorkspacePath(parentWorkspacePath(document.path), name))
        : sessions.rename(document.document_id, name),
    onSuccess: async (document) => {
      setError(null)
      workbenchActions.updateDocumentTitle(document.document_id, document.title)
      await refresh()
      setReveal({ id: document.document_id })
    },
    onError: (cause) => {
      setError(writeFailureMessage(cause, 'The document could not be renamed.'))
      void refresh()
    },
  })

  const renameFolder = useMutation({
    mutationFn: ({ folder, name }: { folder: Folder; name: string }) =>
      api.renameFolder(folder, joinWorkspacePath(parentWorkspacePath(folder.path), name)),
    onSuccess: async (_result, { folder }) => {
      setError(null)
      await refresh()
      setReveal({ id: folder.folder_id })
    },
    onError: (cause) => {
      setError(writeFailureMessage(cause, 'The folder could not be renamed.'))
      void refresh()
    },
  })

  const duplicate = useMutation({
    mutationFn: (document: DocumentSummary) => api.duplicateDocument(document),
    onSuccess: async (created) => {
      adoptDocumentInCache(queryClient, created)
      workbench.ensureDocumentOpen(created.document_id, created.title, workbench.activeGroupId)
      await navigate({ to: '/documents/$documentId', params: { documentId: created.document_id } })
    },
    onError: (cause) => setError(writeFailureMessage(cause, 'The document could not be duplicated.')),
  })

  const movePlan = useMutation({
    mutationFn: (operations: OrganizationOperation[]) => api.applyOrganizationPlan(operations),
    onSuccess: async (result, operations) => {
      if (result.status !== 'completed') {
        const problem = result.items.find((item) => item.status !== 'completed')
        setError(problem?.message ?? 'The move did not complete.')
      } else {
        setError(null)
        setMovePickerOpen(false)
      }
      await refresh()
      const first = operations.map(operationTargetId).find((id) => id !== null)
      if (first) setReveal({ id: first })
    },
    onError: async (cause) => {
      setError(writeFailureMessage(cause, 'The selected items could not be moved.'))
      await refresh()
    },
  })

  const metadataPlan = useMutation({
    mutationFn: (operations: OrganizationOperation[]) => api.applyOrganizationPlan(operations),
    onSuccess: async (result) => {
      if (result.status !== 'completed') {
        const problem = result.items.find((item) => item.status !== 'completed')
        setError(problem?.message ?? 'The tags and category were not fully updated.')
      } else {
        setError(null)
        setMetadataPickerOpen(false)
      }
      await refresh()
    },
    onError: async (cause) => {
      setError(writeFailureMessage(cause, 'The tags and category could not be updated.'))
      await refresh()
    },
  })

  const trashPlan = useMutation({
    mutationFn: (operations: OrganizationOperation[]) => api.applyOrganizationPlan(operations),
    onSuccess: async (result) => {
      if (result.status !== 'completed') {
        const problem = result.items.find((item) => item.status !== 'completed')
        setError(problem?.message ?? 'The selected documents were not moved to Trash.')
      } else {
        setError(null)
        setSelection(new Set())
      }
      await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: queryKeys.trash.root })])
    },
    onError: async (cause) => {
      setError(writeFailureMessage(cause, 'The selected documents could not be moved to Trash.'))
      await refresh()
    },
  })

  const openDocument = async (document: DocumentSummary, toSide = false) => {
    if (toSide) workbench.splitGroup(workbench.activeGroupId, preferredSplitDirection(), document.document_id)
    else workbench.ensureDocumentOpen(document.document_id, document.title, workbench.activeGroupId)
    await navigate({ to: '/documents/$documentId', params: { documentId: document.document_id } })
  }

  const canDrag = (ids: string[]) =>
    ids.length > 0 &&
    moveRoots(ids, tree).every((id) => tree.folderById.has(id) || Boolean(tree.documentById.get(id)?.path))

  const canDrop = (ids: string[], folderId: string | null) => {
    const target = folderId === null ? '' : tree.folderById.get(folderId)?.path
    if (target === undefined) return false
    return ids.every((id) => {
      const source = tree.folderById.get(id)?.path
      if (id === folderId || (tree.nodeById.get(id)?.parentId ?? null) === folderId) return false
      return source === undefined || !target.startsWith(`${source}/`)
    })
  }

  const moveTo = (ids: readonly string[], destinationFolder: string) => {
    const operations = moveOperations(ids, destinationFolder, tree)
    if (operations.length) movePlan.mutate(operations)
  }

  const renameItem = (id: string, name: string) => {
    const document = tree.documentById.get(id)
    const folder = tree.folderById.get(id)
    if (name.includes('/') && (folder || document?.path)) {
      setError('A name cannot contain “/”. Use Move to… to change the folder.')
      return
    }
    if (folder) renameFolder.mutate({ folder, name })
    if (!document) return
    const filename = document.path ? ensureDocumentExtension(name, document.content_type) : name
    if (filename !== tree.nodeById.get(id)?.name) rename.mutate({ document, name: filename })
  }

  const startRename = (id: string) => {
    const opened = new Set(collapsed)
    for (let parent = tree.nodeById.get(id)?.parentId; parent; parent = tree.nodeById.get(parent)?.parentId)
      opened.delete(parent)
    if (opened.size !== collapsed.size) flushSync(() => changeCollapsed(opened))
    treeRef.current?.startRename(id)
  }

  const pendingName =
    rename.isPending && rename.variables
      ? { id: rename.variables.document.document_id, name: rename.variables.name }
      : renameFolder.isPending && renameFolder.variables
        ? { id: renameFolder.variables.folder.folder_id, name: renameFolder.variables.name }
        : null

  const selectedDocument = onlySelectedId ? tree.documentById.get(onlySelectedId) : undefined
  const selectedFolderPath = onlySelectedId
    ? (tree.folderById.get(onlySelectedId)?.path ?? parentWorkspacePath(selectedDocument?.path ?? ''))
    : ''

  useEffect(() => {
    if (selected.size <= 1) return
    const dismissBulkSelection = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return
      if (
        event.target.closest(
          '[role="treeitem"], .explorer-selection-actions, .move-destination-dialog, .tree-context-menu',
        )
      )
        return
      setSelection(new Set(activeDocumentId ? [activeDocumentId] : []))
    }
    globalThis.document.addEventListener('pointerdown', dismissBulkSelection)
    return () => globalThis.document.removeEventListener('pointerdown', dismissBulkSelection)
  }, [activeDocumentId, selected.size])

  const commandTargets = (id: string) => (selected.has(id) ? selectedIds : [id])

  const openMoveFor = (ids: readonly string[]) => {
    setSelection(new Set(ids))
    if (!moveOperations(ids, '', tree).length) {
      setError('The selected items cannot be moved.')
      return
    }
    setMovePickerOpen(true)
  }

  const openMetadataFor = (ids: readonly string[]) => {
    setSelection(new Set(ids))
    if (!metadataTargets(ids, tree).length) {
      setError('The selected items do not support tags or categories.')
      return
    }
    setMetadataPickerOpen(true)
  }

  const moveToTrash = (ids: readonly string[]) => {
    const operations = trashOperations(ids, tree)
    if (!operations.length) {
      setError('Drafts cannot be moved to Trash. Select a document in a folder.')
      return
    }
    if (!window.confirm(`Move ${operations.length} document${operations.length === 1 ? '' : 's'} to Trash?`))
      return
    trashPlan.mutate(operations)
  }

  useEffect(() => {
    const moveSelected = () => openMoveFor(selectedIds)
    const editSelectedMetadata = () => openMetadataFor(selectedIds)
    const trashSelected = () => moveToTrash(selectedIds)
    const renameSelected = () => {
      if (onlySelectedId && tree.nodeById.get(onlySelectedId)?.editable) startRename(onlySelectedId)
      else setError('Select one document or folder to rename.')
    }
    const duplicateSelected = () => {
      if (selectedDocument) duplicate.mutate(selectedDocument)
      else setError('Select one document to duplicate.')
    }
    globalThis.addEventListener('sangam:explorer-move-selection', moveSelected)
    globalThis.addEventListener('sangam:explorer-edit-metadata', editSelectedMetadata)
    globalThis.addEventListener('sangam:explorer-trash-selection', trashSelected)
    globalThis.addEventListener('sangam:explorer-rename-selection', renameSelected)
    globalThis.addEventListener('sangam:explorer-duplicate-selection', duplicateSelected)
    return () => {
      globalThis.removeEventListener('sangam:explorer-move-selection', moveSelected)
      globalThis.removeEventListener('sangam:explorer-edit-metadata', editSelectedMetadata)
      globalThis.removeEventListener('sangam:explorer-trash-selection', trashSelected)
      globalThis.removeEventListener('sangam:explorer-rename-selection', renameSelected)
      globalThis.removeEventListener('sangam:explorer-duplicate-selection', duplicateSelected)
    }
  })

  const menuNode = menu ? tree.nodeById.get(menu.id) : undefined

  return (
    <div className="sidebar-content file-explorer-panel">
      <div className="sidebar-actions">
        <button
          aria-label="New document in workspace"
          onClick={() => {
            const initialPath = selectedFolderPath ? `${selectedFolderPath}/` : ''
            setCreateMode({ kind: 'file' })
            setCreatePath(initialPath)
          }}
        >
          <FilePlus2 size="var(--icon-inline)" /> New document
        </button>
        <button
          aria-label="New folder"
          title="New folder"
          onClick={() => {
            const initialPath = selectedFolderPath ? `${selectedFolderPath}/` : ''
            setCreateMode({ kind: 'folder' })
            setCreatePath(initialPath)
          }}
        >
          <FolderPlus size="var(--icon-control)" />
        </button>
        <button
          type="button"
          aria-label={`Sort: ${sortLabel(explorerSort)}. Click to change.`}
          title={sortLabel(explorerSort)}
          onClick={() => {
            const order: WorkspaceSort[] = ['modified', 'name-asc', 'name-desc']
            const next = order[(order.indexOf(explorerSort) + 1) % order.length]!
            setExplorerSort(next)
            localStorage.setItem(sortStorageKey, next)
          }}
        >
          {explorerSort === 'modified' && <Clock size="var(--icon-control)" />}
          {explorerSort === 'name-asc' && <ArrowDownAZ size="var(--icon-control)" />}
          {explorerSort === 'name-desc' && <ArrowUpZA size="var(--icon-control)" />}
        </button>
      </div>
      {createMode && (
        <form
          className="sidebar-inline-form explorer-create"
          onSubmit={(event) => {
            event.preventDefault()
            if (createPath.trim() && !creatingRef.current) {
              creatingRef.current = true
              create.mutate({ mode: createMode, path: createPath.trim() })
            }
          }}
        >
          <input
            autoFocus
            aria-label={`New ${createMode.kind === 'file' ? 'document' : 'folder'} path`}
            placeholder={createMode.kind === 'file' ? 'notes/note.md' : 'notes/archive'}
            value={createPath}
            onChange={(event) => setCreatePath(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation()
                setCreateMode(null)
              }
            }}
          />
          <button disabled={create.isPending}>Create</button>
        </form>
      )}
      {error && (
        <div className="explorer-error" role="alert">
          <span>{error}</span>
          <button aria-label="Dismiss error" onClick={() => setError(null)}>
            <X size="var(--icon-inline)" />
          </button>
        </div>
      )}
      {selectedIds.length > 1 && (
        <div className="explorer-selection-actions" aria-label="Selected item actions">
          <span>{selectedIds.length} selected</span>
          <button
            type="button"
            aria-label="Move selected items"
            title="Move selected items"
            onClick={() => openMoveFor(selectedIds)}
          >
            <FolderInput size="var(--icon-control)" />
            <span>Move</span>
          </button>
          <button
            type="button"
            aria-label="Edit selected tags and category"
            title="Edit selected tags and category"
            onClick={() => openMetadataFor(selectedIds)}
          >
            <TagIcon size="var(--icon-control)" />
            <span>Tags</span>
          </button>
          {trashOperations(selectedIds, tree).length > 0 && (
            <button
              type="button"
              className="danger"
              aria-label="Move selected items to Trash"
              title="Move selected items to Trash"
              onClick={() => moveToTrash(selectedIds)}
            >
              <Trash2 size="var(--icon-control)" />
              <span>Trash</span>
            </button>
          )}
        </div>
      )}
      {(documents.isLoading || folders.isLoading) && (
        <p className="sidebar-message" role="status">
          Loading documents…
        </p>
      )}
      {documents.isError && (
        <p className="sidebar-message error-text" role="alert">
          Documents could not be loaded.
        </p>
      )}
      {folders.isError && (
        <p className="sidebar-message error-text" role="alert">
          Folders could not be loaded.
        </p>
      )}
      <div className="workspace-tree-shell">
        {tree.roots.length > 0 && (
          <WorkspaceTree
            ref={treeRef}
            label="Files"
            roots={tree.roots}
            collapsed={collapsed}
            selected={selected}
            pendingName={pendingName}
            onCollapsedChange={changeCollapsed}
            onSelectedChange={setSelection}
            onOpen={(id) => {
              const document = tree.documentById.get(id)
              if (document) void openDocument(document)
            }}
            onRename={renameItem}
            onMenu={(id, anchor, rect) => setMenu({ id, anchor, rect })}
            canDrag={canDrag}
            canDrop={canDrop}
            onDrop={(ids, folderId) =>
              moveTo(ids, folderId === null ? '' : (tree.folderById.get(folderId)?.path ?? ''))
            }
          />
        )}
        {menu && menuNode && (
          <ExplorerContextMenu
            tree={tree}
            node={menuNode}
            anchor={menu.anchor}
            rect={menu.rect}
            onClose={(restoreFocus) => {
              setMenu(null)
              if (restoreFocus) treeRef.current?.focusItem(menu.id)
            }}
            onCreate={(kind, parentPath) => {
              setCreateMode({ kind })
              setCreatePath(parentPath ? `${parentPath}/` : '')
            }}
            onDuplicate={(document) => duplicate.mutate(document)}
            onOpenToSide={(document) => void openDocument(document, true)}
            onMove={() => openMoveFor(commandTargets(menu.id))}
            onEditMetadata={() => openMetadataFor(commandTargets(menu.id))}
            onRename={() => startRename(menu.id)}
            onTrash={() => moveToTrash(commandTargets(menu.id))}
          />
        )}
      </div>
      {documents.hasNextPage && (
        <button
          className="secondary-action"
          type="button"
          disabled={documents.isFetchingNextPage}
          onClick={() => void documents.fetchNextPage()}
        >
          {documents.isFetchingNextPage ? 'Loading…' : 'Load more documents'}
        </button>
      )}
      {movePickerOpen && (
        <MoveDestinationDialog
          tree={tree}
          selectedIds={selectedIds}
          busy={movePlan.isPending}
          onCancel={() => setMovePickerOpen(false)}
          onMove={(destination) => moveTo(selectedIds, destination)}
        />
      )}
      {metadataPickerOpen && (
        <MetadataDialog
          tree={tree}
          availableTags={tags.data ?? []}
          selectedIds={selectedIds}
          busy={metadataPlan.isPending}
          onCancel={() => setMetadataPickerOpen(false)}
          onApply={(tagIds, category) => {
            const operations = metadataOperations(selectedIds, tree, tagIds, category)
            if (operations.length) metadataPlan.mutate(operations)
          }}
        />
      )}
    </div>
  )
}

/** Drops the items that move together with another selected folder. */
function moveRoots(ids: readonly string[], tree: WorkspaceTreeModel) {
  const selected = new Set(ids)
  return ids.filter((id) => {
    for (let parent = tree.nodeById.get(id)?.parentId; parent; parent = tree.nodeById.get(parent)?.parentId)
      if (parent !== DRAFTS_ID && selected.has(parent)) return false
    return true
  })
}

function operationTargetId(operation: OrganizationOperation) {
  if ('document_id' in operation) return operation.document_id
  return 'folder_id' in operation ? operation.folder_id : null
}

function moveOperations(
  ids: readonly string[],
  destinationFolder: string,
  tree: WorkspaceTreeModel,
): OrganizationOperation[] {
  return moveRoots(ids, tree).flatMap((id): OrganizationOperation[] => {
    const document = tree.documentById.get(id)
    if (document) {
      if (!document.path) {
        return [
          {
            kind: 'materialize_document',
            document_id: document.document_id,
            expected_revision_id: document.current_revision_id,
            destination_path: joinWorkspacePath(destinationFolder, draftFilename(document)),
          },
        ]
      }
      return [
        {
          kind: 'move_document',
          document_id: document.document_id,
          expected_revision_id: document.current_revision_id,
          expected_source_path: document.path,
          destination_path: joinWorkspacePath(destinationFolder, workspaceBasename(document.path)),
        },
      ]
    }
    const folder = tree.folderById.get(id)
    if (!folder) return []
    return [
      {
        kind: 'move_folder',
        folder_id: folder.folder_id,
        expected_source_path: folder.path,
        destination_path: joinWorkspacePath(destinationFolder, workspaceBasename(folder.path)),
        expected_descendant_documents: folder.document_count,
      },
    ]
  })
}

function draftFilename(document: DocumentSummary) {
  const basename = workspaceBasename(document.title).trim() || 'Untitled document'
  if (document.content_type === 'text/html') {
    return /\.html?$/i.test(basename) ? basename : `${basename}.html`
  }
  return ensureDocumentExtension(basename, document.content_type)
}

type MetadataTarget = { kind: 'document'; document: DocumentSummary } | { kind: 'folder'; folder: Folder }

function metadataTargets(ids: readonly string[], tree: WorkspaceTreeModel): MetadataTarget[] {
  return ids.flatMap((id): MetadataTarget[] => {
    const document = tree.documentById.get(id)
    if (document) return [{ kind: 'document', document }]
    const folder = tree.folderById.get(id)
    return folder ? [{ kind: 'folder', folder }] : []
  })
}

function metadataOperations(
  ids: readonly string[],
  tree: WorkspaceTreeModel,
  tagIds: readonly string[],
  category: { change: boolean; value: string | null },
): OrganizationOperation[] {
  const normalizedTagIds = [...new Set(tagIds)].sort()
  return metadataTargets(ids, tree).map((target): OrganizationOperation => {
    if (target.kind === 'document') {
      const { document } = target
      return {
        kind: 'update_document_metadata',
        document_id: document.document_id,
        expected_metadata_version: document.metadata_version,
        expected_category: document.category,
        expected_tag_ids: document.tags.map((tag) => tag.tag_id).sort(),
        category: category.change ? category.value : document.category,
        tag_ids: normalizedTagIds,
      }
    }
    const { folder } = target
    return {
      kind: 'update_folder_metadata',
      folder_id: folder.folder_id,
      expected_metadata_version: folder.metadata_version,
      expected_category: folder.category,
      expected_tag_ids: folder.tags.map((tag) => tag.tag_id).sort(),
      category: category.change ? category.value : folder.category,
      tag_ids: normalizedTagIds,
    }
  })
}

function trashOperations(ids: readonly string[], tree: WorkspaceTreeModel): OrganizationOperation[] {
  return ids.flatMap((id): OrganizationOperation[] => {
    const document = tree.documentById.get(id)
    if (!document?.path) return []
    return [
      {
        kind: 'trash_document',
        document_id: document.document_id,
        expected_revision_id: document.current_revision_id,
        expected_source_path: document.path,
      },
    ]
  })
}

function MetadataDialog({
  tree,
  availableTags,
  selectedIds,
  busy,
  onCancel,
  onApply,
}: {
  tree: WorkspaceTreeModel
  availableTags: readonly Tag[]
  selectedIds: readonly string[]
  busy: boolean
  onCancel: () => void
  onApply: (tagIds: readonly string[], category: { change: boolean; value: string | null }) => void
}) {
  const targets = metadataTargets(selectedIds, tree)
  const commonTagIds = targets.length
    ? targets
        .map((target) =>
          (target.kind === 'document' ? target.document.tags : target.folder.tags).map((tag) => tag.tag_id),
        )
        .reduce((common, ids) => common.filter((id) => ids.includes(id)))
    : []
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>(commonTagIds)
  const [changeCategory, setChangeCategory] = useState(false)
  const [category, setCategory] = useState('')
  return (
    <ModalDialog
      className="move-destination-dialog metadata-dialog"
      ariaLabelledBy="metadata-dialog-title"
      onClose={onCancel}
    >
      <form
        method="dialog"
        onSubmit={(event) => {
          event.preventDefault()
          onApply(selectedTagIds, {
            change: changeCategory,
            value: category.trim() || null,
          })
        }}
      >
        <header>
          <div>
            <h2 id="metadata-dialog-title">
              Edit {targets.length} item{targets.length === 1 ? '' : 's'}
            </h2>
          </div>
          <button type="button" aria-label="Close tags dialog" onClick={onCancel}>
            <X size="var(--icon-control)" />
          </button>
        </header>
        <p className="metadata-dialog-note">Saving replaces the current tags on every selected item.</p>
        <fieldset>
          <legend>Tags</legend>
          <div className="metadata-tag-list">
            {availableTags.map((tag) => (
              <label key={tag.tag_id}>
                <input
                  type="checkbox"
                  checked={selectedTagIds.includes(tag.tag_id)}
                  onChange={(event) =>
                    setSelectedTagIds((current) =>
                      event.target.checked
                        ? [...current, tag.tag_id]
                        : current.filter((id) => id !== tag.tag_id),
                    )
                  }
                />
                <span className="metadata-tag-swatch" style={{ backgroundColor: tag.color }} />
                {tag.name}
              </label>
            ))}
            {!availableTags.length && <p>No tags exist yet. Create tags in settings.</p>}
          </div>
        </fieldset>
        <label className="metadata-category-toggle">
          <input
            type="checkbox"
            checked={changeCategory}
            onChange={(event) => setChangeCategory(event.target.checked)}
          />
          Change category
        </label>
        {changeCategory && (
          <label>
            Category
            <input
              value={category}
              maxLength={120}
              placeholder="Leave blank to clear"
              onChange={(event) => setCategory(event.target.value)}
            />
          </label>
        )}
        <footer>
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !targets.length}>
            {busy ? 'Saving…' : 'Save tags and category'}
          </button>
        </footer>
      </form>
    </ModalDialog>
  )
}

function MoveDestinationDialog({
  tree,
  selectedIds,
  busy,
  onCancel,
  onMove,
}: {
  tree: WorkspaceTreeModel
  selectedIds: readonly string[]
  busy: boolean
  onCancel: () => void
  onMove: (destination: string) => void
}) {
  const [query, setQuery] = useState('')
  const [destination, setDestination] = useState('')
  const selectedFolders = selectedIds.flatMap((id) => tree.folderById.get(id)?.path ?? [])
  const options = ['', ...[...tree.folderById.values()].map((folder) => folder.path)]
    .filter(
      (path) =>
        !selectedFolders.some((source) => path === source || path.startsWith(`${source}/`)) &&
        (path || 'workspace root').toLowerCase().includes(query.trim().toLowerCase()),
    )
    .sort((left, right) => left.localeCompare(right))
  return (
    <ModalDialog
      className="move-destination-dialog"
      ariaLabelledBy="move-destination-title"
      onClose={onCancel}
    >
      <form
        method="dialog"
        onSubmit={(event) => {
          event.preventDefault()
          onMove(destination)
        }}
      >
        <header>
          <div>
            <h2 id="move-destination-title">
              Move {selectedIds.length} item{selectedIds.length === 1 ? '' : 's'}
            </h2>
          </div>
          <button type="button" aria-label="Close move dialog" onClick={onCancel}>
            <X size="var(--icon-control)" />
          </button>
        </header>
        <label>
          Find a folder
          <input
            autoFocus
            type="search"
            value={query}
            placeholder="Search folders"
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="move-destination-list" role="listbox" aria-label="Move destination">
          {options.map((path) => (
            <button
              key={path || 'workspace-root'}
              type="button"
              role="option"
              aria-selected={destination === path}
              onClick={() => setDestination(path)}
            >
              <FolderInput size="var(--icon-inline)" />
              <span>{path || 'Workspace root'}</span>
            </button>
          ))}
          {!options.length && <p>No matching folders.</p>}
        </div>
        <footer>
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !options.includes(destination)}>
            {busy ? 'Moving…' : 'Move here'}
          </button>
        </footer>
      </form>
    </ModalDialog>
  )
}

function ExplorerContextMenu({
  tree,
  node,
  anchor,
  rect,
  onClose,
  onCreate,
  onDuplicate,
  onEditMetadata,
  onOpenToSide,
  onMove,
  onRename,
  onTrash,
}: {
  tree: WorkspaceTreeModel
  node: WorkspaceNode
  anchor: HTMLElement
  rect: DOMRect
  onClose: (restoreFocus: boolean) => void
  onCreate: (kind: 'file' | 'folder', parentPath: string) => void
  onDuplicate: (document: DocumentSummary) => void
  onEditMetadata: () => void
  onOpenToSide: (document: DocumentSummary) => void
  onMove: () => void
  onRename: () => void
  onTrash: () => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ top: rect.bottom, left: rect.left })
  const selectedDocument = tree.documentById.get(node.id)
  const folder = tree.folderById.get(node.id)

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    const edge = 8
    const gap = 4
    const size = menu.getBoundingClientRect()
    const left = Math.min(window.innerWidth - size.width - edge, Math.max(edge, rect.left))
    const below = rect.bottom + gap
    const top =
      below + size.height <= window.innerHeight - edge ? below : Math.max(edge, rect.top - size.height - gap)
    setPosition({ top, left })
    menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
  }, [rect.bottom, rect.left, rect.top])

  useEffect(() => {
    const handlePressOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && menuRef.current && !menuRef.current.contains(event.target)) {
        onClose(true)
      }
    }
    globalThis.document.addEventListener('pointerdown', handlePressOutside)
    return () => globalThis.document.removeEventListener('pointerdown', handlePressOutside)
  }, [onClose])

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const menu = menuRef.current
    if (!menu) return
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose(true)
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')]
    if (!items.length) return
    event.preventDefault()
    const current =
      globalThis.document.activeElement instanceof HTMLElement
        ? items.indexOf(globalThis.document.activeElement)
        : -1
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : event.key === 'ArrowDown'
            ? (current + 1 + items.length) % items.length
            : (current - 1 + items.length) % items.length
    items[next]?.focus()
  }
  const run = (action: () => void, restoreFocus = true) => {
    onClose(restoreFocus)
    action()
  }
  const menuItems = folder ? (
    <>
      <button type="button" role="menuitem" onClick={() => run(() => onCreate('file', folder.path))}>
        <FilePlus2 size="var(--icon-inline)" /> New document
      </button>
      <button type="button" role="menuitem" onClick={() => run(() => onCreate('folder', folder.path))}>
        <FolderPlus size="var(--icon-inline)" /> New folder
      </button>
      <button type="button" role="menuitem" onClick={() => run(onMove)}>
        <FolderInput size="var(--icon-inline)" /> Move to…
      </button>
      <button type="button" role="menuitem" onClick={() => run(onEditMetadata)}>
        <TagIcon size="var(--icon-inline)" /> Edit tags and category…
      </button>
      <button type="button" role="menuitem" onClick={() => run(onRename, false)}>
        <Pencil size="var(--icon-inline)" /> Rename
      </button>
    </>
  ) : selectedDocument ? (
    <>
      <button type="button" role="menuitem" onClick={() => run(() => onOpenToSide(selectedDocument))}>
        <PanelRightOpen size="var(--icon-inline)" /> Open in split
      </button>
      <button type="button" role="menuitem" onClick={() => run(onMove)}>
        <FolderInput size="var(--icon-inline)" /> Move to…
      </button>
      <button type="button" role="menuitem" onClick={() => run(onRename, false)}>
        <Pencil size="var(--icon-inline)" /> Rename
      </button>
      <button type="button" role="menuitem" onClick={() => run(() => onDuplicate(selectedDocument))}>
        <Copy size="var(--icon-inline)" /> Duplicate
      </button>
      <button type="button" role="menuitem" onClick={() => run(onEditMetadata)}>
        <TagIcon size="var(--icon-inline)" /> Edit tags and category…
      </button>
      {selectedDocument.path && (
        <button className="danger" type="button" role="menuitem" onClick={() => run(onTrash)}>
          <Trash2 size="var(--icon-inline)" /> Move to trash
        </button>
      )}
    </>
  ) : null
  if (!menuItems) return null
  return createPortal(
    <div
      ref={menuRef}
      className="tree-context-menu"
      role="menu"
      aria-label={`Actions for ${node.name}`}
      style={{ top: position.top, left: position.left }}
      onKeyDown={handleKeyDown}
    >
      {menuItems}
    </div>,
    overlayContainer(anchor),
  )
}

function loadCollapsed(): ReadonlySet<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(collapsedStorageKey) ?? '[]')
    return new Set(z.array(z.string()).safeParse(raw).data ?? [])
  } catch {
    return new Set()
  }
}
