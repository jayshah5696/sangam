import type { ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { api, type ProjectDetail } from '../../api'
import { CappedList } from '../ui/CappedList'
import { StateMessage } from '../ui/StateMessage'
import { projectDraft, useProjectResume } from '../../projectResume'
import { ProjectBriefing, ProjectReviews } from './ProjectAssignments'
import { projectRoleLabels } from './projectRoles'
import { plainExcerpt } from '../../plainExcerpt'

/** The selected project's work on Home: what to resume, what changed, and its other documents. */
export function ProjectHome({ project, suggestions }: { project: ProjectDetail; suggestions: ReactNode }) {
  const { resume, openDocument } = useProjectResume()
  const resumeMutation = useMutation({
    mutationFn: () => api.getProject(project.project_id).then(resume),
  })
  const draft = projectDraft(project)
  const thread = project.threads.find((t) => t.thread_id === project.active_thread_id)
  const excerpt = plainExcerpt(draft?.excerpt ?? '')
  const others = project.documents.filter(
    (d) => d.document_id !== draft?.document_id && d.document_id !== project.brief_document_id,
  )
  return (
    <>
      <section className="home-resume" aria-label="Resume">
        {(draft || thread) && (
          <div>
            <h2>{draft?.document_title ?? thread?.title ?? 'Chat'}</h2>
            {excerpt && <p>{excerpt}</p>}
          </div>
        )}
        {draft || project.active_thread_id ? (
          <button
            className="primary-button"
            disabled={resumeMutation.isPending}
            onClick={() => resumeMutation.mutate()}
          >
            {draft ? 'Resume draft' : 'Resume chat'}
          </button>
        ) : (
          <Link className="primary-button" to="/projects" search={{ project: project.project_id }}>
            Add documents
          </Link>
        )}
      </section>
      {resumeMutation.isError && (
        <StateMessage
          compact
          kind="error"
          title="Could not resume project"
          description={resumeMutation.error.message}
        />
      )}
      {suggestions}
      <ProjectBriefing
        project={project}
        updatedSources={project.documents.filter((d) => d.role === 'source' && d.source_updated)}
        onOpenDocument={(d) => void openDocument(d, undefined, project.project_id)}
      />
      {others.length > 0 && (
        <section className="page-section" aria-labelledby="home-project-documents">
          <h2 id="home-project-documents">Project documents</h2>
          <CappedList>
            {others.map((d) => (
              <li key={d.document_id} className="list-row">
                <button
                  className="list-row-open"
                  onClick={() => void openDocument(d, undefined, project.project_id)}
                >
                  <span className="list-row-title">{d.document_title}</span>
                  <span className="list-row-aside">{projectRoleLabels[d.role]}</span>
                  <ChevronRight size="var(--icon-inline)" aria-hidden="true" />
                </button>
              </li>
            ))}
          </CappedList>
        </section>
      )}
      <ProjectReviews project={project} />
    </>
  )
}
