import { useState } from 'react'
import { ArrowLeft, ChevronRight, MoreHorizontal } from 'lucide-react'
import {
  SourceVersionComparisonModal,
  type SourceComparisonTarget,
} from '../components/evidence/SourceVersionComparisonModal'
import { EVIDENCE_STAYS_PINNED_MESSAGE, useWorkspaceEvidence } from '../workspaceEvidenceState'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { z } from 'zod'
import { api, type ProjectDetail, type ProjectDocumentItem } from '../api'
import { ActionMenu, ActionMenuItem } from '../components/ActionMenu'
import {
  AddExistingDialog,
  CreateProjectDialog,
  EditProjectDialog,
  ErrorMessage,
  ProjectDocumentDialog,
} from '../components/projects/ProjectDialogs'
import { ProjectDocumentRow } from '../components/projects/ProjectDocumentRow'
import { CappedList } from '../components/ui/CappedList'
import { PageHeader } from '../components/ui/PageHeader'
import { StateMessage } from '../components/ui/StateMessage'
import { HOME_PROJECT_KEY, projectDraft, useProjectResume } from '../projectResume'
import { useWorkbench } from '../workbench'
import { findGroup, type LayoutNode } from '../workbenchLayout'
import { useDocumentSessions } from '../documentSessions'
import { queryKeys } from '../queryKeys'

export const Route = createFileRoute('/projects')({
  validateSearch: z.object({ project: z.string().optional() }),
  component: ProjectsPage,
})

type ProjectDialogState =
  | { kind: 'edit' | 'add-document' | 'add-chat' | 'add-passage' }
  | { kind: 'edit-document'; document: ProjectDocumentItem }

function ProjectsPage() {
  const { project } = Route.useSearch()
  const navigate = useNavigate()
  const [creating, setCreating] = useState(false)
  const projects = useQuery({ queryKey: queryKeys.projects.root, queryFn: api.listProjects })
  const remember = (id: string) => localStorage.setItem(HOME_PROJECT_KEY, id)
  if (project) return <ProjectView key={project} projectId={project} />
  return (
    <section className="page">
      <PageHeader
        title="Projects"
        action={
          <button className="primary-button" onClick={() => setCreating(true)}>
            New project
          </button>
        }
      />
      {projects.isPending && <StateMessage kind="loading" title="Loading projects" />}
      {projects.isError && (
        <StateMessage
          kind="error"
          title="Projects could not be loaded"
          description={projects.error.message}
          action={<button onClick={() => void projects.refetch()}>Retry</button>}
        />
      )}
      {projects.data?.length === 0 && <StateMessage kind="empty" title="No projects yet" />}
      <ul className="page-list">
        {projects.data?.map((p) => (
          <li className="list-row" key={p.project_id}>
            <Link
              className="list-row-open"
              to="/projects"
              search={{ project: p.project_id }}
              onClick={() => remember(p.project_id)}
            >
              <span className="list-row-title">
                {p.name}
                {p.description && <small>{p.description}</small>}
              </span>
              <ChevronRight size="var(--icon-inline)" aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
      {creating && (
        <CreateProjectDialog
          onClose={() => setCreating(false)}
          onCreated={(p) => {
            setCreating(false)
            remember(p.project_id)
            void navigate({ to: '/projects', search: { project: p.project_id } })
          }}
        />
      )}
    </section>
  )
}

function memberLayout(node: LayoutNode, ids: Set<string>): LayoutNode {
  if (node.kind === 'split')
    return { ...node, first: memberLayout(node.first, ids), second: memberLayout(node.second, ids) }
  const tabs = node.tabs.filter((t) => ids.has(t.documentId))
  return {
    ...node,
    tabs,
    activeTabId: tabs.some((t) => t.documentId === node.activeTabId)
      ? node.activeTabId
      : (tabs[0]?.documentId ?? null),
  }
}

function ProjectView({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient()
  const workbench = useWorkbench()
  const sessions = useDocumentSessions()
  const { resume, openDocument, openConversation } = useProjectResume()
  const navigate = useNavigate()
  const { evidence, replaceEvidenceRevision } = useWorkspaceEvidence()
  const [comparisonTarget, setComparisonTarget] = useState<SourceComparisonTarget | null>(null)
  const [dialog, setDialog] = useState<ProjectDialogState | null>(null)
  const detail = useQuery({
    queryKey: queryKeys.projects.detail(projectId),
    queryFn: () => api.getProject(projectId),
  })
  const threads = useQuery({ queryKey: queryKeys.projects.availableThreads, queryFn: api.listProjectThreads })
  const annotations = useQuery({
    queryKey: queryKeys.projects.availableAnnotations(projectId, detail.data?.version),
    queryFn: async () =>
      (
        await Promise.all(
          (detail.data?.documents ?? [])
            .filter((d) => d.content_type === 'application/pdf')
            .map((d) => api.listAnnotations(d.document_id)),
        )
      ).flat(),
    enabled: Boolean(detail.data),
  })
  const draftContents = useQuery({
    queryKey: queryKeys.projects.draftsContent(
      projectId,
      detail.data?.documents
        .filter((d) => d.role === 'draft')
        .map((d) => `${d.document_id}:${d.current_revision_id ?? ''}`)
        .join(','),
    ),
    queryFn: async () => {
      const drafts = (detail.data?.documents ?? []).filter((d) => d.role === 'draft')
      return Promise.all(
        drafts.map(async (d) => {
          try {
            const fullDoc = await api.getDocument(d.document_id)
            return { document_id: d.document_id, title: d.document_title, content: fullDoc.content }
          } catch {
            return { document_id: d.document_id, title: d.document_title, content: d.excerpt ?? '' }
          }
        }),
      )
    },
    enabled: Boolean(detail.data),
  })
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.projects.detail(projectId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.projects.root }),
    ])
  }
  const action = useMutation({
    mutationFn: (perform: () => Promise<ProjectDetail | ProjectDocumentItem | void>) => perform(),
    onSuccess: refresh,
  })
  const resumeMutation = useMutation({ mutationFn: () => api.getProject(projectId).then(resume) })
  const back = (
    <Link to="/projects" search={{}}>
      <ArrowLeft size="var(--icon-inline)" aria-hidden="true" /> Projects
    </Link>
  )
  if (!detail.data)
    return (
      <section className="page">
        <PageHeader title="Project" back={back} />
        {detail.isError ? (
          <StateMessage
            kind="error"
            title="The project could not be loaded"
            description={detail.error.message}
            action={<button onClick={() => void detail.refetch()}>Retry</button>}
          />
        ) : (
          <StateMessage kind="loading" title="Loading project" />
        )}
      </section>
    )
  const project = detail.data
  const draft = projectDraft(project)
  const availableThreads = (threads.data ?? []).filter(
    (t) => !project.threads.some((member) => member.thread_id === t.thread_id),
  )
  const availablePassages = (annotations.data ?? []).filter(
    (a) => !project.annotations.some((member) => member.annotation_id === a.annotation_id),
  )
  const update = (updates: Parameters<typeof api.updateProject>[1]) =>
    action.mutate(() => api.updateProject(projectId, { ...updates, expected_version: project.version }))
  const saved = async () => {
    setDialog(null)
    await refresh()
  }
  const snapshot = async () => {
    const root = memberLayout(workbench.root, new Set(project.documents.map((d) => d.document_id)))
    const selectedId = findGroup(root, workbench.activeGroupId)?.activeTabId
    const draft = project.documents.find(
      (d) =>
        d.document_id === selectedId && d.role === 'draft' && d.document_id !== project.brief_document_id,
    )
    for (const doc of project.documents.filter((d) => d.content_type === 'application/pdf')) {
      const page = sessions.getSession(doc.document_id).pdfState?.pageNumber
      if (page && page !== doc.pinned_page)
        await api.updateProjectDocument(projectId, doc.document_id, { pinned_page: page })
    }
    const latest = await api.getProject(projectId)
    const currentThread = localStorage.getItem('sangam.chat-thread.workspace')
    await api.updateProject(projectId, {
      expected_version: latest.version,
      active_document_id: draft?.document_id ?? null,
      active_thread_id: project.threads.some((t) => t.thread_id === currentThread)
        ? currentThread
        : project.active_thread_id,
      workbench_state_json: JSON.stringify({
        schemaVersion: 1,
        root,
        activeGroupId: workbench.activeGroupId,
        recentlyClosed: [],
      }),
    })
  }
  return (
    <section className="page">
      <PageHeader
        title={project.name}
        back={back}
        action={
          <>
            {(draft || project.active_thread_id || project.workbench_state_json) && (
              <button
                className="primary-button"
                disabled={resumeMutation.isPending}
                onClick={() => resumeMutation.mutate()}
              >
                Resume project
              </button>
            )}
            <ActionMenu
              label="Project actions"
              className="icon-button row-menu"
              icon={<MoreHorizontal size="var(--icon-control)" />}
            >
              {(close) => (
                <>
                  <ActionMenuItem
                    onSelect={() => {
                      close()
                      setDialog({ kind: 'edit' })
                    }}
                  >
                    Edit name and purpose
                  </ActionMenuItem>
                  <ActionMenuItem
                    disabled={action.isPending}
                    onSelect={() => {
                      close()
                      action.mutate(snapshot)
                    }}
                  >
                    Save open tabs for resuming
                  </ActionMenuItem>
                  <ActionMenuItem
                    className="danger"
                    onSelect={() => {
                      close()
                      if (confirm('Delete this project? Documents are kept.'))
                        action.mutate(async () => {
                          await api.deleteProject(projectId)
                          await navigate({ to: '/projects', search: {} })
                        })
                    }}
                  >
                    Delete project
                  </ActionMenuItem>
                </>
              )}
            </ActionMenu>
          </>
        }
      />
      {project.description && <p className="project-purpose">{project.description}</p>}
      <ErrorMessage title="The project could not be changed" error={action.error} />
      <ErrorMessage title="The project could not be resumed" error={resumeMutation.error} />
      <section className="page-section" aria-labelledby="project-documents">
        <header>
          <h2 id="project-documents">Documents</h2>
          <button className="secondary-action" onClick={() => setDialog({ kind: 'add-document' })}>
            Add document
          </button>
        </header>
        {project.documents.length > 0 && (
          <ul className="page-list">
            {project.documents.map((doc) => (
              <ProjectDocumentRow
                key={doc.document_id}
                doc={doc}
                drafts={draftContents.data ?? []}
                evidence={evidence}
                isBrief={project.brief_document_id === doc.document_id}
                isCurrentDraft={project.active_document_id === doc.document_id}
                onOpen={() => action.mutate(() => openDocument(doc, undefined, projectId))}
                onEdit={() => setDialog({ kind: 'edit-document', document: doc })}
                onToggleBrief={() => {
                  const isBrief = project.brief_document_id === doc.document_id
                  update({
                    brief_document_id: isBrief ? null : doc.document_id,
                    active_document_id:
                      doc.document_id === project.active_document_id ? null : project.active_document_id,
                  })
                }}
                onSetCurrent={(current) => update({ active_document_id: current ? doc.document_id : null })}
                onReviewed={() =>
                  action.mutate(() =>
                    api.updateProjectDocument(projectId, doc.document_id, {
                      source_revision_id: doc.current_revision_id,
                      expected_version: project.version,
                    }),
                  )
                }
                onRemove={() => action.mutate(() => api.removeProjectDocument(projectId, doc.document_id))}
                onCompare={setComparisonTarget}
              />
            ))}
          </ul>
        )}
      </section>
      <section className="page-section" aria-labelledby="project-chats">
        <header>
          <h2 id="project-chats">Chats</h2>
          <div className="page-section-actions">
            {availableThreads.length > 0 && (
              <button className="secondary-action" onClick={() => setDialog({ kind: 'add-chat' })}>
                Add chat
              </button>
            )}
            <Link className="secondary-action" to="/chat" search={{ project: project.project_id }}>
              Start chat
            </Link>
          </div>
        </header>
        <ErrorMessage title="Chats could not be loaded" error={threads.error} />
        {project.threads.length > 0 && (
          <CappedList>
            {project.threads.map((t) => (
              <li className="list-row" key={t.thread_id}>
                <button
                  className="list-row-open"
                  onClick={() => action.mutate(() => openConversation(t.thread_id))}
                >
                  <span className="list-row-title">{t.title ?? 'Untitled chat'}</span>
                  {t.thread_id === project.active_thread_id && (
                    <span className="list-row-aside">Current chat</span>
                  )}
                  <ChevronRight size="var(--icon-inline)" aria-hidden="true" />
                </button>
                <ActionMenu
                  label={`Actions for ${t.title ?? 'Untitled chat'}`}
                  className="icon-button row-menu"
                  icon={<MoreHorizontal size="var(--icon-control)" />}
                >
                  {(close) => (
                    <>
                      {t.thread_id !== project.active_thread_id && (
                        <ActionMenuItem
                          onSelect={() => {
                            close()
                            update({ active_thread_id: t.thread_id })
                          }}
                        >
                          Make current chat
                        </ActionMenuItem>
                      )}
                      <ActionMenuItem
                        className="danger"
                        onSelect={() => {
                          close()
                          action.mutate(() => api.removeProjectThread(projectId, t.thread_id))
                        }}
                      >
                        Remove from project
                      </ActionMenuItem>
                    </>
                  )}
                </ActionMenu>
              </li>
            ))}
          </CappedList>
        )}
      </section>
      <ErrorMessage title="PDF passages could not be loaded" error={annotations.error} />
      {(project.annotations.length > 0 || availablePassages.length > 0) && (
        <section className="page-section" aria-labelledby="project-passages">
          <header>
            <h2 id="project-passages">PDF passages</h2>
            {availablePassages.length > 0 && (
              <button className="secondary-action" onClick={() => setDialog({ kind: 'add-passage' })}>
                Add passage
              </button>
            )}
          </header>
          {project.annotations.length > 0 && (
            <CappedList>
              {project.annotations.map((a) => (
                <li className="list-row" key={a.annotation_id}>
                  <button
                    className="list-row-open"
                    onClick={() => {
                      const doc = project.documents.find((d) => d.document_id === a.document_id)
                      if (doc)
                        action.mutate(() =>
                          openDocument({ ...doc, pinned_page: a.page_number }, a.annotation_id, projectId),
                        )
                    }}
                  >
                    <span className="list-row-title">{passageName(a)}</span>
                    <span className="list-row-aside">Page {a.page_number}</span>
                    <ChevronRight size="var(--icon-inline)" aria-hidden="true" />
                  </button>
                  <ActionMenu
                    label={`Actions for passage on page ${a.page_number}`}
                    className="icon-button row-menu"
                    icon={<MoreHorizontal size="var(--icon-control)" />}
                  >
                    {(close) => (
                      <ActionMenuItem
                        className="danger"
                        onSelect={() => {
                          close()
                          action.mutate(() => api.removeProjectAnnotation(projectId, a.annotation_id))
                        }}
                      >
                        Remove from project
                      </ActionMenuItem>
                    )}
                  </ActionMenu>
                </li>
              ))}
            </CappedList>
          )}
        </section>
      )}
      {dialog?.kind === 'edit' && (
        <EditProjectDialog
          project={project}
          onClose={() => setDialog(null)}
          onSaved={saved}
          onReload={() => void detail.refetch()}
        />
      )}
      {(dialog?.kind === 'add-document' || dialog?.kind === 'edit-document') && (
        <ProjectDocumentDialog
          project={project}
          document={dialog.kind === 'edit-document' ? dialog.document : undefined}
          onClose={() => setDialog(null)}
          onSaved={saved}
        />
      )}
      {dialog?.kind === 'add-chat' && (
        <AddExistingDialog
          title="Add chat"
          label="Chat"
          options={availableThreads.map((t) => ({ id: t.thread_id, name: t.title ?? 'Untitled chat' }))}
          onClose={() => setDialog(null)}
          onAdd={async (id) => {
            await api.addProjectThread(projectId, id)
            await refresh()
          }}
        />
      )}
      {dialog?.kind === 'add-passage' && (
        <AddExistingDialog
          title="Add passage"
          label="Passage"
          options={availablePassages.map((a) => ({
            id: a.annotation_id,
            name: `Page ${a.page_number}: ${passageName(a)}`,
          }))}
          onClose={() => setDialog(null)}
          onAdd={async (id) => {
            await api.addProjectAnnotation(projectId, id)
            await refresh()
          }}
        />
      )}
      {comparisonTarget && (
        <SourceVersionComparisonModal
          item={comparisonTarget}
          onClose={() => setComparisonTarget(null)}
          onUpdateRevision={async (newRevisionId, newContent) => {
            await api.updateProjectDocument(projectId, comparisonTarget.sourceDocumentId, {
              source_revision_id: newRevisionId,
              expected_version: project.version,
            })
            let evidenceNotice: string | null = null
            if (comparisonTarget.evidenceItem) {
              try {
                const result = await replaceEvidenceRevision(
                  comparisonTarget.evidenceItem.id,
                  newRevisionId,
                  newContent,
                )
                if (result.status === 'passage-not-found') evidenceNotice = EVIDENCE_STAYS_PINNED_MESSAGE
              } catch (error) {
                evidenceNotice = `The saved passage was not updated. ${error instanceof Error ? error.message : String(error)}`
              }
            }
            await refresh()
            if (evidenceNotice) throw new Error(`The project now uses the new version. ${evidenceNotice}`)
          }}
        />
      )}
    </section>
  )
}

function passageName(passage: { selected_text?: string | null; note?: string | null }) {
  return passage.selected_text ?? passage.note ?? 'Highlight'
}
