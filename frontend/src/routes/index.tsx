import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { z } from 'zod'
import { ChevronDown, ChevronRight, FileCode2, FileText, Table2 } from 'lucide-react'
import { api, type DocumentSummary } from '../api'
import { useDocumentSessions } from '../documentSessions'
import { collectGroups, useWorkbench } from '../workbench'
import { selectHomeDocuments } from '../workspaceHome'
import { CappedList } from '../components/ui/CappedList'
import { StateMessage } from '../components/ui/StateMessage'
import { ActionMenu, ActionMenuItem } from '../components/ActionMenu'
import { ProjectHome } from '../components/projects/ProjectHome'
import { ProjectSwitcher } from '../components/projects/ProjectSwitcher'
import { CreateProjectDialog } from '../components/projects/ProjectDialogs'
import { HOME_PROJECT_KEY } from '../projectResume'
import { CaptureDialog } from '../components/capture/CaptureDialog'
import { InboxSection } from '../components/capture/InboxSection'
import { openSearch, useSavedViews } from '../savedViews'
import { queryKeys } from '../queryKeys'

const homeSearch = z.object({ capture: z.coerce.boolean().optional() })

const untitled = {
  'text/markdown': 'Untitled document',
  'text/html': 'Untitled HTML document',
  'text/csv': 'Untitled table',
} as const

const documentTypes = [
  { contentType: 'text/markdown', label: 'Markdown', icon: FileText },
  { contentType: 'text/html', label: 'HTML', icon: FileCode2 },
  { contentType: 'text/csv', label: 'Table', icon: Table2 },
] as const

export const Route = createFileRoute('/')({ component: Welcome, validateSearch: homeSearch })

type HomeSelection = { id: string | null; error: Error | null }

function readHomeSelection(): HomeSelection {
  try {
    return { id: localStorage.getItem(HOME_PROJECT_KEY), error: null }
  } catch (error) {
    return { id: null, error: error instanceof Error ? error : new Error('Could not read Home selection') }
  }
}

function Welcome() {
  const navigate = useNavigate()
  const { capture: captureRequested } = Route.useSearch()
  const [captureOpen, setCaptureOpen] = useState(false)
  const [creatingProject, setCreatingProject] = useState(false)
  const savedViews = useSavedViews()
  const showCapture = captureOpen || Boolean(captureRequested)
  const closeCapture = () => {
    setCaptureOpen(false)
    if (captureRequested) void navigate({ to: '/', search: {}, replace: true })
  }
  const queryClient = useQueryClient()
  const workbench = useWorkbench()
  const sessions = useDocumentSessions()
  const [selection, setSelection] = useState(readHomeSelection)
  const selectedProjectId = selection.id
  const selectionError = selection.error
  const documents = useQuery({
    queryKey: queryKeys.documents.welcome,
    queryFn: () => api.listDocumentsPage(),
  })
  const projectsQuery = useQuery({ queryKey: queryKeys.projects.root, queryFn: api.listProjects })
  const selected =
    selectedProjectId === ''
      ? undefined
      : (projectsQuery.data?.find((p) => p.project_id === selectedProjectId) ??
        [...(projectsQuery.data ?? [])].sort((a, b) =>
          (b.last_worked_at ?? '').localeCompare(a.last_worked_at ?? ''),
        )[0])
  const selectedId = selected?.project_id ?? ''
  const project = useQuery({
    queryKey: queryKeys.projects.detail(selectedId),
    queryFn: () => api.getProject(selectedId),
    enabled: Boolean(selectedId),
    refetchOnMount: 'always',
  })
  const suggestions = useQuery({
    queryKey: queryKeys.chat.workspaceReviewProposals,
    queryFn: () => api.listOpenChatProposals(),
  })
  const toReview = (suggestions.data ?? []).filter(
    (p) => p.status === 'pending' || p.status === 'stale',
  ).length
  const selectProject = (id: string) => {
    try {
      localStorage.setItem(HOME_PROJECT_KEY, id)
      setSelection({ id, error: null })
    } catch (error) {
      setSelection((current) => ({
        ...current,
        error: error instanceof Error ? error : new Error('Could not remember the selected project'),
      }))
    }
  }
  const createKeyRef = useRef<string | null>(null)
  const createDocument = useMutation({
    mutationFn: (contentType: keyof typeof untitled) => {
      if (!createKeyRef.current) {
        createKeyRef.current = crypto.randomUUID()
      }
      return api.createDocument(
        untitled[contentType],
        undefined,
        contentType,
        undefined,
        createKeyRef.current,
      )
    },
    onSuccess: async (document) => {
      createKeyRef.current = null
      sessions.openForWriting(document)
      if (selected)
        await api.addProjectDocument(selected.project_id, {
          document_id: document.document_id,
          role: 'draft',
        })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.documents.root }),
        queryClient.invalidateQueries({ queryKey: queryKeys.projects.root }),
        queryClient.invalidateQueries({ queryKey: queryKeys.projects.detailRoot }),
      ])
      workbench.ensureDocumentOpen(document.document_id, document.title)
      await navigate({ to: '/documents/$documentId', params: { documentId: document.document_id } })
    },
  })
  const loading = documents.isPending || projectsQuery.isPending || (Boolean(selectedId) && project.isPending)
  const isEmpty = documents.data?.items.length === 0 && !documents.data.hasMore
  const projectDocumentIds = new Set(project.data?.documents.map((d) => d.document_id))
  const outsideProject = (documents.data?.items ?? []).filter((d) => !projectDocumentIds.has(d.document_id))
  const openTabs = collectGroups(workbench.root).flatMap((group) => group.tabs)
  const homeDocuments = selectHomeDocuments(outsideProject, openTabs)
  const recentDocuments = homeDocuments.recent.length > 0 ? homeDocuments.recent : outsideProject
  const errors: { title: string; error: Error | null; retry?: () => void }[] = [
    { title: 'The document could not be created or added to the project', error: createDocument.error },
    { title: 'Projects could not be loaded', error: projectsQuery.error, retry: projectsQuery.refetch },
    { title: 'The selected project could not be remembered', error: selectionError },
    { title: 'The project could not be loaded', error: project.error, retry: project.refetch },
    { title: 'Documents could not be loaded', error: documents.error, retry: documents.refetch },
    { title: 'Suggested edits could not be loaded', error: suggestions.error, retry: suggestions.refetch },
  ]
  const suggestionsRow = toReview > 0 && (
    <div className="list-row">
      <Link className="list-row-open" to="/review">
        <span className="list-row-title">
          {toReview} suggested {toReview === 1 ? 'edit' : 'edits'} to review
        </span>
        <ChevronRight size="var(--icon-inline)" aria-hidden="true" />
      </Link>
    </div>
  )
  return (
    <section className="page">
      <header className="page-header home-header">
        <div className="page-title">
          <h1>{projectsQuery.isPending ? '\u00a0' : (selected?.name ?? 'Home')}</h1>
          {projectsQuery.isSuccess && (
            <ProjectSwitcher
              projects={projectsQuery.data}
              selectedId={selectedId}
              onSelect={selectProject}
              onOpen={() => void navigate({ to: '/projects', search: { project: selectedId } })}
              onCreate={() => setCreatingProject(true)}
            />
          )}
        </div>
        <div className="page-action">
          <button type="button" className="secondary-action" onClick={() => setCaptureOpen(true)}>
            Capture
          </button>
          <ActionMenu
            label="New document"
            className={`home-create ${selected || projectsQuery.isPending ? 'secondary-action' : 'primary-button'}`}
            icon={
              <>
                {createDocument.isPending ? 'Creating…' : 'New document'}
                <ChevronDown size="var(--icon-inline)" />
              </>
            }
          >
            {(close) =>
              documentTypes.map(({ contentType, label, icon: Icon }) => (
                <ActionMenuItem
                  key={contentType}
                  disabled={createDocument.isPending}
                  onSelect={() => {
                    createDocument.mutate(contentType)
                    close()
                  }}
                >
                  <Icon size="var(--icon-inline)" /> {label}
                </ActionMenuItem>
              ))
            }
          </ActionMenu>
        </div>
      </header>
      {errors.map(
        ({ title, error, retry }) =>
          error && (
            <StateMessage
              key={title}
              compact
              kind="error"
              title={title}
              description={error.message}
              action={retry && <button onClick={retry}>Retry</button>}
            />
          ),
      )}
      {loading && <StateMessage kind="loading" title="Loading documents" />}
      {!loading && (
        <>
          {project.data ? (
            <ProjectHome key={selectedId} project={project.data} suggestions={suggestionsRow} />
          ) : (
            suggestionsRow
          )}
          {isEmpty && <StateMessage kind="empty" title="No documents yet" />}
          <HomeDocuments title="Recent" documents={recentDocuments} />
          <HomeDocuments
            title="Pinned"
            documents={homeDocuments.pinned}
            onOpen={(d) => workbench.ensureDocumentOpen(d.document_id, d.title)}
          />
          <InboxSection />
          {savedViews.length > 0 && (
            <section className="page-section">
              <h2>Saved views</h2>
              <CappedList>
                {savedViews.map((view) => (
                  <li key={view.view_id} className="list-row">
                    <button type="button" className="list-row-open" onClick={() => openSearch(view.filters)}>
                      <span className="list-row-title">{view.name}</span>
                      <ChevronRight size="var(--icon-inline)" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </CappedList>
            </section>
          )}
        </>
      )}
      {showCapture && (
        <CaptureDialog
          projects={projectsQuery.data ?? []}
          defaultProjectId={selected?.project_id}
          onClose={closeCapture}
        />
      )}
      {creatingProject && (
        <CreateProjectDialog
          onClose={() => setCreatingProject(false)}
          onCreated={(created) => {
            setCreatingProject(false)
            selectProject(created.project_id)
          }}
        />
      )}
    </section>
  )
}

function HomeDocuments({
  title,
  documents,
  onOpen,
}: {
  title: string
  documents: DocumentSummary[]
  onOpen?: (document: DocumentSummary) => void
}) {
  if (documents.length === 0) return null
  return (
    <section className="page-section" aria-label={title}>
      <h2>{title}</h2>
      <CappedList limit={4}>
        {documents.map((document) => (
          <li key={document.document_id} className="list-row">
            <Link
              className="list-row-open"
              to="/documents/$documentId"
              params={{ documentId: document.document_id }}
              onClick={() => onOpen?.(document)}
            >
              <span className="list-row-title">{document.title}</span>
              <ChevronRight size="var(--icon-inline)" aria-hidden="true" />
            </Link>
          </li>
        ))}
      </CappedList>
    </section>
  )
}
