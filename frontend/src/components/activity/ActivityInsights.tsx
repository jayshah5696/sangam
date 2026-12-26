import { useMutation, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { AlertTriangle, ChevronRight, EllipsisVertical } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { countLabel, outcomeLabel, actionLabel, typeLabel, words } from '../../activityCopy'
import type { ActivitySearch } from '../../activitySearch'
import { api, type ActivitySummary } from '../../api'
import { citationHref } from '../../citationNavigation'
import { queryKeys } from '../../queryKeys'
import { ActionMenu, ActionMenuItem } from '../ActionMenu'
import { StateMessage } from '../ui/StateMessage'
import { useOnlineStatus } from '../../useOnlineStatus'
import { ActivityFilters } from './ActivityFilters'
import { formatDateTime } from '../../formatDateTime'

export function ActivityInsights({
  search,
  summary,
  onSearchChange,
}: {
  search: ActivitySearch
  summary: UseQueryResult<ActivitySummary, Error>
  onSearchChange: (patch: Partial<ActivitySearch>) => void
}) {
  const data = summary.data
  const queryClient = useQueryClient()
  const online = useOnlineStatus()
  const [showAllProblems, setShowAllProblems] = useState(false)
  const [showAcknowledged, setShowAcknowledged] = useState(false)
  const acknowledgement = useMutation({
    mutationFn: async ({ eventId, restore }: { eventId: string; restore: boolean }) => {
      if (restore) await api.restoreActivityProblem(eventId)
      else await api.acknowledgeActivityProblem(eventId)
    },
    onSuccess: () =>
      Promise.all([
        summary.refetch(),
        queryClient.invalidateQueries({ queryKey: queryKeys.activity.accessHealth }),
      ]),
  })
  return (
    <div id="activity-insights-panel" role="tabpanel" aria-label="Activity insights">
      <ActivityFilters search={search} onChange={onSearchChange} />
      {!online && (
        <StateMessage compact kind="offline" title="You are offline. This page may be out of date." />
      )}
      {summary.isLoading && <StateMessage compact kind="loading" title="Loading activity" />}
      {summary.isError && (
        <StateMessage
          compact
          kind="error"
          title="Activity could not be loaded"
          description={summary.error.message}
          action={<button onClick={() => void summary.refetch()}>Retry</button>}
        />
      )}
      {data && (
        <>
          {data.buckets.length === 0 && data.problems.length === 0 && (
            <StateMessage compact kind="empty" title="No activity in this period" />
          )}
          {(data.problems.length > 0 || data.acknowledged_problems.length > 0) && (
            <section className="activity-section" aria-labelledby="needs-attention-title">
              <h2 id="needs-attention-title">Needs attention</h2>
              {data.problems.slice(0, showAllProblems ? undefined : 3).map((problem) => (
                <ActivityProblem
                  key={problem.latest_event_id}
                  problem={problem}
                  pending={
                    acknowledgement.isPending && acknowledgement.variables.eventId === problem.latest_event_id
                  }
                  onAcknowledge={() =>
                    acknowledgement.mutate({ eventId: problem.latest_event_id, restore: false })
                  }
                  onSearchChange={onSearchChange}
                />
              ))}
              {acknowledgement.isError && (
                <StateMessage compact kind="error" title="The change could not be saved. Try again." />
              )}
              <div className="activity-section-actions">
                {data.problems.length > 3 && (
                  <button type="button" onClick={() => setShowAllProblems((current) => !current)}>
                    {showAllProblems
                      ? 'Show fewer'
                      : `Show ${data.attention_count - 3} more${data.problems_truncated ? '+' : ''}`}
                  </button>
                )}
                {data.acknowledged_problems.length > 0 && (
                  <button
                    type="button"
                    aria-expanded={showAcknowledged}
                    onClick={() => setShowAcknowledged((current) => !current)}
                  >
                    {showAcknowledged ? 'Hide' : 'Show'} resolved ({data.acknowledged_problems.length}
                    {data.acknowledged_problems_truncated ? '+' : ''})
                  </button>
                )}
              </div>
              {showAcknowledged &&
                data.acknowledged_problems.map((problem) => (
                  <ActivityProblem
                    key={problem.latest_event_id}
                    problem={problem}
                    acknowledged
                    pending={
                      acknowledgement.isPending &&
                      acknowledgement.variables.eventId === problem.latest_event_id
                    }
                    onAcknowledge={() =>
                      acknowledgement.mutate({ eventId: problem.latest_event_id, restore: true })
                    }
                    onSearchChange={onSearchChange}
                  />
                ))}
            </section>
          )}

          {data.buckets.length > 0 && (
            <section className="activity-section" aria-labelledby="trend-title">
              <h2 id="trend-title">Activity over time</h2>
              <ActivityTrendChart buckets={data.buckets} range={search.range} />
              <details className="activity-trend-table">
                <summary>Show values</summary>
                <table>
                  <thead>
                    <tr>
                      <th>Period</th>
                      {Object.values(outcomeLabel).map((label) => (
                        <th key={label}>{label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.buckets.map((bucket) => (
                      <tr key={bucket.start}>
                        <th>{formatDateTime(bucket.start)}</th>
                        <td>{bucket.accepted}</td>
                        <td>{bucket.denied}</td>
                        <td>{bucket.conflict}</td>
                        <td>{bucket.failed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            </section>
          )}

          <div className="activity-lists">
            <InsightList title="Agents">
              {data.actors.map((actor) => {
                const problems = actor.denied + actor.conflict + actor.failed
                return (
                  <Link
                    key={actor.actor_id}
                    to="/activity"
                    search={{ view: 'activity', range: search.range, actor_id: actor.actor_id }}
                  >
                    <span>{actor.actor_display_name}</span>
                    <small>{countLabel(actor.accepted_changes, 'change')}</small>
                    {problems > 0 && (
                      <small className="activity-problem-label">{countLabel(problems, 'problem')}</small>
                    )}
                    <ChevronRight size="var(--icon-control)" aria-hidden="true" />
                  </Link>
                )
              })}
            </InsightList>
            <DocumentInsight title="Most changed documents" noun="change" rows={data.changed_documents} />
            <DocumentInsight title="Most read documents" noun="read" rows={data.read_documents} />
            <DocumentInsight title="Documents with problems" noun="problem" rows={data.problem_documents} />
          </div>

          {data.publications.length > 0 && (
            <section className="activity-section" aria-labelledby="publication-activity-title">
              <h2 id="publication-activity-title">Publications</h2>
              <PublicationRows publications={data.publications} />
              <div className="activity-section-actions">
                <Link to="/publications">Manage publications</Link>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  )
}

function PublicationRows({ publications }: { publications: ActivitySummary['publications'] }) {
  const [showAll, setShowAll] = useState(false)
  return (
    <>
      {publications.slice(0, showAll ? undefined : listLimit).map((publication) => {
        const title = publication.document_title ?? publication.slug ?? 'Deleted publication'
        return (
          <div key={`${publication.publication_id}:${publication.created_at}`} className="page-row">
            <div>
              {publication.document_id ? (
                <Link to="/documents/$documentId" params={{ documentId: publication.document_id }}>
                  {title}
                </Link>
              ) : (
                <span>{title}</span>
              )}
              <div className="page-row-meta">
                <span>{actionLabel(publication.action, publication.outcome === 'accepted')}</span>
                {publication.outcome !== 'accepted' && (
                  <span className="activity-problem-label">{outcomeLabel[publication.outcome]}</span>
                )}
                <span>{formatDateTime(publication.created_at)}</span>
              </div>
            </div>
            {publication.active && publication.access_policy === 'public' && publication.slug && (
              <Link className="secondary-action" to="/p/$slug" params={{ slug: publication.slug }}>
                Open public page
              </Link>
            )}
          </div>
        )
      })}
      {publications.length > listLimit && (
        <div className="activity-section-actions">
          <button type="button" onClick={() => setShowAll(!showAll)}>
            {showAll ? 'Show fewer' : 'Show more'}
          </button>
        </div>
      )}
    </>
  )
}

/** One problem with the action most likely to fix it. The other ways to look into it are in the menu. */
function ActivityProblem({
  problem,
  acknowledged = false,
  pending,
  onAcknowledge,
  onSearchChange,
}: {
  problem: ActivitySummary['problems'][number]
  acknowledged?: boolean
  pending: boolean
  onAcknowledge: () => void
  onSearchChange: (patch: Partial<ActivitySearch>) => void
}) {
  const navigate = useNavigate()
  const title = {
    access: 'Access denied',
    conflict: 'Document changed at the same time',
    publication: 'Publishing failed',
    failure: 'Action failed',
  }[problem.category]
  const manageAccess = problem.token_id && (
    <Link
      className="secondary-action"
      to="/settings"
      search={{ category: 'agents', destination: problem.token_id }}
    >
      Manage access
    </Link>
  )
  const openPublications = problem.resource_type === 'publication' && (
    <Link className="secondary-action" to="/publications">
      Open publications
    </Link>
  )
  const documentHref =
    problem.resource_type === 'document' && problem.resource_id
      ? citationHref({
          documentId: problem.resource_id,
          revisionId: problem.expected_revision_id ?? undefined,
        })
      : null
  const openDocument = documentHref && (
    <a className="secondary-action" href={documentHref}>
      Open document
    </a>
  )
  const accessFirst = problem.category === 'access'
  const fix = accessFirst
    ? manageAccess || openDocument || openPublications
    : openDocument || openPublications || manageAccess
  return (
    <article className={`activity-problem page-row${acknowledged ? ' acknowledged' : ''}`}>
      <div>
        <h3>
          {!acknowledged && <AlertTriangle size="var(--icon-control)" aria-hidden="true" />}
          {title}
        </h3>
        <p>
          {problem.actor_display_name} tried to {words(problem.action)}{' '}
          {problem.path ? <code>{problem.path}</code> : typeLabel(problem.resource_type)}
        </p>
        <div className="page-row-meta">
          {problem.token_label && <span>{problem.token_label}</span>}
          {problem.count > 1 && <span>{problem.count} times</span>}
          <span>{formatDateTime(problem.latest_at)}</span>
        </div>
      </div>
      <div className="activity-problem-actions">
        {fix}
        <button type="button" disabled={pending} onClick={onAcknowledge}>
          {acknowledged ? 'Reopen' : 'Mark as resolved'}
        </button>
        <ActionMenu
          className="icon-button"
          label={`More for ${title}`}
          icon={<EllipsisVertical size="var(--icon-control)" />}
        >
          {(close) => (
            <>
              <ActionMenuItem
                onSelect={() => {
                  close()
                  onSearchChange({
                    view: 'activity',
                    actor_id: problem.actor_id,
                    token_id: problem.token_id ?? undefined,
                    action: problem.action,
                    resource_type: problem.resource_type,
                    resource_id: problem.resource_id ?? undefined,
                    path: problem.path ?? undefined,
                    error_code: problem.error_code ?? undefined,
                    attention: true,
                  })
                }}
              >
                Show in history
              </ActionMenuItem>
              {openDocument && fix !== openDocument && documentHref && (
                <ActionMenuItem
                  onSelect={() => {
                    close()
                    void navigate({ href: documentHref })
                  }}
                >
                  Open document
                </ActionMenuItem>
              )}
              {manageAccess && fix !== manageAccess && (
                <ActionMenuItem
                  onSelect={() => {
                    close()
                    void navigate({
                      to: '/settings',
                      search: { category: 'agents', destination: problem.token_id ?? undefined },
                    })
                  }}
                >
                  Manage access
                </ActionMenuItem>
              )}
              {openPublications && fix !== openPublications && (
                <ActionMenuItem
                  onSelect={() => {
                    close()
                    void navigate({ to: '/publications' })
                  }}
                >
                  Open publications
                </ActionMenuItem>
              )}
            </>
          )}
        </ActionMenu>
      </div>
    </article>
  )
}

const listLimit = 5

function InsightList({ title, children }: { title: string; children: ReactNode[] }) {
  const [showAll, setShowAll] = useState(false)
  if (children.length === 0) return null
  return (
    <section className="activity-section">
      <h2>{title}</h2>
      <div className="activity-links">{showAll ? children : children.slice(0, listLimit)}</div>
      {children.length > listLimit && (
        <div className="activity-section-actions">
          <button type="button" onClick={() => setShowAll(!showAll)}>
            {showAll ? 'Show fewer' : 'Show more'}
          </button>
        </div>
      )}
    </section>
  )
}

function DocumentInsight({
  title,
  noun,
  rows,
}: {
  title: string
  noun: string
  rows: ActivitySummary['changed_documents']
}) {
  return (
    <InsightList title={title}>
      {rows.map((row) => (
        <Link key={row.document_id} to="/documents/$documentId" params={{ documentId: row.document_id }}>
          <span>{row.title ?? row.historical_path ?? 'Deleted document'}</span>
          <small className={noun === 'problem' ? 'activity-problem-label' : undefined}>
            {countLabel(row.count, noun)}
          </small>
          <ChevronRight size="var(--icon-control)" aria-hidden="true" />
        </Link>
      ))}
    </InsightList>
  )
}

/** Completed work and problems per day. Marks show only days with activity. */
function ActivityTrendChart({
  buckets,
  range,
}: {
  buckets: ActivitySummary['buckets']
  range: ActivitySearch['range']
}) {
  const points = fillDailyBuckets(buckets, range)
  const series = [
    { name: 'accepted', label: 'Completed', values: points.map((point) => point.accepted) },
    {
      name: 'problems',
      label: 'Problems',
      values: points.map((point) => point.denied + point.conflict + point.failed),
    },
  ].filter(({ values }) => values.some((value) => value > 0))
  const maximum = Math.max(1, ...series.flatMap(({ values }) => values))
  const x = (index: number) => (points.length > 1 ? (index / (points.length - 1)) * 100 : 50)
  const y = (value: number) => 100 - (value / maximum) * 100
  return (
    <figure className="activity-chart">
      <figcaption>
        {series.map(({ name, label }) => (
          <span key={name}>
            <i className={name} />
            {label}
          </span>
        ))}
      </figcaption>
      <div className="activity-chart-axis" aria-hidden="true">
        <span>{maximum.toLocaleString()}</span>
        <span>0</span>
      </div>
      <div className="activity-chart-plot">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img">
          <title>Completed work and problems over time</title>
          {series.map(({ name, values }) => (
            <polyline
              key={name}
              className={name}
              points={values.map((value, index) => `${x(index)},${y(value)}`).join(' ')}
            />
          ))}
        </svg>
        {series.map(({ name, label, values }) =>
          values.map(
            (value, index) =>
              value > 0 && (
                <i
                  key={`${name}-${index}`}
                  className={name}
                  title={`${formatBucketDate(points[index]?.start)}: ${value} ${label.toLowerCase()}`}
                  style={{ left: `${x(index)}%`, top: `${y(value)}%` }}
                />
              ),
          ),
        )}
      </div>
      <div className="activity-chart-dates">
        <span>{formatBucketDate(points[0]?.start)}</span>
        {points.length > 1 && <span>{formatBucketDate(points.at(-1)?.start)}</span>}
      </div>
    </figure>
  )
}

function formatBucketDate(value: string | undefined): string {
  return value
    ? new Date(value).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        timeZone: 'UTC',
      })
    : ''
}

function fillDailyBuckets(
  buckets: ActivitySummary['buckets'],
  range: ActivitySearch['range'],
): ActivitySummary['buckets'] {
  const days = range === '7d' ? 7 : range === '30d' ? 30 : 0
  if (days === 0 || buckets.some((bucket) => !bucket.start.includes('T00:00:00'))) return buckets
  const byDay = new Map(buckets.map((bucket) => [bucket.start.slice(0, 10), bucket]))
  const end = new Date()
  end.setUTCHours(0, 0, 0, 0)
  return Array.from({ length: days }, (_, index) => {
    const date = new Date(end)
    date.setUTCDate(end.getUTCDate() - (days - index - 1))
    const start = date.toISOString().replace('.000Z', 'Z')
    return byDay.get(start.slice(0, 10)) ?? { start, accepted: 0, denied: 0, conflict: 0, failed: 0 }
  })
}
