import { lazy, Suspense, useMemo, useState } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ArrowRight, GitFork, Maximize2, NotebookTabs } from 'lucide-react'
import { api, type Document, type Revision } from '../../api'
import { chatNavigationState } from '../../chatNavigation'
import { useDocumentSession, useDocumentSessions } from '../../documentSessions'
import { extractMarkdownHeadings } from '../../markdownHeadings'
import { useTheme, type InspectorTab } from '../../theme'
import { useMediaQuery } from '../../useMediaQuery'
import { useSettledContent } from '../../useSettledContent'
import { RevisionMergeView } from '../RevisionMergeView'
import { PdfResearchRail } from '../PdfResearchRail'
import { CsvPreview } from '../CsvPreview'
import { HtmlPreview } from '../HtmlPreview'
import { MarkdownPreview } from '../MarkdownPreview'
import { activateTabFromKeyboard } from '../tabKeyboard'
import { StateMessage } from '../ui/StateMessage'
import { ModalDialog } from '../ui/ModalDialog'
import { ActionMenu } from '../ActionMenu'
import { workspaceLayoutPatch, workspaceLayoutPresets } from '../../workspaceLayout'

import { WorkspaceEvidenceRail } from '../evidence/WorkspaceEvidenceRail'
import { DocumentBacklinks } from './DocumentBacklinks'
import { DocumentSourcesAndNotes } from './DocumentSourcesAndNotes'
import { DocumentCommentsRail } from './DocumentCommentsRail'
import { SelectableHtmlText } from '../SelectableHtmlText'
import { AlternativeDraftsModal } from './AlternativeDraftsModal'
import { InteractiveExplanationRail } from './InteractiveExplanationRail'
import { DocumentAssignmentsRail } from './DocumentAssignmentsRail'
import { queryKeys } from '../../queryKeys'
import { PdfReplacementControl } from './PdfReplacementControl'
import { HistoryList } from './HistoryList'
import { PublicationEditor } from './PublicationEditor'
import { MetadataEditor } from './MetadataEditor'
import { DocumentSkillControl } from './DocumentSkillControl'
import { formatDateTime } from '../../formatDateTime'

const ChatPanel = lazy(() => import('../ChatPanel').then((module) => ({ default: module.ChatPanel })))
const standardInspectorTabs = ['properties', 'research', 'outline', 'history', 'chat', 'comments'] as const

export function DocumentInspector({
  width,
  document,
  content,
  selectedText,
  onCollapse,
  onUpdated,
  onFocusEditor,
  onScrollToLine,
  modal = false,
  loadingDocument = false,
}: {
  width: number
  document: Document
  content: string
  selectedText: string
  onCollapse: () => void
  onUpdated: (document: Document, replaceContent?: boolean) => void
  onFocusEditor: () => void
  onScrollToLine?: (line: number) => void
  modal?: boolean
  loadingDocument?: boolean
}) {
  const documentId = document.document_id
  const session = useDocumentSession(documentId)
  const sessions = useDocumentSessions()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { preferences, updatePreferences } = useTheme()
  const isNarrow = useMediaQuery('(max-width: 900px)')
  const commentsQuery = useQuery({
    queryKey: queryKeys.documents.comments(documentId),
    queryFn: () => api.listComments(documentId),
    enabled: Boolean(documentId),
  })
  const unresolvedCommentsCount = commentsQuery.data?.filter((c) => !c.resolved_at).length ?? 0
  const [showAlternativeDrafts, setShowAlternativeDrafts] = useState(false)
  const pdf = document.content_type === 'application/pdf'
  const inspectorTabs = standardInspectorTabs
  const preferredTab = preferences.rightTab
  const tab = isNarrow && preferredTab === 'chat' ? 'properties' : preferredTab
  const openChat = () =>
    navigate({
      to: '/chat',
      search: {
        document: document.document_id,
        revision: document.current_revision_id,
        returnTo: `/documents/${document.document_id}`,
      },
      state: chatNavigationState(
        selectedText,
        pdf
          ? {
              pageNumber: session.pdfState?.pageNumber ?? 1,
              annotationId: session.pdfSelectedAnnotationId,
            }
          : undefined,
      ),
    })
  const [chatActivated, setChatActivated] = useState(!isNarrow && tab === 'chat')
  const setTab = (next: InspectorTab) => {
    if (next === 'chat') {
      if (isNarrow) {
        void openChat()
        return
      }
      setChatActivated(true)
    }
    updatePreferences({ rightTab: next })
  }
  const historyQuery = useInfiniteQuery({
    queryKey: queryKeys.document.history(documentId),
    initialPageParam: '',
    queryFn: ({ pageParam }) => api.revisions(documentId, pageParam),
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
    enabled: tab === 'history',
  })
  const tagsQuery = useQuery({
    queryKey: queryKeys.tags.root,
    queryFn: api.listTags,
    enabled: tab === 'properties',
  })
  const htmlJavascript = useQuery({
    queryKey: queryKeys.htmlJavascriptSettings.root,
    queryFn: api.getHtmlJavascriptSettings,
    enabled: document.content_type === 'text/html',
  })
  const publicationQuery = useQuery({
    queryKey: queryKeys.publications.forDocument(documentId),
    queryFn: () => api.getDocumentPublication(documentId),
    enabled: tab === 'properties' || tab === 'history',
  })
  const restore = useMutation({
    mutationFn: (revisionId: string) => api.restore(document, revisionId),
    onSuccess: (nextDocument) => {
      onUpdated(nextDocument, true)
      sessions.updateSession(documentId, { compareFrom: undefined, compareTo: undefined })
    },
  })
  const history = historyQuery.data?.pages.flatMap((page) => page.items) ?? []
  const compareFrom = session.compareFrom
  const compareTo = session.compareTo ?? document.current_revision_id
  const [previewRevision, setPreviewRevision] = useState<Revision | null>(null)
  const readRevision = useMutation({
    mutationFn: ({ revisionId, action }: { revisionId: string; action: 'preview' | 'copy' }) =>
      api.revision(documentId, revisionId).then((revision) => ({ revision, action })),
    onSuccess: ({ revision, action }) => {
      queryClient.setQueryData(queryKeys.document.revision(documentId, revision.revision_id), revision)
      if (action === 'preview') setPreviewRevision(revision)
      else {
        sessions.updateSession(documentId, {
          content: revision.content,
          baseRevisionId: document.current_revision_id,
        })
        onFocusEditor()
      }
    },
  })
  const exposeRevision = useMutation({
    mutationFn: (revisionId: string) => {
      if (!publicationQuery.data) throw new Error('Publish the document first')
      return api.exposePublicationRevision(publicationQuery.data.publication_id, revisionId)
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.publications.forDocument(documentId) }),
  })
  const settledContent = useSettledContent(content)
  const outlineContent = tab === 'outline' && !pdf ? settledContent : ''
  const headings = useMemo(() => extractMarkdownHeadings(outlineContent), [outlineContent])
  const comparisonEnabled = tab === 'history' && Boolean(compareFrom) && compareFrom !== compareTo
  const fromQuery = useQuery({
    queryKey: queryKeys.document.revision(documentId, compareFrom),
    queryFn: () => api.revision(documentId, compareFrom ?? ''),
    enabled: comparisonEnabled,
  })
  const toQuery = useQuery({
    queryKey: queryKeys.document.revision(documentId, compareTo),
    queryFn: () => api.revision(documentId, compareTo),
    enabled: comparisonEnabled,
  })
  const fromRevision = fromQuery.data
  const toRevision = toQuery.data
  const setComparison = (from: string, to: string) => {
    sessions.updateSession(documentId, { compareFrom: from, compareTo: to })
  }
  const className = `history-panel document-inspector ui-rail ui-rail--surface ${tab === 'chat' ? 'mode-chat' : ''}`
  const panel = (
    <>
      <div className="right-panel-header ui-rail-header">
        <strong>Inspector</strong>
        <div className="inspector-header-actions">
          <ActionMenu label="Workspace layouts" icon={<NotebookTabs size="var(--icon-control)" />}>
            {(close) =>
              workspaceLayoutPresets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const patch = workspaceLayoutPatch(preset.id)
                    sessions.updateSession(documentId, { mode: patch.editorMode })
                    updatePreferences(patch)
                    close()
                  }}
                >
                  <strong>{preset.label}</strong>
                  <small>{preset.description}</small>
                </button>
              ))
            }
          </ActionMenu>
          <button
            className="icon-button"
            aria-label="Collapse document inspector"
            title="Collapse document inspector"
            onClick={onCollapse}
          >
            <ArrowRight size="var(--icon-control)" />
          </button>
        </div>
      </div>
      <div
        className={`inspector-tabs inspector-tabs-${inspectorTabs.length}`}
        role="tablist"
        aria-label="Document inspector"
      >
        {inspectorTabs.map((candidate) => (
          <button
            role="tab"
            id={`inspector-tab-${candidate}`}
            aria-controls="inspector-panel"
            aria-selected={tab === candidate}
            data-autofocus={tab === candidate ? '' : undefined}
            tabIndex={tab === candidate ? 0 : -1}
            className={tab === candidate ? 'active' : ''}
            key={candidate}
            onClick={() => setTab(candidate)}
            onKeyDown={activateTabFromKeyboard}
          >
            {candidate.charAt(0).toUpperCase() + candidate.slice(1)}
            {candidate === 'comments' && unresolvedCommentsCount > 0 && (
              <span className="tab-count-badge">{unresolvedCommentsCount}</span>
            )}
          </button>
        ))}
      </div>
      <div
        className="inspector-tab-panel"
        id="inspector-panel"
        role="tabpanel"
        aria-labelledby={`inspector-tab-${tab}`}
      >
        {tab === 'properties' && (
          <>
            <MetadataEditor
              key={document.metadata_version}
              document={document}
              tags={tagsQuery.data ?? []}
              htmlJavascriptEnabled={htmlJavascript.data?.enabled}
              onUpdated={onUpdated}
            />
            {document.content_type === 'text/markdown' && <DocumentSkillControl document={document} />}
            {pdf && <PdfReplacementControl document={document} />}
            {document.content_type !== 'application/pdf' && !publicationQuery.isLoading && (
              <PublicationEditor
                document={document}
                publication={publicationQuery.data ?? null}
                draftSaved={session.saveState === 'saved'}
                onCompare={(from, to) => {
                  setComparison(from, to)
                  updatePreferences({ rightTab: 'history' })
                }}
              />
            )}
            <DocumentBacklinks document={document} enabled={tab === 'properties'} />
          </>
        )}
        {tab === 'research' && (
          <>
            {pdf && <PdfResearchRail document={document} />}
            <DocumentSourcesAndNotes document={document} enabled={tab === 'research'} />
            <InteractiveExplanationRail document={document} />
            <WorkspaceEvidenceRail document={document} />
            <DocumentAssignmentsRail documentId={documentId} />
          </>
        )}
        {tab === 'outline' && (
          <section className="outline-panel">
            {document.content_type === 'application/pdf' && (
              <div className="pdf-inspector-summary">
                <strong>{document.pdf_page_count ?? '…'} pages</strong>
                <small>Extraction: {document.pdf_extraction_status ?? 'pending'}</small>
                <small>SHA-256 {document.content_hash}</small>
              </div>
            )}
            {document.content_type !== 'application/pdf' &&
              headings.map((heading) => (
                <button
                  key={`${heading.line}:${heading.text}`}
                  style={{ paddingLeft: 8 + (heading.level - 1) * 10 }}
                  onClick={() => {
                    onScrollToLine?.(heading.line)
                    onFocusEditor()
                  }}
                  title={`Jump to line ${heading.line}`}
                >
                  <span>{heading.text}</span>
                  <small>Ln {heading.line}</small>
                </button>
              ))}
            {document.content_type !== 'application/pdf' && headings.length === 0 && (
              <p className="small-muted">No Markdown headings in this document.</p>
            )}
          </section>
        )}
        {tab === 'history' && (
          <>
            {document.content_type !== 'application/pdf' && (
              <div className="alternative-conclusions-trigger-bar">
                <button
                  type="button"
                  className="secondary-action button-sm"
                  onClick={() => setShowAlternativeDrafts(true)}
                  title="Explore alternative conclusions without overwriting the original"
                  aria-label="Explore alternative conclusions"
                >
                  <GitFork size="var(--icon-detail)" />
                  <span>Explore another conclusion</span>
                </button>
              </div>
            )}
            <AlternativeDraftsModal
              document={document}
              open={showAlternativeDrafts}
              onClose={() => setShowAlternativeDrafts(false)}
              onDocumentUpdated={(updated) => onUpdated(updated)}
            />
            {historyQuery.isLoading && <StateMessage kind="loading" title="Loading history" />}
            {(historyQuery.isError || readRevision.isError || fromQuery.isError || toQuery.isError) && (
              <StateMessage kind="error" title="Could not load revision" />
            )}
            {document.content_type !== 'application/pdf' && (
              <section className="compare-controls">
                <label>
                  From
                  <select
                    value={compareFrom ?? ''}
                    onChange={(event) => {
                      if (event.target.value) setComparison(event.target.value, compareTo)
                    }}
                  >
                    <option value="">Choose a revision…</option>
                    {history.map((revision) => (
                      <option key={revision.revision_id} value={revision.revision_id}>
                        {revision.operation} · {formatDateTime(revision.created_at)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  To
                  <select
                    value={compareTo}
                    onChange={(event) => {
                      if (compareFrom) setComparison(compareFrom, event.target.value)
                    }}
                  >
                    {history.map((revision) => (
                      <option key={revision.revision_id} value={revision.revision_id}>
                        {revision.operation} · {formatDateTime(revision.created_at)}
                      </option>
                    ))}
                  </select>
                </label>
                {fromRevision && toRevision && fromRevision.revision_id !== toRevision.revision_id && (
                  <button
                    onClick={() =>
                      sessions.updateSession(documentId, { compareFrom: undefined, compareTo: undefined })
                    }
                  >
                    Close comparison
                  </button>
                )}
              </section>
            )}
            {document.content_type !== 'application/pdf' &&
              fromRevision &&
              toRevision &&
              fromRevision.revision_id !== toRevision.revision_id && (
                <RevisionMergeView original={fromRevision.content} modified={toRevision.content} />
              )}
            {document.content_type !== 'application/pdf' && previewRevision?.document_id === documentId && (
              <section
                className="revision-render-preview"
                data-evidence-source={documentId}
                data-source-revision={previewRevision.revision_id}
              >
                <header>
                  <strong>Rendered revision</strong>
                  <button className="secondary-action" onClick={() => setPreviewRevision(null)}>
                    Close
                  </button>
                </header>
                {document.content_type === 'text/markdown' ? (
                  <MarkdownPreview content={previewRevision.content} />
                ) : document.content_type === 'text/csv' ? (
                  <CsvPreview content={previewRevision.content} />
                ) : (
                  <>
                    <HtmlPreview content={previewRevision.content} />
                    <SelectableHtmlText content={previewRevision.content} />
                  </>
                )}
              </section>
            )}
            <HistoryList
              binary={document.content_type === 'application/pdf'}
              history={history}
              currentRevisionId={document.current_revision_id}
              busy={restore.isPending || readRevision.isPending || session.saveState !== 'saved'}
              onCompare={(revisionId) => setComparison(revisionId, document.current_revision_id)}
              onPreview={(revision) =>
                readRevision.mutate({ revisionId: revision.revision_id, action: 'preview' })
              }
              onExpose={
                publicationQuery.data?.active ? (revisionId) => exposeRevision.mutate(revisionId) : undefined
              }
              onCopy={(revision) => {
                readRevision.mutate({ revisionId: revision.revision_id, action: 'copy' })
              }}
              onRestore={(revisionId) => restore.mutate(revisionId)}
            />
            {historyQuery.hasNextPage && (
              <button
                disabled={historyQuery.isFetchingNextPage}
                onClick={() => void historyQuery.fetchNextPage()}
              >
                Load older revisions
              </button>
            )}
            {document.content_type !== 'application/pdf' && (
              <section className="review-evidence-section" aria-label="Review evidence">
                <div className="review-evidence-header">
                  <h4>Supporting evidence</h4>
                  <p className="small-muted">Evidence citations collected for this draft</p>
                </div>
                <WorkspaceEvidenceRail document={document} />
              </section>
            )}
          </>
        )}
        {chatActivated && (
          <section className="inspector-chat-surface" hidden={tab !== 'chat'}>
            <header className="inspector-chat-toolbar">
              <div>
                <strong>Document chat</strong>
                <span>
                  {selectedText
                    ? `${selectedText.length.toLocaleString()} selected characters`
                    : document.title}
                </span>
              </div>
              <button
                type="button"
                className="secondary-action"
                aria-label="Open full chat"
                title="Open full chat"
                onClick={() => void openChat()}
              >
                <Maximize2 size="var(--icon-inline)" />
                Open full chat
              </button>
            </header>
            <Suspense fallback={<StateMessage kind="loading" title="Preparing document chat" />}>
              <ChatPanel
                compact
                document={document}
                selectedText={selectedText}
                pdfPageNumber={pdf ? (session.pdfState?.pageNumber ?? 1) : null}
                annotationId={pdf ? session.pdfSelectedAnnotationId : null}
                onDocumentUpdated={onUpdated}
              />
            </Suspense>
          </section>
        )}
        {tab === 'comments' && <DocumentCommentsRail document={document} content={content} />}
      </div>
    </>
  )
  return modal ? (
    <ModalDialog
      className={className}
      ariaLabel="Document inspector"
      onClose={onCollapse}
      inert={loadingDocument}
    >
      {panel}
    </ModalDialog>
  ) : (
    <aside className={className} style={{ width }} inert={loadingDocument}>
      {panel}
    </aside>
  )
}
