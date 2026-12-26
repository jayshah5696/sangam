import { useEffect, useId, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { ChevronRight, MoreHorizontal, Search } from 'lucide-react'
import { z } from 'zod'
import { api, ApiError, type IssuedPublication, type Publication } from '../api'
import { ActionMenu, ActionMenuItem } from '../components/ActionMenu'
import { OneTimeSecret } from '../components/OneTimeSecret'
import { ModalDialog } from '../components/ui/ModalDialog'
import { PageHeader } from '../components/ui/PageHeader'
import { StateMessage } from '../components/ui/StateMessage'
import { queryKeys } from '../queryKeys'

const accessPolicySchema = z.enum(['private', 'unlisted', 'public'])
const statusSchema = z.enum(['live', 'unpublished'])

const publicationSearch = z.object({
  q: z.string().optional().catch(undefined),
  access: accessPolicySchema.optional().catch(undefined),
  status: statusSchema.optional().catch(undefined),
})

const FILTER_FROM = 6

export const Route = createFileRoute('/publications')({
  validateSearch: publicationSearch,
  component: PublicationsDashboard,
})

function PublicationsDashboard() {
  const queryClient = useQueryClient()
  const search = Route.useSearch()
  const navigate = useNavigate({ from: '/publications' })
  const setFilter = (change: z.infer<typeof publicationSearch>) =>
    void navigate({ search: (current) => ({ ...current, ...change }), replace: true })
  const publications = useQuery({ queryKey: queryKeys.publications.root, queryFn: api.listPublications })
  const [editing, setEditing] = useState<Publication | null>(null)
  const [oneTimePublication, setOneTimePublication] = useState<IssuedPublication | null>(null)
  const query = search.q?.trim().toLowerCase() ?? ''
  const filtering = Boolean(query || search.access || search.status)
  const filtered = (publications.data ?? []).filter(
    (publication) =>
      (!search.access || publication.access_policy === search.access) &&
      (!search.status || publication.active === (search.status === 'live')) &&
      `${publication.document_title} ${publication.slug}`.toLowerCase().includes(query),
  )
  const showFilters = filtering || (publications.data?.length ?? 0) >= FILTER_FROM
  const refresh = async () => queryClient.invalidateQueries({ queryKey: queryKeys.publications.root })
  const update = useMutation({
    mutationFn: ({
      publication,
      slug,
      accessPolicy,
    }: {
      publication: Publication
      slug: string
      accessPolicy: Publication['access_policy']
    }) => api.updatePublication(publication, slug, accessPolicy),
    onSuccess: async (result) => {
      setEditing(null)
      if (result.token) setOneTimePublication(result)
      await refresh()
    },
  })
  const unpublish = useMutation({ mutationFn: api.unpublish, onSuccess: refresh })
  const rotate = useMutation({
    mutationFn: (publicationId: string) => api.rotatePublicationToken(publicationId),
    onSuccess: async (result) => {
      setOneTimePublication(result)
      await refresh()
    },
  })

  return (
    <section className="page">
      <PageHeader title="Publications" />
      {showFilters && (
        <div className="publication-filters">
          <label>
            <Search size="var(--icon-control)" aria-hidden="true" />
            <input
              type="search"
              aria-label="Search publications"
              value={search.q ?? ''}
              onChange={(event) => setFilter({ q: event.target.value || undefined })}
            />
          </label>
          <select
            aria-label="Who can open it"
            value={search.access ?? ''}
            onChange={(event) =>
              setFilter({ access: accessPolicySchema.optional().catch(undefined).parse(event.target.value) })
            }
          >
            <option value="">Any access</option>
            {accessPolicySchema.options.map((policy) => (
              <option key={policy} value={policy}>
                {accessPolicyLabels[policy]}
              </option>
            ))}
          </select>
          <select
            aria-label="Published or unpublished"
            value={search.status ?? ''}
            onChange={(event) =>
              setFilter({ status: statusSchema.optional().catch(undefined).parse(event.target.value) })
            }
          >
            <option value="">All</option>
            <option value="live">Published</option>
            <option value="unpublished">Unpublished</option>
          </select>
        </div>
      )}
      {oneTimePublication?.token && (
        <OneTimeSecret
          title="Copy the new link now"
          description="It is shown once. Any earlier link has stopped working."
          value={`${oneTimePublication.url}#token=${oneTimePublication.token}`}
          copyLabel="Copy link"
          dismissLabel="Done"
          onDismiss={() => setOneTimePublication(null)}
        />
      )}
      {[rotate.error, unpublish.error].map(
        (error, index) =>
          error && (
            <StateMessage
              key={index}
              compact
              kind="error"
              title={index === 0 ? 'The link could not be replaced' : 'The document is still published'}
              description={error.message}
            />
          ),
      )}
      {publications.isLoading && <StateMessage kind="loading" title="Loading publications" />}
      {publications.isError && (
        <StateMessage
          kind="error"
          title="Publications could not be loaded"
          description={publications.error.message}
          action={<button onClick={() => void publications.refetch()}>Retry</button>}
        />
      )}
      {publications.isSuccess && filtered.length === 0 && (
        <StateMessage
          kind="empty"
          title={filtering ? 'No matching publications' : 'Nothing is published yet'}
        />
      )}
      <ul className="page-list" aria-live="polite">
        {filtered.map((publication) => (
          <PublicationRow
            key={publication.publication_id}
            publication={publication}
            rotatePending={rotate.isPending}
            unpublishPending={unpublish.isPending}
            onEdit={(publication) => {
              update.reset()
              setEditing(publication)
            }}
            onRotate={(id) => {
              if (confirm('Replace this link? The current link will stop working.')) rotate.mutate(id)
            }}
            onUnpublish={(pub) => unpublish.mutate(pub)}
          />
        ))}
      </ul>
      {editing && (
        <PublicationEditor
          publication={editing}
          pending={update.isPending}
          error={update.error}
          clearError={update.reset}
          onClose={() => setEditing(null)}
          onSave={(slug, accessPolicy) => update.mutate({ publication: editing, slug, accessPolicy })}
        />
      )}
    </section>
  )
}

export function PublicationRow({
  publication,
  rotatePending,
  unpublishPending,
  onEdit,
  onRotate,
  onUnpublish,
}: {
  publication: Publication
  rotatePending: boolean
  unpublishPending: boolean
  onEdit: (publication: Publication) => void
  onRotate: (publicationId: string) => void
  onUnpublish: (publication: Publication) => void
}) {
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(publication.url)
      setCopyFailed(false)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopyFailed(true)
    }
  }

  const { access_policy: access, active, url, document_title: title } = publication
  const linkNeedsToken = access === 'unlisted'
  const exception = !active
    ? 'Unpublished'
    : linkNeedsToken && !publication.has_active_token
      ? 'Link no longer works'
      : publication.revision_id !== publication.document_revision_id
        ? 'Older version published'
        : null

  return (
    <li>
      <div className="list-row publication-row">
        <Link
          className="list-row-open"
          to="/documents/$documentId"
          params={{ documentId: publication.document_id }}
        >
          <span className="list-row-title">{title}</span>
          <span className="list-row-aside">
            {exception && <span className="scope-badge">{exception}</span>}
            <span>{accessPolicyLabels[access]}</span>
          </span>
          <ChevronRight size="var(--icon-inline)" aria-hidden="true" />
        </Link>
        {active && !linkNeedsToken && (
          <button
            type="button"
            className="secondary-action publication-link-action"
            aria-label={copied ? 'Link copied' : `Copy link to ${title}`}
            onClick={() => void handleCopy()}
          >
            {copied ? 'Copied' : 'Copy link'}
          </button>
        )}
        {active && linkNeedsToken && (
          <button
            type="button"
            className="secondary-action publication-link-action"
            aria-label={`Replace link to ${title}`}
            disabled={rotatePending}
            onClick={() => onRotate(publication.publication_id)}
          >
            Replace link
          </button>
        )}
        <ActionMenu
          label={`Actions for ${title}`}
          className="icon-button row-menu"
          icon={<MoreHorizontal size="var(--icon-control)" />}
        >
          {(close) => (
            <>
              {active && !linkNeedsToken && (
                <ActionMenuItem
                  onSelect={() => {
                    close()
                    window.open(url, '_blank', 'noreferrer')
                  }}
                >
                  Open published page
                </ActionMenuItem>
              )}
              <ActionMenuItem
                onSelect={() => {
                  close()
                  onEdit(publication)
                }}
              >
                Edit publication
              </ActionMenuItem>
              {active && (
                <ActionMenuItem
                  className="danger"
                  disabled={unpublishPending}
                  onSelect={() => {
                    close()
                    onUnpublish(publication)
                  }}
                >
                  Unpublish
                </ActionMenuItem>
              )}
            </>
          )}
        </ActionMenu>
      </div>
      {copyFailed && (
        <div className="publication-copy-fallback">
          <StateMessage compact kind="error" title="The link was not copied. Copy it from here." />
          <input
            type="text"
            readOnly
            aria-label={`Link to ${title}`}
            value={url}
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
      )}
    </li>
  )
}

const accessPolicyLabels = {
  private: 'Only me',
  unlisted: 'Anyone with the link',
  public: 'Public',
} satisfies Record<Publication['access_policy'], string>

function PublicationEditor({
  publication,
  pending,
  error,
  clearError,
  onClose,
  onSave,
}: {
  publication: Publication
  pending: boolean
  error: Error | null
  clearError: () => void
  onClose: () => void
  onSave: (slug: string, accessPolicy: Publication['access_policy']) => void
}) {
  const slugRef = useRef<HTMLInputElement>(null)
  const slugErrorId = useId()
  const [slug, setSlug] = useState(publication.slug)
  const [accessPolicy, setAccessPolicy] = useState(publication.access_policy)
  const [invalidSlug, setInvalidSlug] = useState(false)
  const slugInUse =
    error instanceof ApiError &&
    error.status === 409 &&
    error.message === 'That publication slug is already in use'
  const slugError = slugInUse
    ? 'This address is already in use.'
    : invalidSlug
      ? 'Use 1 to 64 lowercase letters, numbers, or hyphens. Start and end with a letter or number.'
      : null
  useEffect(() => {
    if (slugError) slugRef.current?.focus()
  }, [slugError])
  return (
    <ModalDialog
      className="project-modal-dialog"
      title={`Edit publication of ${publication.document_title}`}
      onClose={onClose}
    >
      <form
        className="project-modal-form"
        onSubmit={(event) => {
          event.preventDefault()
          onSave(slug, accessPolicy)
        }}
      >
        <label className="project-modal-field">
          <span>Page address</span>
          <input
            className="project-modal-input"
            ref={slugRef}
            required
            pattern="[a-z0-9](?:[a-z0-9\-]{0,62}[a-z0-9])?"
            value={slug}
            aria-invalid={Boolean(slugError)}
            aria-describedby={slugError ? slugErrorId : undefined}
            onInvalid={(event) => {
              event.preventDefault()
              event.currentTarget.focus()
              setInvalidSlug(true)
            }}
            onChange={(event) => {
              setSlug(event.target.value)
              if (event.target.validity.valid) setInvalidSlug(false)
              if (slugInUse) clearError()
            }}
          />
          {slugError && (
            <span id={slugErrorId} className="error-text" role="alert">
              {slugError}
            </span>
          )}
        </label>
        <label className="project-modal-field">
          <span>Who can open it</span>
          <select
            className="project-modal-select"
            value={accessPolicy}
            onChange={(event) => setAccessPolicy(accessPolicySchema.parse(event.target.value))}
          >
            {accessPolicySchema.options.map((policy) => (
              <option key={policy} value={policy}>
                {accessPolicyLabels[policy]}
              </option>
            ))}
          </select>
        </label>
        {error && !slugInUse && (
          <p className="error-text" role="alert">
            {error.message}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="secondary-action" onClick={onClose}>
            Cancel
          </button>
          <button className="primary-button" disabled={pending}>
            {pending ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </form>
    </ModalDialog>
  )
}
