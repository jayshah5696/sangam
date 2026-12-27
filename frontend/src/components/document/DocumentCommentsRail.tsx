import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type Document, type DocumentComment } from '../../api'
import { announceCitationNavigation, type TextLocator } from '../../citationNavigation'
import { remapEvidencePassage } from '../../evidenceCitation'
import { StateMessage } from '../ui/StateMessage'
import { queryKeys } from '../../queryKeys'
import { useSettledContent } from '../../useSettledContent'
import { activateTabFromKeyboard } from '../tabKeyboard'

type CommentFilter = 'open' | 'resolved' | 'all'

export function DocumentCommentsRail({ document, content }: { document: Document; content: string }) {
  const [filter, setFilter] = useState<CommentFilter>('open')
  const queryClient = useQueryClient()

  const commentsQuery = useQuery({
    queryKey: queryKeys.documents.comments(document.document_id),
    queryFn: () => api.listComments(document.document_id),
  })

  const resolveMutation = useMutation({
    mutationFn: ({
      commentId,
      resolved,
      version,
    }: {
      commentId: string
      resolved: boolean
      version: number
    }) => api.resolveComment(document.document_id, commentId, resolved, version),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.documents.comments(document.document_id),
      })
    },
  })

  const allComments = commentsQuery.data ?? []
  const filteredComments = allComments.filter((c) => {
    if (filter === 'open') return !c.resolved_at
    if (filter === 'resolved') return Boolean(c.resolved_at)
    return true
  })

  return (
    <section className="document-comments-rail" aria-label="Document comments">
      {allComments.length > 0 && (
        <div className="comments-rail-filters" role="tablist" aria-label="Filter comments">
          {(
            [
              ['open', 'Open'],
              ['resolved', 'Resolved'],
              ['all', 'All'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={filter === value}
              tabIndex={filter === value ? 0 : -1}
              onKeyDown={activateTabFromKeyboard}
              className={`comments-filter-tab ${filter === value ? 'active' : ''}`}
              onClick={() => setFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {commentsQuery.isLoading ? (
        <p className="small-muted">Loading comments…</p>
      ) : commentsQuery.isError ? (
        <StateMessage
          compact
          kind="error"
          title="Could not load comments"
          description={
            commentsQuery.error instanceof Error ? commentsQuery.error.message : String(commentsQuery.error)
          }
        />
      ) : filteredComments.length === 0 ? (
        <p className="inspector-empty">
          {allComments.length === 0
            ? 'Select text in the document to add a comment.'
            : filter === 'resolved'
              ? 'No resolved comments.'
              : 'No open comments.'}
        </p>
      ) : (
        <div className="comments-list" role="feed" aria-label="Document comments list">
          {filteredComments.map((comment) => (
            <CommentCard
              key={comment.comment_id}
              comment={comment}
              document={document}
              content={content}
              onResolve={(resolved) =>
                resolveMutation.mutate({
                  commentId: comment.comment_id,
                  resolved,
                  version: comment.version,
                })
              }
              isResolving={resolveMutation.isPending}
            />
          ))}
        </div>
      )}
    </section>
  )
}

/**
 * Settling the content here, not in the inspector, ties it to one comment. A switch to another
 * document mounts new cards, so they never look for their passage in the previous document.
 */
function CommentCard({
  comment,
  document,
  content,
  onResolve,
  isResolving,
}: {
  comment: DocumentComment
  document: Document
  content: string
  onResolve: (resolved: boolean) => void
  isResolving: boolean
}) {
  const settledContent = useSettledContent(content)
  const isCurrent = comment.revision_id === document.current_revision_id
  const originalLocator: TextLocator = {
    exact: comment.exact,
    prefix: comment.prefix,
    suffix: comment.suffix,
    start: comment.start,
    end: comment.end,
  }

  let effectiveLocator: TextLocator | undefined = originalLocator
  let isDetached = false

  if (!isCurrent) {
    const remapped = remapEvidencePassage(settledContent, {
      sourceContentType: document.content_type,
      selectedText: comment.exact,
      textLocator: originalLocator,
    })
    if (remapped) {
      effectiveLocator = remapped
    } else {
      isDetached = true
      effectiveLocator = undefined
    }
  }

  const handleJump = () => {
    if (isDetached || !effectiveLocator) return
    announceCitationNavigation({
      documentId: document.document_id,
      revisionId: isCurrent ? comment.revision_id : undefined,
      textLocator: effectiveLocator,
    })
  }

  return (
    <article
      className={`comment-card ${comment.resolved_at ? 'resolved' : ''}`}
      aria-label={`Comment by ${comment.created_by}`}
    >
      <header className="comment-card-header">
        <div className="comment-card-meta">
          <span className="comment-card-author">{comment.created_by}</span>
          <time dateTime={comment.created_at} className="small-muted">
            {new Date(comment.created_at).toLocaleDateString(undefined, {
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })}
          </time>
        </div>
        {isDetached && (
          <span
            className="comment-card-changed"
            title="This text is not in the current version of the document."
          >
            Passage changed
          </span>
        )}
      </header>

      <blockquote className="comment-card-quote">
        {isDetached ? (
          <p>{comment.exact}</p>
        ) : (
          <button type="button" title="Show in document" onClick={handleJump}>
            {comment.exact}
          </button>
        )}
      </blockquote>

      <p className="comment-card-body">{comment.body}</p>

      <footer className="comment-card-actions">
        {comment.resolved_at ? (
          <button
            type="button"
            className="quiet-action"
            disabled={isResolving}
            onClick={() => onResolve(false)}
          >
            Reopen
          </button>
        ) : (
          <button
            type="button"
            className="quiet-action"
            disabled={isResolving}
            onClick={() => onResolve(true)}
          >
            Resolve
          </button>
        )}
      </footer>
    </article>
  )
}
