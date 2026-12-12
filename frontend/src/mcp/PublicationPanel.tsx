import type { App } from '@modelcontextprotocol/ext-apps'
import { useEffect, useState } from 'react'
import type { z } from 'zod'
import { StateMessage } from '../components/ui/StateMessage'
import { publicationReplySchema, type PublicationWrite, type Workspace } from './contracts'
import { AppActionError, callAppTool } from './tool-client'

type Publication = z.infer<typeof publicationReplySchema>['publication']

export function PublicationPanel({
  app,
  document,
  dirty,
}: {
  app: App
  document: Workspace['document']
  dirty: boolean
}) {
  const [publication, setPublication] = useState<Publication | undefined>()
  const [slug, setSlug] = useState('')
  const [policy, setPolicy] = useState<'private' | 'public'>('private')
  const [attempt, setAttempt] = useState<PublicationWrite | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)

  function show(value: Publication) {
    setPublication(value)
    setSlug(value?.slug ?? '')
    setPolicy(value?.access_policy === 'public' ? 'public' : 'private')
  }

  useEffect(() => {
    let current = true
    callAppTool(app, { type: 'publication', operation: { document_id: document.document_id } })
      .then((reply) => {
        if (current) show(publicationReplySchema.parse(reply).publication)
      })
      .catch((failure) => {
        if (current) setError(failure instanceof Error ? failure.message : 'Could not load publication.')
      })
    return () => {
      current = false
    }
  }, [app, document.document_id, reload])

  async function write(operation: PublicationWrite) {
    setBusy(true)
    setError('')
    setAttempt(operation)
    try {
      const reply = await callAppTool(app, { type: 'publication', operation })
      const value = publicationReplySchema.parse(reply).publication
      if (!value) throw new Error('The publication result is missing.')
      show(value)
      setAttempt(null)
    } catch (failure) {
      if (failure instanceof AppActionError && failure.outcome === 'rejected') setAttempt(null)
      setError(failure instanceof Error ? failure.message : 'Could not confirm the publication change.')
    } finally {
      setBusy(false)
    }
  }

  function publish() {
    const fields = {
      slug,
      access_policy: policy,
      revision_id: document.current_revision_id,
      operation_key: crypto.randomUUID(),
    }
    void write(
      publication
        ? { ...fields, publication_id: publication.publication_id, expected_version: publication.version }
        : { ...fields, document_id: document.document_id },
    )
  }

  const locked = busy || attempt !== null
  const validSlug = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(slug)
  return (
    <section className="mcp-publication" aria-label="HTML publication">
      {error && (
        <StateMessage
          compact
          kind="error"
          title="Publication needs attention"
          description={error}
          action={
            <button
              className="secondary-action"
              disabled={busy}
              onClick={() => {
                if (attempt) void write(attempt)
                else {
                  setPublication(undefined)
                  setError('')
                  setReload((value) => value + 1)
                }
              }}
            >
              {attempt ? 'Retry publication change' : 'Reload publication'}
            </button>
          }
        />
      )}
      {publication === undefined ? (
        !error && <StateMessage compact kind="loading" title="Loading publication" />
      ) : (
        <>
          <StateMessage
            compact
            kind={publication?.active ? 'success' : 'empty'}
            title={publication?.active ? 'Published' : 'Unpublished'}
            description={
              publication?.active
                ? `${publication.url} · ${publication.access_policy} · revision ${publication.revision_id}`
                : undefined
            }
          />
          {publication?.access_policy === 'unlisted' ? (
            <p>Manage this unlisted link in Sangam.</p>
          ) : (
            <div role="form" aria-label="Publication settings">
              <label className="mcp-review-field">
                Publication slug
                <input
                  required
                  aria-invalid={slug !== '' && !validSlug}
                  maxLength={64}
                  value={slug}
                  disabled={locked}
                  onChange={(e) => setSlug(e.target.value)}
                />
              </label>
              {slug && !validSlug && <p>Use lowercase letters, numbers, and hyphens between words.</p>}
              <label className="mcp-review-field">
                Audience
                <select
                  value={policy}
                  disabled={locked}
                  onChange={(e) => setPolicy(e.target.value === 'public' ? 'public' : 'private')}
                >
                  <option value="private">Private (administrators)</option>
                  <option value="public">Public (anyone)</option>
                </select>
              </label>
              <p className="mcp-review-reference">
                {dirty
                  ? 'Save your changes before publishing.'
                  : `Saved revision ${document.current_revision_id}`}
              </p>
              <div className="mcp-controls">
                <button
                  className="primary-button"
                  disabled={locked || dirty || !validSlug}
                  type="button"
                  onClick={publish}
                >
                  {publication?.active ? 'Update publication' : 'Publish revision'}
                </button>
                {publication?.active && (
                  <button
                    className="secondary-action"
                    type="button"
                    disabled={locked}
                    onClick={() =>
                      void write({
                        publication_id: publication.publication_id,
                        expected_version: publication.version,
                        operation_key: crypto.randomUUID(),
                      })
                    }
                  >
                    Unpublish
                  </button>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  )
}
