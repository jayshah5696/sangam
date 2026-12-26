import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { actionLabel, countLabel, outcomeLabel, typeLabel, words } from '../../activityCopy'
import { groupActivityEvents } from '../../activityGrouping'
import type { ActivitySearch } from '../../activitySearch'
import { api, type ActivityFilters, type OperationEvent } from '../../api'
import { citationHref } from '../../citationNavigation'
import { CopyButton } from '../ui/CopyButton'
import { StateMessage } from '../ui/StateMessage'
import { useOnlineStatus } from '../../useOnlineStatus'
import { ActivityFilters as FilterControls } from './ActivityFilters'
import { queryKeys } from '../../queryKeys'
import { formatDateTime } from '../../formatDateTime'

const pageSize = 50

export function ActivityHistory({
  search,
  filters,
  invalidRange,
  refreshKey,
  onSearchChange,
}: {
  search: ActivitySearch
  filters: ActivityFilters
  invalidRange: boolean
  refreshKey: number
  onSearchChange: (patch: Partial<ActivitySearch>) => void
}) {
  const events = useQuery({
    queryKey: queryKeys.activity.list(filters, search.page, refreshKey),
    queryFn: () => api.listActivity(filters, pageSize, (search.page - 1) * pageSize),
    enabled: !invalidRange,
    placeholderData: keepPreviousData,
  })
  const groups = groupActivityEvents(events.data ?? [])
  const online = useOnlineStatus()

  return (
    <div id="activity-activity-panel" role="tabpanel" aria-label="Activity history">
      <FilterControls search={search} onChange={onSearchChange} />
      {!online && (
        <StateMessage compact kind="offline" title="You are offline. This list may be out of date." />
      )}
      <section aria-live="polite" aria-busy={events.isFetching}>
        {groups.map((group) => (
          <OperationGroup key={group[0]?.operation_id} events={group} onSearchChange={onSearchChange} />
        ))}
        {events.isLoading && <StateMessage compact kind="loading" title="Loading activity" />}
        {events.isError && (
          <StateMessage
            compact
            kind="error"
            title="Activity could not be loaded"
            description={events.error.message}
            action={<button onClick={() => void events.refetch()}>Retry</button>}
          />
        )}
        {!invalidRange && events.data?.length === 0 && (
          <StateMessage compact kind="empty" title="No matching activity" />
        )}
      </section>
      {(search.page > 1 || (events.data?.length ?? 0) === pageSize) && (
        <nav className="activity-pagination" aria-label="Activity pages">
          <button
            type="button"
            className="icon-button"
            aria-label="Previous"
            title="Previous page"
            disabled={search.page === 1}
            onClick={() => onSearchChange({ page: search.page - 1 })}
          >
            <ChevronLeft size="var(--icon-control)" />
          </button>
          <span>Page {search.page}</span>
          <button
            type="button"
            className="icon-button"
            aria-label="Next"
            title="Next page"
            disabled={(events.data?.length ?? 0) < pageSize}
            onClick={() => onSearchChange({ page: search.page + 1 })}
          >
            <ChevronRight size="var(--icon-control)" />
          </button>
        </nav>
      )}
    </div>
  )
}

function OperationGroup({
  events,
  onSearchChange,
}: {
  events: OperationEvent[]
  onSearchChange: (patch: Partial<ActivitySearch>) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const first = events[0]
  if (!first) return null
  const problems = [
    ...new Set(
      events.filter((event) => event.outcome !== 'accepted').map((event) => outcomeLabel[event.outcome]),
    ),
  ]
  const actions = [...new Set(events.map((event) => event.action))]
  const types = [...new Set(events.map((event) => event.resource_type))]
  const paths = [...new Set(events.map((event) => event.path).filter(Boolean))]

  const tookEffect = (action: string) =>
    events.some((event) => event.action === action && event.outcome === 'accepted')
  return (
    <article className="activity-operation">
      <button
        type="button"
        className="activity-operation-summary"
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
      >
        <span className="activity-operation-title">
          {actions.map((action) => actionLabel(action, tookEffect(action))).join(', ')}{' '}
          {types.map(typeLabel).join(', ')}
        </span>
        <span className="page-row-meta">
          <span>{first.actor_display_name}</span>
          {paths.length > 0 && (
            <span>{paths.length === 1 ? paths[0] : countLabel(paths.length, 'file')}</span>
          )}
          {problems.map((problem) => (
            <span key={problem} className="activity-problem-label">
              {problem}
            </span>
          ))}
        </span>
        <time dateTime={first.created_at}>{formatDateTime(first.created_at)}</time>
        <ChevronDown size="var(--icon-control)" aria-hidden="true" />
      </button>
      {expanded && (
        <div className="activity-operation-events">
          {events.map((event) => (
            <EventRow key={event.event_id} event={event} />
          ))}
          <div className="activity-operation-actions">
            <button type="button" onClick={() => onSearchChange({ operation_id: first.operation_id })}>
              Show only this operation
            </button>
            <CopyButton label="Copy operation ID" value={first.operation_id}>
              Copy operation ID
            </CopyButton>
          </div>
        </div>
      )}
    </article>
  )
}

function EventRow({ event }: { event: OperationEvent }) {
  const isDocument = event.resource_id && event.resource_type === 'document'
  const facts: Array<[string, string]> = []
  if (event.token_label) facts.push(['Access token', event.token_label])
  if (event.details.via?.startsWith('chat-')) facts.push(['Made through', 'Chat'])
  if (event.details.approved_by) facts.push(['Approved by', event.details.approved_by])
  if (event.error_code) facts.push(['Reason', words(event.error_code)])
  for (const [key, value] of Object.entries(event.details))
    if (key !== 'via' && key !== 'approved_by')
      facts.push([words(key).replace(/^./, (letter) => letter.toUpperCase()), String(value)])
  const ids: Array<[string, string]> = []
  if (event.resource_id) ids.push(['ID', event.resource_id])
  if (event.revision_id) ids.push(['Version ID', event.revision_id])
  return (
    <div className={`activity-event ${event.outcome}`}>
      <div className="activity-event-heading">
        <strong>
          {actionLabel(event.action, event.outcome === 'accepted')} {typeLabel(event.resource_type)}
        </strong>
        {event.outcome !== 'accepted' && (
          <span className="activity-problem-label">{outcomeLabel[event.outcome]}</span>
        )}
        {isDocument && event.resource_id && (
          <Link to="/documents/$documentId" params={{ documentId: event.resource_id }}>
            Open document
          </Link>
        )}
        {isDocument && event.resource_id && event.revision_id && (
          <a href={citationHref({ documentId: event.resource_id, revisionId: event.revision_id })}>
            Open this version
          </a>
        )}
        {event.token_id && (
          <Link to="/settings" search={{ category: 'agents', destination: event.token_id }}>
            Manage access
          </Link>
        )}
        {event.resource_type === 'publication' && <Link to="/publications">Open publications</Link>}
      </div>
      <dl>
        {event.path && (
          <div>
            <dt>Path</dt>
            <dd>
              <code>{event.path}</code>
            </dd>
          </div>
        )}
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
        {ids.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              <code>{value}</code>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
