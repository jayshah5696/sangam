import { useEffect, useState } from 'react'
import { ChevronRight, MoreHorizontal } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { api, type Assignment, type ProjectDetail } from '../../api'
import { citationHref } from '../../citationNavigation'
import { ActionMenu, ActionMenuItem } from '../ActionMenu'
import { CappedList } from '../ui/CappedList'
import { InfoTip } from '../ui/InfoTip'
import { StateMessage } from '../ui/StateMessage'
import { ProjectDialog } from './ProjectDialog'
import { queryKeys } from '../../queryKeys'

type ProjectDocument = ProjectDetail['documents'][number]

const statusLabel = {
  queued: 'Queued',
  running: 'Running',
  paused: 'Paused',
  stopped: 'Stopped',
  completed: 'Done',
  failed: 'Failed',
  exhausted: 'Limit reached',
} satisfies Record<Assignment['status'], string>

type BriefingChange = Awaited<ReturnType<typeof api.projectBriefing>>['changes'][number]

const changeLabel = {
  source_changed: 'Source updated',
  document_changed: 'Edited',
  applied_edit: 'Suggested edit applied',
  pending_proposal: 'Suggested edit',
} satisfies Record<BriefingChange['kind'], string>

const timeLimits = [
  { seconds: 60, label: '1 minute' },
  { seconds: 180, label: '3 minutes' },
  { seconds: 300, label: '5 minutes' },
  { seconds: 600, label: '10 minutes' },
] as const

/** One review as a compact row: status, spending, and the controls that apply to its state. */
export function AssignmentStatus({ assignment }: { assignment: Assignment }) {
  const client = useQueryClient()
  const [steering, setSteering] = useState<string | null>(null)
  const [key, setKey] = useState(() => crypto.randomUUID())
  const control = useMutation({
    mutationFn: (action: 'steer' | 'pause' | 'resume' | 'stop') =>
      api.controlAssignment(
        assignment.assignment_id,
        action,
        action === 'steer' ? (steering ?? '') : '',
        key,
      ),
    onSuccess: async () => {
      setKey(crypto.randomUUID())
      setSteering(null)
      await client.invalidateQueries({ queryKey: queryKeys.assignments.root })
      await client.invalidateQueries({ queryKey: queryKeys.assignments.detailRoot })
      await client.invalidateQueries({ queryKey: queryKeys.assignments.forDocumentRoot })
    },
  })
  const active = assignment.status === 'running' || assignment.status === 'queued'
  const resumable = assignment.status === 'paused' || assignment.status === 'failed'
  const terminal = assignment.status === 'stopped' || assignment.status === 'exhausted'
  const failed = assignment.status === 'failed' || assignment.status === 'exhausted'
  return (
    <article className="assignment-row">
      <div className="assignment-row-main">
        <div className="assignment-row-header">
          <p>{assignment.instructions}</p>
          <span className={failed ? 'scope-badge assignment-failed' : 'assignment-status'}>
            {statusLabel[assignment.status]}
          </span>
        </div>
        {assignment.max_budget_cents ? (
          <p className="assignment-status">
            Spent ${(assignment.consumed_budget_cents / 100).toFixed(2)} of $
            {(assignment.max_budget_cents / 100).toFixed(2)}
          </p>
        ) : null}
        {assignment.needs_judgment && (
          <div className="assignment-section">
            <h4>Needs your judgment</h4>
            <p>{assignment.needs_judgment}</p>
            <button
              className="secondary-action"
              aria-expanded={steering !== null}
              onClick={() => setSteering((s) => (s === null ? '' : null))}
            >
              Respond
            </button>
          </div>
        )}
        {assignment.current_finding && (
          <div className="assignment-section">
            <h4>Current finding</h4>
            <p>{assignment.current_finding}</p>
          </div>
        )}
        {assignment.working_on && (
          <div className="assignment-section">
            <h4>Working on</h4>
            <p>{assignment.working_on}</p>
          </div>
        )}
        {assignment.produced_artifacts.length > 0 && (
          <div className="assignment-section">
            <h4>Created</h4>
            <ul>
              {assignment.produced_artifacts.map((name, i) => (
                <li key={i}>{name}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <div className="assignment-row-actions">
        {assignment.artifact_ids.map((id) => (
          <Link key={id} className="secondary-action" to="/documents/$documentId" params={{ documentId: id }}>
            Open findings
          </Link>
        ))}
        {assignment.proposal_ids.map((id) => (
          <a key={id} className="secondary-action" href={`/review#proposal-${id}`}>
            Review suggested edit
          </a>
        ))}
        {!terminal && (
          <>
            {active && (
              <button
                className="secondary-action"
                disabled={control.isPending}
                onClick={() => control.mutate('pause')}
              >
                Pause
              </button>
            )}
            {resumable && (
              <button
                className="secondary-action"
                disabled={control.isPending}
                onClick={() => control.mutate('resume')}
              >
                Resume
              </button>
            )}
            <ActionMenu
              label="Review actions"
              className="icon-button row-menu"
              icon={<MoreHorizontal size="var(--icon-control)" />}
            >
              {(close) => (
                <>
                  <ActionMenuItem
                    onSelect={() => {
                      setSteering('')
                      close()
                    }}
                  >
                    Add guidance
                  </ActionMenuItem>
                  <ActionMenuItem
                    className="danger"
                    disabled={control.isPending}
                    onSelect={() => {
                      control.mutate('stop')
                      close()
                    }}
                  >
                    Stop
                  </ActionMenuItem>
                </>
              )}
            </ActionMenu>
          </>
        )}
      </div>
      {assignment.error && (
        <StateMessage compact kind="error" title="The review did not finish" description={assignment.error} />
      )}
      {!terminal && steering !== null && (
        <form
          className="assignment-steer"
          onSubmit={(event) => {
            event.preventDefault()
            control.mutate('steer')
          }}
        >
          <input
            aria-label="Guidance for the review"
            className="project-modal-input"
            value={steering}
            maxLength={4000}
            autoFocus
            onChange={(event) => setSteering(event.target.value)}
          />
          <button className="secondary-action" disabled={!steering.trim() || control.isPending}>
            Send
          </button>
        </form>
      )}
      {control.isError && (
        <StateMessage
          compact
          kind="error"
          title="The review could not be changed"
          description={control.error.message}
        />
      )}
    </article>
  )
}

/**
 * What changed in the project since the last marked visit. Updated sources stay listed until
 * someone marks them reviewed. Suggested edits have their own row on Home.
 */
export function ProjectBriefing({
  project,
  updatedSources,
  onOpenDocument,
}: {
  project: ProjectDetail
  updatedSources: ProjectDocument[]
  onOpenDocument: (doc: ProjectDocument) => void
}) {
  const client = useQueryClient()
  const [key, setKey] = useState(() => crypto.randomUUID())
  const briefing = useQuery({
    queryKey: queryKeys.projects.briefing(project.project_id),
    queryFn: () => api.projectBriefing(project.project_id),
  })
  const visit = useMutation({
    mutationFn: () => api.recordProjectVisit(project.project_id, key),
    onSuccess: async () => {
      setKey(crypto.randomUUID())
      await client.invalidateQueries({ queryKey: queryKeys.projects.briefing(project.project_id) })
    },
  })
  const needsBaseline = briefing.data?.since === null
  useEffect(() => {
    if (needsBaseline && visit.isIdle) visit.mutate()
  }, [needsBaseline, visit])
  const updatedIds = new Set(updatedSources.map((d) => d.document_id))
  const changes = (briefing.data?.changes ?? []).filter(
    (change) => change.kind !== 'pending_proposal' && !updatedIds.has(change.document_id),
  )
  if (briefing.isPending) return null
  if (!briefing.isError && updatedSources.length === 0 && changes.length === 0) {
    return null
  }
  return (
    <section className="page-section" aria-label="Since your last visit">
      <header>
        <h2>Since your last visit</h2>
        {changes.length > 0 && (
          <button className="secondary-action" disabled={visit.isPending} onClick={() => visit.mutate()}>
            Mark as seen
          </button>
        )}
      </header>
      {briefing.isError && (
        <StateMessage
          compact
          kind="error"
          title="Changes could not be loaded"
          description={briefing.error.message}
          action={
            <button className="secondary-action" onClick={() => void briefing.refetch()}>
              Retry
            </button>
          }
        />
      )}
      <CappedList>
        {[
          ...updatedSources.map((doc) => (
            <li key={doc.document_id} className="list-row">
              <button className="list-row-open" onClick={() => onOpenDocument(doc)}>
                <span className="list-row-title">{doc.document_title}</span>
                <span className="list-row-aside">Source updated</span>
                <ChevronRight size="var(--icon-inline)" aria-hidden="true" />
              </button>
            </li>
          )),
          ...changes.map((change, index) => (
            <li key={`${change.kind}-${change.document_id}-${index}`} className="list-row">
              <a
                className="list-row-open"
                href={citationHref({ documentId: change.document_id, revisionId: change.revision_id })}
              >
                <span className="list-row-title">{change.title}</span>
                <span className="list-row-aside">{changeLabel[change.kind]}</span>
                <ChevronRight size="var(--icon-inline)" aria-hidden="true" />
              </a>
              {change.previous_revision_id && (
                <a
                  className="secondary-action"
                  href={`/documents/${change.document_id}?revision=${change.previous_revision_id}`}
                  aria-label={`Previous version of ${change.title}`}
                >
                  Previous version
                </a>
              )}
            </li>
          )),
        ]}
      </CappedList>
      {briefing.data?.truncated && <p className="small-muted">Only the latest 100 changes are listed.</p>}
      {visit.isError && (
        <StateMessage
          compact
          kind="error"
          title="Changes could not be marked as seen"
          description={visit.error.message}
        />
      )}
    </section>
  )
}

/** Project reviews: a start button and one row per review. */
export function ProjectReviews({ project }: { project: ProjectDetail }) {
  const [starting, setStarting] = useState(false)
  const assignments = useQuery({
    queryKey: queryKeys.assignments.forProject(project.project_id),
    queryFn: () => api.listAssignments(project.project_id),
    refetchInterval: (query) =>
      query.state.data?.some((a) => a.status === 'running' || a.status === 'queued') ? 1500 : false,
  })
  return (
    <section className="page-section" aria-label="Project reviews">
      <header>
        <div className="page-section-title">
          <h2>Reviews</h2>
          <InfoTip label="About reviews">
            An agent checks the claims in your drafts against your sources. Only you see the findings.
          </InfoTip>
        </div>
        <button className="secondary-action" onClick={() => setStarting(true)}>
          Start review
        </button>
      </header>
      {assignments.isError && (
        <StateMessage
          compact
          kind="error"
          title="Reviews could not be loaded"
          description={assignments.error.message}
        />
      )}
      {assignments.data?.map((assignment) => (
        <AssignmentStatus key={assignment.assignment_id} assignment={assignment} />
      ))}
      {starting && <StartReviewDialog project={project} onClose={() => setStarting(false)} />}
    </section>
  )
}

function StartReviewDialog({ project, onClose }: { project: ProjectDetail; onClose: () => void }) {
  const client = useQueryClient()
  const [instructions, setInstructions] = useState(
    'Find the weakest supported claim, strongest counterexample, and missing experiment.',
  )
  const [selected, setSelected] = useState(() =>
    project.documents.filter((doc) => doc.role !== 'output').map((doc) => doc.document_id),
  )
  const [seconds, setSeconds] = useState(180)
  const [key] = useState(() => crypto.randomUUID())
  const start = useMutation({
    mutationFn: () =>
      api.createAssignment(
        project.project_id,
        {
          instructions,
          document_ids: selected,
          max_steps: 3,
          max_seconds: seconds,
          resume_after_restart: true,
        },
        key,
      ),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: queryKeys.assignments.forProject(project.project_id) })
      onClose()
    },
  })
  return (
    <ProjectDialog title="Start review" onClose={onClose}>
      <form
        className="project-modal-form"
        onSubmit={(event) => {
          event.preventDefault()
          start.mutate()
        }}
      >
        <label className="project-modal-field">
          What should the review look for?
          <textarea
            className="project-modal-textarea"
            value={instructions}
            maxLength={4000}
            onChange={(event) => setInstructions(event.target.value)}
          />
        </label>
        <div className="project-modal-field" role="group" aria-labelledby="start-review-documents">
          <span id="start-review-documents">Documents</span>
          <div className="project-assignment-sources">
            {project.documents.map((doc) => (
              <label key={doc.document_id} className="project-assignment-source">
                <input
                  type="checkbox"
                  checked={selected.includes(doc.document_id)}
                  onChange={(event) =>
                    setSelected(
                      event.target.checked
                        ? [...selected, doc.document_id]
                        : selected.filter((id) => id !== doc.document_id),
                    )
                  }
                />
                <span>{doc.document_title}</span>
              </label>
            ))}
          </div>
        </div>
        <label className="project-modal-field">
          Time limit
          <select
            className="project-modal-select"
            value={seconds}
            onChange={(event) => setSeconds(Number(event.target.value))}
          >
            {timeLimits.map((limit) => (
              <option key={limit.seconds} value={limit.seconds}>
                {limit.label}
              </option>
            ))}
          </select>
        </label>
        {start.isError && (
          <StateMessage
            compact
            kind="error"
            title="Review was not started"
            description={start.error.message}
          />
        )}
        <div className="dialog-actions">
          <button type="button" className="secondary-action" onClick={onClose}>
            Cancel
          </button>
          <button
            className="primary-button"
            disabled={
              start.isPending || !instructions.trim() || selected.length === 0 || selected.length > 40
            }
          >
            Start review
          </button>
        </div>
      </form>
    </ProjectDialog>
  )
}
