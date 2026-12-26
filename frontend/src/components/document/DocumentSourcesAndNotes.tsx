import { useQuery } from '@tanstack/react-query'
import { Link, useSearch } from '@tanstack/react-router'
import { api, type Document, type DocumentSummary, type ProjectDetail } from '../../api'
import { queryKeys } from '../../queryKeys'
import { InfoTip } from '../ui/InfoTip'

interface DocumentSourcesAndNotesProps {
  document: Document
  enabled?: boolean
}

type Row = { id: string; title: string; text?: string | null; detail?: string | null }

/** Project sources, project notes, and the documents that link here. Shows only the lists that have rows. */
export function DocumentSourcesAndNotes({ document, enabled = true }: DocumentSourcesAndNotesProps) {
  // SAFETY: In non-strict router context, search params may contain an optional project query parameter.
  const search = useSearch({ strict: false }) as { project?: string }

  const backlinksQuery = useQuery<DocumentSummary[]>({
    queryKey: queryKeys.backlinks.forDocument(document.document_id),
    queryFn: () => api.getBacklinks(document.document_id),
    enabled,
  })

  const projectQuery = useQuery<ProjectDetail | null>({
    queryKey: queryKeys.projects.detail(search?.project),
    queryFn: () => (search?.project ? api.getProject(search.project) : null),
    enabled: enabled && Boolean(search?.project),
  })

  const projectRows = (role: 'source' | 'note') =>
    (projectQuery.data?.documents ?? [])
      .filter((item) => item.role === role && item.document_id !== document.document_id)
      .map<Row>((item) => ({
        id: item.document_id,
        title: item.document_title || `Untitled ${role}`,
        text: item.notes,
        detail: role === 'source' ? item.excerpt : undefined,
      }))
  const sources = projectRows('source')
  const notes = projectRows('note')
  const backlinks = (backlinksQuery.data ?? []).map<Row>((link) => ({
    id: link.document_id,
    title: link.title || 'Untitled document',
    text: link.search_snippet,
  }))
  if (sources.length + notes.length + backlinks.length === 0) return null

  return (
    <section className="document-sources-notes" aria-label="Sources and related notes">
      <LinkedDocuments title="Project sources" rows={sources} project={search?.project} />
      <LinkedDocuments title="Project notes" rows={notes} project={search?.project} />
      <LinkedDocuments
        title="Linked from"
        info="Documents that link to this one. Type [[ in a document to add a link."
        rows={backlinks}
      />
    </section>
  )
}

function LinkedDocuments({
  title,
  info,
  rows,
  project,
}: {
  title: string
  info?: string
  rows: Row[]
  project?: string
}) {
  if (rows.length === 0) return null
  return (
    <div>
      <div className="inspector-section-title">
        <h3>{title}</h3>
        {info && <InfoTip label={`About ${title.toLowerCase()}`}>{info}</InfoTip>}
      </div>
      <ul className="sources-notes-list" aria-label={title}>
        {rows.map((row) => (
          <li key={row.id}>
            <Link
              to="/documents/$documentId"
              params={{ documentId: row.id }}
              search={project ? { project } : {}}
              className="sources-notes-link"
            >
              <span className="sources-notes-doc-title">{row.title}</span>
              {row.text && <span className="sources-notes-excerpt">{row.text}</span>}
              {row.detail && <span className="sources-notes-excerpt">{row.detail}</span>}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}
