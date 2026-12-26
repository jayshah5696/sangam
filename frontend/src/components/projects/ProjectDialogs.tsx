import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  api,
  projectRoleSchema,
  type ProjectDetail,
  type ProjectDocumentItem,
  type ProjectRole,
} from '../../api'
import { StateMessage } from '../ui/StateMessage'
import { queryKeys } from '../../queryKeys'
import { ProjectDialog } from './ProjectDialog'
import { projectRoleLabels } from './projectRoles'

export function ErrorMessage({ title, error }: { title: string; error: Error | null }) {
  return error ? <StateMessage compact kind="error" title={title} description={error.message} /> : null
}

export function CreateProjectDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void
  onCreated: (project: ProjectDetail) => void
}) {
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [key] = useState(() => crypto.randomUUID())
  const mutation = useMutation({
    mutationFn: () => api.createProject({ name: name.trim(), description: description.trim() || null }, key),
    onSuccess: async (p) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.projects.root }),
        queryClient.invalidateQueries({ queryKey: queryKeys.documents.root }),
      ])
      onCreated(p)
    },
  })
  return (
    <ProjectDialog title="Create project" onClose={onClose}>
      <form
        className="project-modal-form"
        onSubmit={(event) => {
          event.preventDefault()
          mutation.mutate()
        }}
      >
        <label className="project-modal-field">
          Name
          <input
            autoFocus
            required
            maxLength={120}
            className="project-modal-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="project-modal-field">
          Purpose
          <textarea
            className="project-modal-textarea"
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <ErrorMessage title="The project could not be created" error={mutation.error} />
        <div className="dialog-actions">
          <button type="button" className="secondary-action" onClick={onClose}>
            Cancel
          </button>
          <button className="primary-button" disabled={mutation.isPending || !name.trim()}>
            Create project
          </button>
        </div>
      </form>
    </ProjectDialog>
  )
}

/** A failed save usually means the project changed elsewhere, so the error offers a reload that keeps the typed text. */
export function EditProjectDialog({
  project,
  onClose,
  onSaved,
  onReload,
}: {
  project: ProjectDetail
  onClose: () => void
  onSaved: () => Promise<void>
  onReload: () => void
}) {
  const [name, setName] = useState(project.name)
  const [description, setDescription] = useState(project.description ?? '')
  const mutation = useMutation({
    mutationFn: () =>
      api.updateProject(project.project_id, {
        name: name.trim(),
        description: description.trim() || null,
        expected_version: project.version,
      }),
    onSuccess: onSaved,
  })
  return (
    <ProjectDialog title="Edit project" onClose={onClose}>
      <form
        className="project-modal-form"
        onSubmit={(event) => {
          event.preventDefault()
          mutation.mutate()
        }}
      >
        <label className="project-modal-field">
          Name
          <input
            autoFocus
            required
            maxLength={120}
            className="project-modal-input"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="project-modal-field">
          Purpose
          <textarea
            className="project-modal-textarea"
            maxLength={2000}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        {mutation.isError && (
          <StateMessage
            compact
            kind="error"
            title="The project could not be saved"
            description={mutation.error.message}
            action={
              <button type="button" onClick={onReload}>
                Reload project
              </button>
            }
          />
        )}
        <div className="dialog-actions">
          <button type="button" className="secondary-action" onClick={onClose}>
            Cancel
          </button>
          <button className="primary-button" disabled={mutation.isPending || !name.trim()}>
            Save changes
          </button>
        </div>
      </form>
    </ProjectDialog>
  )
}

/** Adds a document to the project, or edits how `document` is used in it. */
export function ProjectDocumentDialog({
  project,
  document,
  onClose,
  onSaved,
}: {
  project: ProjectDetail
  document?: ProjectDocumentItem
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const [documentId, setDocumentId] = useState(document?.document_id ?? '')
  const [role, setRole] = useState<ProjectRole>(document?.role ?? 'source')
  const [notes, setNotes] = useState(document?.notes ?? '')
  const [page, setPage] = useState(document?.pinned_page?.toString() ?? '')
  const docs = useQuery({
    queryKey: queryKeys.documents.all,
    queryFn: api.listDocuments,
    enabled: !document,
  })
  const available =
    docs.data?.filter((d) => !project.documents.some((member) => member.document_id === d.document_id)) ?? []
  const contentType =
    document?.content_type ?? available.find((d) => d.document_id === documentId)?.content_type
  const mutation = useMutation({
    mutationFn: () => {
      const use = { role, notes: notes || null, pinned_page: page ? Number(page) : null }
      return document
        ? api.updateProjectDocument(project.project_id, documentId, {
            ...use,
            expected_version: project.version,
          })
        : api.addProjectDocument(project.project_id, { document_id: documentId, ...use })
    },
    onSuccess: onSaved,
  })
  return (
    <ProjectDialog title={document ? `Edit ${document.document_title}` : 'Add document'} onClose={onClose}>
      <form
        className="project-modal-form"
        onSubmit={(event) => {
          event.preventDefault()
          mutation.mutate()
        }}
      >
        {!document && (
          <label className="project-modal-field">
            Document
            <select
              className="project-modal-select"
              required
              value={documentId}
              onChange={(event) => setDocumentId(event.target.value)}
            >
              <option value="">
                {docs.isPending
                  ? 'Loading documents'
                  : docs.isSuccess && available.length === 0
                    ? 'Every document is already in this project'
                    : 'Choose a document'}
              </option>
              {available.map((d) => (
                <option key={d.document_id} value={d.document_id}>
                  {d.title}
                </option>
              ))}
            </select>
          </label>
        )}
        <ErrorMessage title="Documents could not be loaded" error={docs.error} />
        <label className="project-modal-field">
          Role
          <select
            className="project-modal-select"
            value={role}
            onChange={(event) => setRole(projectRoleSchema.parse(event.target.value))}
          >
            {projectRoleSchema.options.map((option) => (
              <option key={option} value={option}>
                {projectRoleLabels[option]}
              </option>
            ))}
          </select>
        </label>
        {contentType === 'application/pdf' && (
          <label className="project-modal-field">
            Open at page
            <input
              className="project-modal-input"
              type="number"
              min={1}
              value={page}
              onChange={(event) => setPage(event.target.value)}
            />
          </label>
        )}
        <label className="project-modal-field">
          Notes
          <textarea
            className="project-modal-textarea"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
          />
        </label>
        <ErrorMessage
          title={document ? 'The changes could not be saved' : 'The document could not be added'}
          error={mutation.error}
        />
        <div className="dialog-actions">
          <button type="button" className="secondary-action" onClick={onClose}>
            Cancel
          </button>
          <button className="primary-button" disabled={mutation.isPending || !documentId}>
            {document ? 'Save changes' : 'Add document'}
          </button>
        </div>
      </form>
    </ProjectDialog>
  )
}

/** Adds one existing thing, chosen from a list, to the project. */
export function AddExistingDialog({
  title,
  label,
  options,
  onAdd,
  onClose,
}: {
  title: string
  label: string
  options: { id: string; name: string }[]
  onAdd: (id: string) => Promise<void>
  onClose: () => void
}) {
  const [id, setId] = useState('')
  const mutation = useMutation({ mutationFn: () => onAdd(id), onSuccess: onClose })
  return (
    <ProjectDialog title={title} onClose={onClose}>
      <form
        className="project-modal-form"
        onSubmit={(event) => {
          event.preventDefault()
          mutation.mutate()
        }}
      >
        <label className="project-modal-field">
          {label}
          <select
            className="project-modal-select"
            required
            value={id}
            onChange={(event) => setId(event.target.value)}
          >
            <option value="">Choose one</option>
            {options.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </select>
        </label>
        <ErrorMessage title={`${label} could not be added`} error={mutation.error} />
        <div className="dialog-actions">
          <button type="button" className="secondary-action" onClick={onClose}>
            Cancel
          </button>
          <button className="primary-button" disabled={mutation.isPending || !id}>
            {title}
          </button>
        </div>
      </form>
    </ProjectDialog>
  )
}
