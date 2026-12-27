import { adoptDocumentInCache } from '../documentCache'
import { isComposingKey } from '../keyboard'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  Activity,
  ArchiveRestore,
  Bookmark,
  Columns2,
  Copy,
  FileText,
  FilePlus2,
  Files,
  FolderInput,
  Inbox,
  Globe2,
  MessageSquareText,
  Pencil,
  RotateCcw,
  Rows2,
  Search,
  Settings,
  ShieldCheck,
  Tag,
  Trash2,
} from 'lucide-react'
import { api, ApiError, type DocumentSummary } from '../api'
import { useDocumentSessions } from '../documentSessions'
import { canSplitActiveGroup } from '../splitPolicy'
import { findGroup, useWorkbench } from '../workbench'
import { queryKeys } from '../queryKeys'
import { StateMessage } from './ui/StateMessage'

const DOCUMENT_RESULTS = 8
const TYPING_PAUSE_MS = 100

type Command = {
  id: string
  label: string
  /** A second line. Only documents have one, so that equal titles stay distinct. */
  detail?: string
  /** Other words that find this action. */
  keywords?: string
  icon: typeof Files
  run: () => void
  enabled?: boolean
  group: 'Documents' | 'Actions'
}

export function CommandPalette({ onFiles, onSearch }: { onFiles: () => void; onSearch: () => void }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const workbench = useWorkbench()
  const sessions = useDocumentSessions()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const activeGroup = findGroup(workbench.root, workbench.activeGroupId)
  const activeDocumentId = activeGroup?.activeTabId
  const actionsOnly = query.startsWith('>')
  const normalizedQuery = (actionsOnly ? query.slice(1) : query).trim().toLowerCase()
  const loadedDocuments = queryClient.getQueryData<DocumentSummary[]>(queryKeys.documents.all)
  const documents = useQuery({
    queryKey: queryKeys.documents.names(normalizedQuery),
    queryFn: ({ signal }) => findDocumentsAfterPause(normalizedQuery, signal),
    enabled: open && !actionsOnly,
    placeholderData: (previous) => loadedDocuments ?? previous,
  })
  const createKeyRef = useRef<string | null>(null)
  const { mutate: createNewDocument } = useMutation({
    mutationFn: () => {
      if (!createKeyRef.current) {
        createKeyRef.current = crypto.randomUUID()
      }
      return api.createDocument(
        'Untitled document',
        undefined,
        'text/markdown',
        undefined,
        createKeyRef.current,
      )
    },
    onSuccess: async (document) => {
      createKeyRef.current = null
      sessions.openForWriting(document)
      adoptDocumentInCache(queryClient, document)
      await navigate({ to: '/documents/$documentId', params: { documentId: document.document_id } })
      workbench.ensureDocumentOpen(document.document_id, document.title, workbench.activeGroupId)
    },
  })

  const commands = useMemo<Command[]>(
    () => [
      {
        id: 'file.new',
        label: 'New document',
        keywords: 'create draft',
        icon: FilePlus2,
        group: 'Actions',
        run: createNewDocument,
      },
      {
        id: 'view.files',
        label: 'Show files',
        keywords: 'explorer folders',
        icon: Files,
        group: 'Actions',
        run: onFiles,
      },
      {
        id: 'view.search',
        label: 'Search workspace',
        keywords: 'find content',
        icon: Search,
        group: 'Actions',
        run: onSearch,
      },
      {
        id: 'organize.moveSelected',
        label: 'Move selected documents…',
        keywords: 'folder',
        icon: FolderInput,
        group: 'Actions',
        run: () => dispatchExplorerCommand(onFiles, 'sangam:explorer-move-selection'),
      },
      {
        id: 'organize.renameSelected',
        label: 'Rename selected document or folder',
        keywords: 'file folder',
        icon: Pencil,
        group: 'Actions',
        run: () => dispatchExplorerCommand(onFiles, 'sangam:explorer-rename-selection'),
      },
      {
        id: 'organize.duplicateSelected',
        label: 'Duplicate selected document',
        keywords: 'copy',
        icon: Copy,
        group: 'Actions',
        run: () => dispatchExplorerCommand(onFiles, 'sangam:explorer-duplicate-selection'),
      },
      {
        id: 'organize.editMetadata',
        label: 'Edit tags for selected documents…',
        keywords: 'category',
        icon: Tag,
        group: 'Actions',
        run: () => dispatchExplorerCommand(onFiles, 'sangam:explorer-edit-metadata'),
      },
      {
        id: 'organize.trashSelected',
        label: 'Move selected documents to trash',
        keywords: 'delete',
        icon: Trash2,
        group: 'Actions',
        run: () => dispatchExplorerCommand(onFiles, 'sangam:explorer-trash-selection'),
      },
      {
        id: 'group.splitRight',
        label: 'Split editor right',
        keywords: 'pane group',
        icon: Columns2,
        group: 'Actions',
        enabled: Boolean(activeDocumentId) && canSplitActiveGroup('horizontal'),
        run: () => workbench.splitGroup(workbench.activeGroupId, 'horizontal', activeDocumentId ?? undefined),
      },
      {
        id: 'group.splitDown',
        label: 'Split editor down',
        keywords: 'pane group',
        icon: Rows2,
        group: 'Actions',
        enabled: Boolean(activeDocumentId) && canSplitActiveGroup('vertical'),
        run: () => workbench.splitGroup(workbench.activeGroupId, 'vertical', activeDocumentId ?? undefined),
      },
      {
        id: 'layout.reset',
        label: 'Reset editor layout',
        keywords: 'pane group split',
        icon: RotateCcw,
        group: 'Actions',
        run: workbench.resetLayout,
      },
      {
        id: 'capture.inbox',
        label: 'Capture to Inbox',
        keywords: 'save text links PDFs images files',
        icon: Inbox,
        group: 'Actions',
        run: () => void navigate({ to: '/', search: { capture: true } }),
      },
      {
        id: 'view.chat',
        label: 'Open AI chat',
        keywords: 'ask assistant workspace',
        icon: MessageSquareText,
        group: 'Actions',
        run: () => void navigate({ to: '/chat' }),
      },
      {
        id: 'view.publications',
        label: 'Open publications',
        keywords: 'published links share',
        icon: Globe2,
        group: 'Actions',
        run: () => void navigate({ to: '/publications' }),
      },
      {
        id: 'view.activity',
        label: 'Open activity',
        keywords: 'agents history',
        icon: Activity,
        group: 'Actions',
        run: () => void navigate({ to: '/activity' }),
      },
      {
        id: 'view.karakeep',
        label: 'Open Karakeep imports',
        keywords: 'bookmarks',
        icon: Bookmark,
        group: 'Actions',
        run: () => void navigate({ to: '/karakeep' }),
      },
      {
        id: 'view.reconciliation',
        label: 'Open external file changes',
        keywords: 'reconciliation integrity disk',
        icon: ShieldCheck,
        group: 'Actions',
        run: () => void navigate({ to: '/reconciliation' }),
      },
      {
        id: 'view.backups',
        label: 'Open backups',
        keywords: 'restore recovery',
        icon: ArchiveRestore,
        group: 'Actions',
        run: () => void navigate({ to: '/backups' }),
      },
      {
        id: 'view.trash',
        label: 'Open trash',
        keywords: 'deleted restore',
        icon: Trash2,
        group: 'Actions',
        run: () => void navigate({ to: '/trash' }),
      },
      {
        id: 'view.settings',
        label: 'Open settings',
        keywords: 'preferences configure',
        icon: Settings,
        group: 'Actions',
        run: () => void navigate({ to: '/settings' }),
      },
    ],
    [activeDocumentId, createNewDocument, navigate, onFiles, onSearch, workbench],
  )
  const documentCommands = (actionsOnly ? [] : (documents.data ?? loadedDocuments ?? []))
    .filter((document) => `${document.title} ${document.path ?? ''}`.toLowerCase().includes(normalizedQuery))
    .slice(0, DOCUMENT_RESULTS)
    .map<Command>((document) => ({
      id: `document.${document.document_id}`,
      label: document.title,
      detail: document.path ?? 'Draft',
      icon: FileText,
      group: 'Documents',
      run: () => {
        workbench.ensureDocumentOpen(document.document_id, document.title, workbench.activeGroupId)
        void navigate({
          to: '/documents/$documentId',
          params: { documentId: document.document_id },
        })
      },
    }))
  const actionCommands = commands.filter(
    (command) =>
      command.enabled !== false &&
      `${command.label} ${command.keywords} ${command.id}`.toLowerCase().includes(normalizedQuery),
  )
  const results = actionsOnly ? actionCommands : [...documentCommands, ...actionCommands]
  const searching = !actionsOnly && (documents.isPending || documents.isPlaceholderData)
  const unreachable =
    (searching && documents.isPaused) ||
    (documents.error instanceof ApiError && documents.error.kind === 'offline')
  const searchFailed = !actionsOnly && (unreachable || documents.isError)
  const effectiveSelectedIndex = Math.min(selectedIndex, Math.max(0, results.length - 1))
  const selectedCommand = results[effectiveSelectedIndex]

  const openPalette = () => {
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setOpen(true)
  }
  const closePalette = () => {
    setOpen(false)
    setQuery('')
    setSelectedIndex(0)
    requestAnimationFrame(() => returnFocusRef.current?.focus())
  }

  useEffect(() => {
    const keyboard = (event: globalThis.KeyboardEvent) => {
      const editable =
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement ||
        (event.target instanceof HTMLElement && event.target.isContentEditable)
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        openPalette()
      }
      if (event.key === '/' && !editable) {
        event.preventDefault()
        onSearch()
        requestAnimationFrame(() => {
          document.querySelector<HTMLInputElement>('.sidebar-search-input input')?.focus()
        })
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'n' && !editable) {
        event.preventDefault()
        createNewDocument()
      }
    }
    window.addEventListener('keydown', keyboard)
    return () => window.removeEventListener('keydown', keyboard)
  }, [createNewDocument, onSearch])

  useEffect(() => {
    if (!open) return
    const dialog = dialogRef.current
    if (dialog && !dialog.open) dialog.showModal()
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [open])

  if (!open) return null
  const run = (command: Command) => {
    closePalette()
    command.run()
  }
  const moveSelection = (key: string) => {
    if (results.length === 0) return
    setSelectedIndex((current) => {
      if (key === 'Home') return 0
      if (key === 'End') return results.length - 1
      return key === 'ArrowDown'
        ? (current + 1) % results.length
        : (current - 1 + results.length) % results.length
    })
  }
  return (
    <dialog
      ref={dialogRef}
      className="command-dialog"
      aria-label="Command palette"
      onCancel={(event) => {
        event.preventDefault()
        closePalette()
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closePalette()
      }}
    >
      <section className="command-palette">
        <label>
          <Search size="var(--icon-control)" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setSelectedIndex(0)
            }}
            onKeyDown={(event) => {
              if (isComposingKey(event.nativeEvent)) return
              if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                event.preventDefault()
                moveSelection(event.key)
              }
              if (event.key === 'Enter' && selectedCommand) {
                event.preventDefault()
                run(selectedCommand)
              }
            }}
            placeholder="Search documents or type > for actions"
            aria-label="Search workspace and actions"
            aria-controls="command-results"
            aria-activedescendant={selectedCommand ? `command-${selectedCommand.id}` : undefined}
          />
        </label>
        <div id="command-results" role="listbox" aria-label="Commands">
          {results.map((command, index) => (
            <div className="command-result" key={command.id}>
              {(index === 0 || results[index - 1]?.group !== command.group) && (
                <span className="command-group">{command.group}</span>
              )}
              <button
                id={`command-${command.id}`}
                role="option"
                aria-selected={index === effectiveSelectedIndex}
                tabIndex={-1}
                onMouseMove={() => setSelectedIndex(index)}
                onClick={() => run(command)}
              >
                <command.icon size="var(--icon-inline)" />
                <span>
                  <strong>{command.label}</strong>
                  {command.detail && <small>{command.detail}</small>}
                </span>
              </button>
            </div>
          ))}
          {results.length === 0 && !searching && !searchFailed && <p>No matches.</p>}
        </div>
        {searchFailed && (
          <StateMessage
            compact
            kind={unreachable ? 'offline' : 'error'}
            title={
              unreachable
                ? 'Sangam could not be reached. Some documents may be missing.'
                : 'Documents could not be searched. Try again.'
            }
          />
        )}
        {searching && !searchFailed && documentCommands.length === 0 && (
          <StateMessage compact kind="loading" title="Searching documents" />
        )}
      </section>
    </dialog>
  )
}

/** Wait for a pause in typing, so that each key does not send a request. */
async function findDocumentsAfterPause(name: string, signal: AbortSignal) {
  if (name) await new Promise((resolve) => setTimeout(resolve, TYPING_PAUSE_MS))
  signal.throwIfAborted()
  return api.findDocumentsByName(name, DOCUMENT_RESULTS, signal)
}

function dispatchExplorerCommand(openFiles: () => void, eventName: string) {
  openFiles()
  requestAnimationFrame(() => globalThis.dispatchEvent(new Event(eventName)))
}
