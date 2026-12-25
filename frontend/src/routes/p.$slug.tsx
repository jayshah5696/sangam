import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute, useLocation } from '@tanstack/react-router'
import { BookmarkCheck } from 'lucide-react'
import { z } from 'zod'
import { api } from '../api'
import { CsvPreview } from '../components/CsvPreview'
import { HtmlPreview } from '../components/HtmlPreview'
import { MarkdownPreview } from '../components/MarkdownPreview'
import { PublicationEvidenceDrawer } from '../components/publication/PublicationEvidenceDrawer'
import { TrustedHtmlPreview } from '../components/TrustedHtmlPreview'
import { queryKeys } from '../queryKeys'

export const Route = createFileRoute('/p/$slug')({
  validateSearch: z.object({ revision: z.string().optional() }),
  component: PublicationPage,
})

/** The page header already shows the title, so drop a leading heading that repeats it. */
function withoutRepeatedTitle(content: string, title: string) {
  const heading = /^\s*# +(.+?) *#* *(?:\r?\n|$)/.exec(content)
  return heading?.[1] === title ? content.slice(heading[0].length) : content
}

/**
 * The access token from the link's `#token=...`. It stays valid while the reader follows
 * anchors inside the publication, and another publication never inherits it.
 */
function usePublicationToken(slug: string) {
  const hash = useLocation({ select: (location) => location.hash })
  const linked = new URLSearchParams(hash.replace(/^#/, '')).get('token') ?? undefined
  const [held, setHeld] = useState({ slug, token: linked })
  const token = linked ?? (held.slug === slug ? held.token : undefined)
  if (held.slug !== slug || held.token !== token) setHeld({ slug, token })
  return token
}

function PublicationPage() {
  const { slug } = Route.useParams()
  const { revision } = Route.useSearch()
  const token = usePublicationToken(slug)
  const pageKey = `${slug}:${revision ?? 'latest'}`
  const [evidenceOpenFor, setEvidenceOpenFor] = useState<string | null>(null)
  const evidenceDrawerOpen = evidenceOpenFor === pageKey
  const closeEvidenceDrawer = () => setEvidenceOpenFor(null)
  const clearHighlight = useRef<(() => void) | null>(null)
  useEffect(() => () => clearHighlight.current?.(), [pageKey])

  const publication = useQuery({
    queryKey: queryKeys.publications.content(slug, revision, token),
    queryFn: () => api.getPublicationContent(slug, revision, token),
    retry: false,
    refetchOnWindowFocus: (query) => !query.state.data?.interactive_preview,
    refetchOnReconnect: (query) => !query.state.data?.interactive_preview,
  })
  const content = publication.data
  const resolveAsset = useCallback(
    (reference: string) => {
      if (!content) return Promise.reject(new Error('Publication is not ready'))
      return api.publicationAsset(content.asset_base_url, reference, token)
    },
    [content, token],
  )

  const handleHighlightPassage = useCallback((text: string) => {
    if (!text.trim()) return
    const container = document.querySelector('.publication-article-container')
    if (!container) return
    const elements = container.querySelectorAll('p, li, blockquote, h1, h2, h3, h4, h5, h6')
    const target = text.trim().toLowerCase().slice(0, 40)
    for (const el of elements) {
      if (el.textContent && el.textContent.toLowerCase().includes(target)) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' })
        clearHighlight.current?.()
        el.classList.add('evidence-highlight-pulse')
        const clear = () => {
          window.clearTimeout(timer)
          el.classList.remove('evidence-highlight-pulse')
          clearHighlight.current = null
        }
        const timer = window.setTimeout(clear, 3000)
        clearHighlight.current = clear
        return
      }
    }
  }, [])

  if (publication.isLoading)
    return <main className="publication-page center-message">Opening publication…</main>
  if (publication.isError || !content) {
    return (
      <main className="publication-page publication-missing">
        <h1>Page not found</h1>
        <p>This link is unavailable, private, expired, or no longer published.</p>
      </main>
    )
  }
  const isHtml = content.content_type === 'text/html'
  const hasEvidence = Boolean(content.evidence && content.evidence.length > 0)
  const evidenceCount = content.evidence?.length ?? 0

  return (
    <main className={`publication-page ${isHtml ? 'html-publication-page' : ''}`}>
      <header className="publication-header">
        <div className="publication-header-text">
          <h1>{content.title}</h1>
          <div className="publication-meta-row">
            <span className="publication-revision-pill">
              {content.is_latest ? 'Latest revision' : `Revision ${content.revision_id}`}
            </span>
          </div>
        </div>
        {hasEvidence && (
          <button
            type="button"
            className={`evidence-drawer-toggle ${evidenceDrawerOpen ? 'active' : ''}`}
            onClick={() => setEvidenceOpenFor(evidenceDrawerOpen ? null : pageKey)}
            aria-expanded={evidenceDrawerOpen}
            aria-controls="publication-evidence-drawer"
            aria-label={`Evidence drawer (${evidenceCount})`}
          >
            <BookmarkCheck size="var(--icon-inline)" aria-hidden="true" />
            <span>Evidence</span>
            <span className="evidence-badge">{evidenceCount}</span>
          </button>
        )}
      </header>

      <div className="publication-content-layout">
        <div className="publication-article-container">
          {isHtml ? (
            content.javascript_enabled && content.interactive_preview ? (
              <TrustedHtmlPreview
                revisionId={content.revision_id}
                grant={content.interactive_preview}
                title="Interactive HTML publication"
                appSlug={content.app_invocation_enabled ? slug : undefined}
                publicationToken={token}
              />
            ) : (
              <HtmlPreview content={content.content} resolveAsset={resolveAsset} />
            )
          ) : content.content_type === 'text/csv' ? (
            <CsvPreview content={content.content} />
          ) : (
            <MarkdownPreview
              content={withoutRepeatedTitle(content.content, content.title)}
              resolveAsset={resolveAsset}
            />
          )}
        </div>

        {hasEvidence && (
          <>
            {evidenceDrawerOpen && (
              <div className="publication-drawer-backdrop" onClick={closeEvidenceDrawer} aria-hidden="true" />
            )}
            <PublicationEvidenceDrawer
              evidence={content.evidence}
              isOpen={evidenceDrawerOpen}
              onClose={closeEvidenceDrawer}
              onHighlightPassage={handleHighlightPassage}
            />
          </>
        )}
      </div>
    </main>
  )
}
