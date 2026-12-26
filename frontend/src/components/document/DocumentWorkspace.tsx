import { isComposingKey } from '../../keyboard'
import { extractDraftCitations, checkSourceChanged } from '../../evidenceDependencies'
import {
  SourceVersionComparisonModal,
  type SourceComparisonTarget,
} from '../evidence/SourceVersionComparisonModal'
import { EVIDENCE_STAYS_PINNED_MESSAGE, useWorkspaceEvidence } from '../../workspaceEvidenceState'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowRightLeft,
  BookmarkCheck,
  Columns2,
  Download,
  ImagePlus,
  MessageSquare,
  MoreHorizontal,
  PanelRightClose,
  PanelRightOpen,
  Rows2,
} from 'lucide-react'
import { evidenceTextForLocator, locatePassage } from '../../evidenceCitation'
import { StateMessage } from '../ui/StateMessage'
import { SelectableHtmlText } from '../SelectableHtmlText'
import { TextSelectionToolbar } from './TextSelectionToolbar'
import { useSourceSelection } from './useSourceSelection'
import {
  api,
  SUPPORTED_IMAGE_TYPES,
  writeFailureMessage,
  type Document,
  type ProjectDetail,
  type Revision,
} from '../../api'
import {
  CITATION_NAVIGATION_EVENT,
  CITATION_PARAM_KEYS,
  citationTargetFromLocation,
  clearCitationNavigation,
  type CitationTarget,
  type TextLocator,
} from '../../citationNavigation'
import {
  useDocumentSession,
  useDocumentSessions,
  type EditorMode,
  type SaveState,
} from '../../documentSessions'
import { internalDocumentMarkdown } from '../../internalLinks'
import { useTheme } from '../../theme'
import { collectGroups, useWorkbench, useWorkbenchActions } from '../../workbench'
import { canSplitActiveGroup } from '../../splitPolicy'
import { initialDocumentMode, saveLabel } from '../../documentWorkspaceState'
import { DocumentLocationControl } from './DocumentLocationControl'
import { ActionDialog } from '../ActionMenu'
import type { MarkdownEditorHandle } from '../MarkdownEditor'
import { PublicationStatusBadge } from './PublicationStatusBadge'
import { ConflictRecoveryNotice } from './ConflictRecoveryNotice'
import { DraftRecoveryNotice, offlineRecoveryMessage } from './DraftRecoveryNotice'
import { queryKeys } from '../../queryKeys'
import { useSettledContent } from '../../useSettledContent'

const MarkdownPreview = lazy(() =>
  import('../MarkdownPreview').then((module) => ({ default: module.MarkdownPreview })),
)
const MarkdownEditor = lazy(() =>
  import('../MarkdownEditor').then((module) => ({ default: module.MarkdownEditor })),
)
const CsvPreview = lazy(() => import('../CsvPreview').then((module) => ({ default: module.CsvPreview })))
const HtmlPreview = lazy(() => import('../HtmlPreview').then((module) => ({ default: module.HtmlPreview })))
const TrustedHtmlPreview = lazy(() =>
  import('../TrustedHtmlPreview').then((module) => ({ default: module.TrustedHtmlPreview })),
)
const PdfResearchWorkspace = lazy(() =>
  import('../PdfResearchWorkspace').then((module) => ({ default: module.PdfResearchWorkspace })),
)

export function DocumentWorkspace({
  initialDocument,
  canCloseGroup,
  onSplit,
  onCloseGroup,
  onDeleted,
}: {
  initialDocument: Document
  canCloseGroup: boolean
  onSplit: (direction: 'horizontal' | 'vertical') => void
  onCloseGroup: () => void
  onDeleted: () => void
}) {
  const documentId = initialDocument.document_id
  const queryClient = useQueryClient()
  const { updatePreferences } = useTheme()
  const { updateDocumentTitle } = useWorkbenchActions()
  const sessions = useDocumentSessions()
  const session = useDocumentSession(documentId)
  const editorRef = useRef<MarkdownEditorHandle>(null)
  const document =
    queryClient.getQueryData<Document>(queryKeys.document.detail(documentId)) ?? initialDocument
  const content = session.content ?? document.content
  const workspaceRef = useRef<HTMLElement>(null)
  const source = useSourceSelection({ documentId, document, content, workspaceRef })
  const { activeSelection, editorSelection } = source
  const saveState = session.saveState
  const mode = session.mode
  const selection = session.selection
  const settledContent = useSettledContent(content)
  const documentsQuery = useQuery({
    queryKey: queryKeys.documents.all,
    queryFn: api.listDocuments,
    staleTime: 60_000,
  })
  const linkOptions = useMemo(
    () =>
      documentsQuery.data
        ?.filter((candidate) => candidate.document_id !== documentId)
        .map((candidate) => (
          <option key={candidate.document_id} value={candidate.document_id}>
            {candidate.path ?? candidate.title}
          </option>
        )),
    [documentsQuery.data, documentId],
  )
  const htmlJavascript = useQuery({
    queryKey: queryKeys.htmlJavascriptSettings.root,
    queryFn: api.getHtmlJavascriptSettings,
    enabled: document.content_type === 'text/html',
  })
  const [linkTarget, setLinkTarget] = useState('')
  const [imageUpload, setImageUpload] = useState<{ pending: number; error: string | null }>({
    pending: 0,
    error: null,
  })
  const imageInputRef = useRef<HTMLInputElement>(null)
  const openDocumentId = useRef<string | null>(null)
  useEffect(() => {
    openDocumentId.current = documentId
    return () => {
      openDocumentId.current = null
      setImageUpload({ pending: 0, error: null })
    }
  }, [documentId])
  const resolveAsset = useCallback(
    async (reference: string) => api.documentAssetUrl(documentId, reference),
    [documentId],
  )

  /** Upload images one by one. The rest are skipped once another document takes this workspace. */
  const uploadImages = async (files: File[]) => {
    const images = files.filter((file) => SUPPORTED_IMAGE_TYPES.includes(file.type))
    if (!images.length) {
      setImageUpload((state) => ({ ...state, error: 'Images must be PNG, JPEG, GIF, or WebP.' }))
      return
    }
    setImageUpload((state) => ({ pending: state.pending + images.length, error: null }))
    for (const file of images) {
      if (openDocumentId.current !== documentId) return
      try {
        const extension = file.type.split('/')[1] ?? 'png'
        const asset = await api.attachDocumentAsset(
          documentId,
          file,
          file.name || `pasted-image.${extension}`,
        )
        if (openDocumentId.current !== documentId) return
        if (!editorRef.current?.insertText(`${asset.markdown}\n`))
          throw new Error('The image was uploaded, but the editor closed before it could be inserted.')
      } catch (error) {
        if (openDocumentId.current !== documentId) return
        setImageUpload((state) => ({
          ...state,
          error: error instanceof Error ? error.message : 'The image could not be added.',
        }))
      }
      setImageUpload((state) => ({ ...state, pending: Math.max(0, state.pending - 1) }))
    }
  }

  const [citationTarget, setCitationTarget] = useState<CitationTarget | null>(() =>
    citationTargetFromLocation(documentId),
  )
  const revealedCitation = useRef<CitationTarget | null>(null)
  useEffect(() => {
    if (revealedCitation.current === citationTarget) return
    revealedCitation.current = citationTarget
    if (citationTarget && matchMedia('(max-width: 900px)').matches) updatePreferences({ rightVisible: false })
  }, [citationTarget, updatePreferences])
  const [draftTitle, setDraftTitle] = useState(document.title)
  useEffect(() => setDraftTitle(document.title), [document.title])

  useEffect(() => {
    void sessions.initializeDocument(initialDocument)
    if (initialDocument.path === null && initialDocument.content.trim().length === 0) {
      const preferredMode = sessions.getSession(documentId).mode
      sessions.updateSession(documentId, { mode: initialDocumentMode(initialDocument, preferredMode) })
    }
  }, [documentId, initialDocument, sessions])
  useEffect(() => {
    if (initialDocument.path !== null || initialDocument.content.trim().length > 0 || mode !== 'edit') return
    const focusFrame = requestAnimationFrame(() => sessions.focusEditor(documentId))
    return () => cancelAnimationFrame(focusFrame)
  }, [documentId, initialDocument.content, initialDocument.path, mode, sessions])
  useEffect(
    () => updateDocumentTitle(documentId, document.title),
    [document.title, documentId, updateDocumentTitle],
  )
  const registerReadyEditor = useCallback(
    () =>
      sessions.registerEditor(
        documentId,
        () => editorRef.current?.focus(),
        (line) => {
          editorRef.current?.scrollToLine(line)
          const target = workspaceRef.current?.querySelector(`[data-line="${line}"]`)
          if (target) {
            target.scrollIntoView({ behavior: 'smooth', block: 'start' })
          }
        },
        (text, expectedContent) => editorRef.current?.insertText(text, expectedContent) ?? false,
      ),
    [documentId, sessions],
  )
  const revealedPassage = useRef<CitationTarget | null>(null)
  useEffect(() => {
    const target = citationTarget
    const passage = target?.passage
    if (!target || !passage || target.revisionId || revealedPassage.current === target) return
    let frames = 0
    let handle = 0
    const reveal = () => {
      const overlayOpen = window.document.querySelector('[role="dialog"][aria-modal="true"]')
      if (overlayOpen && frames < 60) {
        frames += 1
        handle = requestAnimationFrame(reveal)
        return
      }
      if (mode !== 'preview' && editorRef.current) {
        revealedPassage.current = target
        editorRef.current.revealPassage(passage.line, passage.exact)
        return
      }
      if (mode === 'preview') {
        const blocks = [
          ...(workspaceRef.current?.querySelectorAll<HTMLElement>('.markdown-preview [data-line]') ?? []),
        ]
        const nearest = blocks.filter((block) => Number(block.dataset.line) <= passage.line).at(-1)
        if (nearest) {
          revealedPassage.current = target
          for (const previous of workspaceRef.current?.querySelectorAll('[data-search-target]') ?? [])
            previous.removeAttribute('data-search-target')
          nearest.setAttribute('data-search-target', '')
          nearest.scrollIntoView({ block: 'center' })
          return
        }
      }
      frames += 1
      if (frames < 120) handle = requestAnimationFrame(reveal)
    }
    handle = requestAnimationFrame(reveal)
    return () => cancelAnimationFrame(handle)
  }, [citationTarget, mode])

  useEffect(() => {
    const receiveCitation = (event: Event) => {
      // SAFETY: CITATION_NAVIGATION_EVENT dispatches CustomEvent with detail: CitationTarget
      const target = (event as CustomEvent<CitationTarget>).detail
      if (target?.documentId === documentId) {
        setCitationTarget(target)
        clearCitationNavigation(documentId)
      }
    }
    window.addEventListener(CITATION_NAVIGATION_EVENT, receiveCitation)
    return () => window.removeEventListener(CITATION_NAVIGATION_EVENT, receiveCitation)
  }, [documentId])

  const updateCachedDocument = (nextDocument: Document, replaceContent = false) => {
    sessions.acceptServerDocument(nextDocument, replaceContent)
    updateDocumentTitle(documentId, nextDocument.title)
  }
  const titleMutation = useMutation({
    mutationFn: (title: string) => sessions.rename(documentId, title),
    onSuccess: (nextDocument) => updateDocumentTitle(documentId, nextDocument.title),
  })
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (content !== document.content) event.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [content, document.content])

  const { evidence, replaceEvidenceRevision } = useWorkspaceEvidence()
  const [recheckComparisonItem, setRecheckComparisonItem] = useState<SourceComparisonTarget | null>(null)

  const staleDraftCitations = useMemo(() => {
    if (document.content_type === 'application/pdf') return []
    const allCitations = extractDraftCitations(settledContent, documentId)
    const docs = documentsQuery.data ?? []

    const staleList: Array<{
      citation: ReturnType<typeof extractDraftCitations>[number]
      sourceDoc: (typeof docs)[number]
      reason: string
      matchingEvidence?: (typeof evidence)[number]
    }> = []

    for (const cite of allCitations) {
      const sourceDoc = docs.find((d) => d.document_id === cite.sourceDocumentId)
      if (!sourceDoc) continue
      const change = checkSourceChanged(sourceDoc, cite.pinnedRevisionId)
      if (change.changed) {
        const matchingEvidence = evidence.find(
          (e) =>
            e.sourceDocumentId === cite.sourceDocumentId &&
            (!e.pinnedRevisionId || e.pinnedRevisionId === cite.pinnedRevisionId),
        )
        staleList.push({
          citation: cite,
          sourceDoc,
          reason: change.reason || 'Source has updated',
          matchingEvidence,
        })
      }
    }

    for (const item of evidence) {
      if (item.claimTarget?.documentId !== documentId) continue
      if (staleList.some((s) => s.citation.sourceDocumentId === item.sourceDocumentId)) continue
      const sourceDoc = docs.find((d) => d.document_id === item.sourceDocumentId)
      if (!sourceDoc) continue
      const change = checkSourceChanged(sourceDoc, item.pinnedRevisionId)
      if (change.changed) {
        staleList.push({
          citation: {
            id: item.id,
            sourceDocumentId: item.sourceDocumentId,
            sourceTitle: item.sourceTitle,
            pinnedRevisionId: item.pinnedRevisionId,
            claim: item.claim,
            selectedText: item.selectedText,
            startOffset: 0,
            endOffset: 0,
            rawCitation: '',
          },
          sourceDoc,
          reason: change.reason || 'Source has updated',
          matchingEvidence: item,
        })
      }
    }

    return staleList
  }, [settledContent, document.content_type, documentId, documentsQuery.data, evidence])

  const handleUpdateDraftCitationRevision = async (newRevisionId: string, newContent: string) => {
    if (!recheckComparisonItem) return

    let evidenceStaysPinned = false
    if (recheckComparisonItem.evidenceItem) {
      const result = await replaceEvidenceRevision(
        recheckComparisonItem.evidenceItem.id,
        newRevisionId,
        newContent,
      )
      evidenceStaysPinned = result.status === 'passage-not-found'
    }

    const oldRev = recheckComparisonItem.pinnedRevisionId
    if (oldRev && content.includes(oldRev)) {
      const updatedContent = content.replaceAll(
        new RegExp('([?&]revision=)' + oldRev, 'g'),
        (_match, prefix: string) => `${prefix}${newRevisionId}`,
      )
      handleEditorChange(updatedContent)
    }

    if (evidenceStaysPinned) throw new Error(EVIDENCE_STAYS_PINNED_MESSAGE)
  }

  const conflictHeadQuery = useQuery({
    queryKey: queryKeys.document.conflictHead(documentId),
    queryFn: () => api.getDocument(documentId),
    enabled: saveState === 'conflict',
    staleTime: 0,
    retry: false,
  })
  const citedHistoryQuery = useQuery({
    queryKey: queryKeys.document.revision(documentId, citationTarget?.revisionId),
    queryFn: () => api.revision(documentId, citationTarget?.revisionId ?? ''),
    enabled: Boolean(citationTarget?.revisionId),
  })
  const citedRevision = citedHistoryQuery.data
  const rebaseAndRetry = () => {
    const serverHead = conflictHeadQuery.data
    if (!serverHead) return
    sessions.rebaseOntoServerHead(serverHead)
    updateDocumentTitle(documentId, serverHead.title)
  }
  const discardLocalDraft = () => {
    const serverHead = conflictHeadQuery.data
    if (serverHead) updateCachedDocument(serverHead, true)
  }
  const conflictRetrying =
    session.conflictRetrying === true && (saveState === 'dirty' || saveState === 'saving')
  const handleEditorChange = (nextContent: string) => {
    sessions.updateSession(documentId, {
      content: nextContent,
      baseRevisionId: session.baseRevisionId ?? document.current_revision_id,
    })
  }
  const insertLink = () => {
    const target = documentsQuery.data?.find((candidate) => candidate.document_id === linkTarget)
    if (target) editorRef.current?.insertText(internalDocumentMarkdown(target))
  }

  return (
    <section
      ref={workspaceRef}
      className={`document-workspace ${
        document.content_type === 'text/html' && mode !== 'edit' ? 'html-preview-workspace' : ''
      } ${document.content_type === 'application/pdf' ? 'pdf-document-workspace' : ''}`}
    >
      <header className="document-header">
        <div className="document-header-main">
          <div className="document-header-meta">
            {document.content_type !== 'application/pdf' ? (
              <DocumentLocationControl
                document={document}
                saveState={saveState}
                onUpdated={(updated) => updateCachedDocument(updated)}
              />
            ) : (
              <p className="section-label">{document.path ?? 'Saved draft'}</p>
            )}
            <div className="document-header-status">
              {document.content_type !== 'application/pdf' && <PublicationStatusBadge document={document} />}
              <span className={`save-state ${saveState}`} role="status" aria-live="polite" aria-atomic="true">
                {document.content_type === 'application/pdf'
                  ? 'Immutable source'
                  : saveLabel(saveState, Boolean(document.path))}
              </span>
            </div>
          </div>

          <div className="document-header-row">
            <div className="document-header-title-wrap">
              <h1 aria-label={draftTitle || 'Untitled document'}>
                <span className="document-title-accessible" aria-hidden="true">
                  {draftTitle}
                </span>
                <input
                  className="document-title-input"
                  aria-label="Document title"
                  value={draftTitle}
                  disabled={titleMutation.isPending}
                  onChange={(event) => setDraftTitle(event.target.value)}
                  onBlur={(event) => {
                    const title = event.currentTarget.value.trim()
                    if (title && title !== document.title) titleMutation.mutate(title)
                    else if (!title) setDraftTitle(document.title)
                  }}
                  onKeyDown={(event) => {
                    if (isComposingKey(event.nativeEvent)) return
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      event.currentTarget.blur()
                    }
                    if (event.key === 'Escape') {
                      event.stopPropagation()
                      setDraftTitle(document.title)
                      event.currentTarget.blur()
                    }
                  }}
                />
              </h1>
              {titleMutation.isError && (
                <small className="error-text" role="alert">
                  {writeFailureMessage(titleMutation.error, 'Title could not be saved.')}
                </small>
              )}
            </div>

            {document.content_type !== 'application/pdf' && (
              <div className="document-header-toolbar">
                <DocumentToolbar
                  document={document}
                  saveState={saveState}
                  mode={mode}
                  onMode={(nextMode) => sessions.updateSession(documentId, { mode: nextMode })}
                  canCloseGroup={canCloseGroup}
                  onSplit={onSplit}
                  onCloseGroup={onCloseGroup}
                  onUpdated={(updated) => updateCachedDocument(updated)}
                  onDeleted={async () => {
                    await queryClient.invalidateQueries({ queryKey: queryKeys.documents.root })
                    onDeleted()
                  }}
                />
              </div>
            )}
          </div>
        </div>
      </header>
      <MobileCompanionBar currentDocument={document} />
      {document.content_type === 'application/pdf' && <MobileInspectorToggle />}
      {document.content_type !== 'application/pdf' && (saveState === 'conflict' || conflictRetrying) && (
        <ConflictRecoveryNotice
          document={document}
          localContent={content}
          baseRevisionId={session.baseRevisionId}
          serverHead={conflictHeadQuery.data}
          loading={conflictHeadQuery.isLoading || conflictHeadQuery.isFetching}
          error={conflictHeadQuery.isError}
          retrying={conflictRetrying}
          onRefresh={() => void conflictHeadQuery.refetch()}
          onRebaseAndRetry={rebaseAndRetry}
          onDiscard={discardLocalDraft}
        />
      )}
      {document.content_type !== 'application/pdf' && saveState === 'failed' && (
        <div className="notice error-notice" role="alert">
          <span>Save failed. Sangam stopped retrying so it will not keep sending a failing request.</span>
          <button type="button" onClick={() => sessions.retrySave(documentId)}>
            Retry save
          </button>
        </div>
      )}
      {document.content_type !== 'application/pdf' && saveState === 'offline' && (
        <div className="notice offline-notice" role="status" aria-live="polite">
          {offlineRecoveryMessage(session.draftPersistenceState)}
        </div>
      )}
      {document.content_type !== 'application/pdf' &&
        (session.draftPersistenceState === 'failed' || session.draftRetrying) && (
          <DraftRecoveryNotice
            title={document.title}
            contentType={document.content_type}
            content={content}
            operation={session.draftPersistenceOperation}
            error={session.draftPersistenceError}
            retrying={session.draftRetrying === true}
            onRetry={() => sessions.retryDraftPersistence(documentId)}
          />
        )}
      {source.captureError && (
        <StateMessage
          compact
          kind="error"
          title="Evidence could not be kept"
          description={source.captureError}
        />
      )}
      {imageUpload.error && (
        <StateMessage
          compact
          kind="error"
          title="Image not added"
          description={imageUpload.error}
          action={
            <button type="button" onClick={() => setImageUpload((state) => ({ ...state, error: null }))}>
              Dismiss
            </button>
          }
        />
      )}
      {citationTarget?.revisionId && (
        <CitedRevisionEvidence
          document={document}
          target={citationTarget}
          revision={citedRevision}
          loading={citedHistoryQuery.isLoading}
          error={citedHistoryQuery.isError || (citedHistoryQuery.isSuccess && !citedRevision)}
          onClose={() => {
            const url = new URL(window.location.href)
            for (const key of CITATION_PARAM_KEYS) url.searchParams.delete(key)
            clearCitationNavigation(documentId)
            window.history.replaceState(window.history.state, '', url)
            setCitationTarget(null)
          }}
        />
      )}
      {staleDraftCitations.length > 0 && (
        <aside className="source-recheck-callout" role="alert" aria-label="Source changed alert">
          <div className="source-recheck-callout-header">
            <div className="source-recheck-callout-title">
              <AlertTriangle size="var(--icon-control)" style={{ flexShrink: 0 }} />
              <div>
                <strong>The source behind this paragraph has changed.</strong>
                <p>
                  {staleDraftCitations[0]?.sourceDoc.title}: {staleDraftCitations[0]?.reason}. Compare the old
                  passage with the new one to decide whether to update the reference or revise your
                  conclusion.
                </p>
              </div>
            </div>
            <button
              type="button"
              className="panel-button"
              onClick={() => {
                const target = staleDraftCitations[0]
                if (!target) return
                setRecheckComparisonItem({
                  id: target.citation.id,
                  sourceDocumentId: target.citation.sourceDocumentId,
                  sourceTitle: target.citation.sourceTitle,
                  pinnedRevisionId: target.citation.pinnedRevisionId,
                  selectedText: target.citation.selectedText || target.matchingEvidence?.selectedText || '',
                  claim: target.citation.claim || target.matchingEvidence?.claim || undefined,
                  sourceCurrentRevisionId: target.sourceDoc.current_revision_id,
                  // SAFETY: Document items may optionally include superseded_by_title from superseding joins.
                  sourceSupersededByTitle:
                    'superseded_by_title' in target.sourceDoc
                      ? (target.sourceDoc as { superseded_by_title?: string }).superseded_by_title
                      : undefined,
                  evidenceItem: target.matchingEvidence,
                })
              }}
            >
              Compare the old passage with the new one
            </button>
          </div>
        </aside>
      )}
      {recheckComparisonItem && (
        <SourceVersionComparisonModal
          item={recheckComparisonItem}
          onClose={() => setRecheckComparisonItem(null)}
          onUpdateRevision={handleUpdateDraftCitationRevision}
          onReviseConclusion={() => sessions.updateSession(documentId, { mode: 'edit' })}
        />
      )}
      <div className={`editing-surface mode-${mode}`}>
        {document.content_type === 'application/pdf' && (
          <Suspense fallback={<div className="center-message">Preparing PDF reader…</div>}>
            <PdfResearchWorkspace document={document} />
          </Suspense>
        )}
        {document.content_type !== 'application/pdf' && mode !== 'preview' && (
          <Suspense fallback={<div className="editor muted">Preparing editor…</div>}>
            <MarkdownEditor
              ref={editorRef}
              value={content}
              contentType={document.content_type}
              availableDocuments={documentsQuery.data}
              currentDocumentId={documentId}
              onChange={handleEditorChange}
              onSelectionChange={(nextSelection) =>
                sessions.updateSession(documentId, { selection: nextSelection })
              }
              initialViewState={session.viewState}
              onViewStateChange={(viewState) => {
                const snapshot = sessions.getSession(documentId).content ?? document.content
                source.rememberEditorSelection(viewState, snapshot)
                sessions.updateSession(documentId, { viewState })
              }}
              focusOnOpen={session.focusOnOpen}
              onFocused={() => sessions.updateSession(documentId, { focusOnOpen: false })}
              onReady={registerReadyEditor}
              onImageFiles={(files) => void uploadImages(files)}
              onSelectionSettled={source.setEditorSelection}
            />
          </Suspense>
        )}
        {mode !== 'edit' && document.content_type === 'text/markdown' && (
          <Suspense fallback={<div className="markdown-preview muted">Preparing preview…</div>}>
            <MarkdownPreview content={settledContent} readable resolveAsset={resolveAsset} />
          </Suspense>
        )}
        {mode !== 'edit' && document.content_type === 'text/csv' && (
          <Suspense fallback={<div className="csv-preview muted">Preparing table…</div>}>
            <CsvPreview content={settledContent} />
          </Suspense>
        )}
        {mode !== 'edit' && document.content_type === 'text/html' && (
          <Suspense fallback={<div className="markdown-preview muted">Preparing HTML preview…</div>}>
            {htmlJavascript.data?.enabled && saveState === 'saved' ? (
              <TrustedHtmlPreview document={document} revisionId={document.current_revision_id} />
            ) : (
              <HtmlPreview content={settledContent} />
            )}
          </Suspense>
        )}
        {mode !== 'edit' && document.content_type === 'text/html' && (
          <SelectableHtmlText content={settledContent} />
        )}
      </div>
      {document.content_type !== 'application/pdf' && mode !== 'preview' && (
        <div className="editor-tools">
          <label>
            Internal link
            <select
              aria-label="Internal link"
              value={linkTarget}
              onChange={(event) => setLinkTarget(event.target.value)}
            >
              <option value="">Choose a document…</option>
              {linkOptions}
            </select>
          </label>
          <button type="button" disabled={!linkTarget} onClick={insertLink}>
            Insert link
          </button>
          {document.content_type === 'text/markdown' && (
            <>
              <button
                type="button"
                className="secondary-action"
                disabled={imageUpload.pending > 0}
                title="Add an image to the workspace attachments folder"
                onClick={() => imageInputRef.current?.click()}
              >
                <ImagePlus size="var(--icon-inline)" /> {imageUpload.pending ? 'Adding image…' : 'Image'}
              </button>
              <input
                ref={imageInputRef}
                type="file"
                hidden
                multiple
                accept={SUPPORTED_IMAGE_TYPES.join(',')}
                aria-label="Add image"
                onChange={(event) => {
                  const files = [...(event.currentTarget.files ?? [])]
                  event.currentTarget.value = ''
                  if (files.length) void uploadImages(files)
                }}
              />
            </>
          )}
          {Boolean(selection.selectedCharacters && selection.selectedCharacters > 0) && (
            <button
              type="button"
              className="secondary-action"
              onClick={() => {
                const captured = source.editorSnapshot.current
                const snapshot = captured?.content ?? ''
                const sel = captured?.selectedText ?? ''
                if (!sel) return
                void source
                  .keepSelection(sel, snapshot, captured?.revisionId, captured?.occurrence ?? 0)
                  .catch(() => {})
              }}
              title="Keep selected text as evidence"
            >
              <BookmarkCheck size="var(--icon-inline)" /> Keep evidence
            </button>
          )}
          <span>
            Ln {selection.line}, Col {selection.column}
            {selection.selectedCharacters ? ` · ${selection.selectedCharacters} selected` : ''}
          </span>
          <span className="desktop-shortcut">
            <kbd>⌘F</kbd>
            <small>find/replace</small>
          </span>
        </div>
      )}
      {activeSelection && (
        <TextSelectionToolbar
          key={`${documentId}:${activeSelection.revisionId ?? 'draft'}:${activeSelection.occurrence}:${activeSelection.selectedText}`}
          documentId={document.document_id}
          documentTitle={document.title}
          documentPath={document.path}
          contentType={document.content_type}
          pinnedRevisionId={activeSelection.revisionId}
          selectedText={activeSelection.selectedText}
          anchor={activeSelection.anchor}
          portalContainer={activeSelection.portalContainer}
          onDismiss={source.dismissSelection}
          onKeep={() =>
            source.keepSelection(
              activeSelection.selectedText,
              activeSelection.sourceContent,
              activeSelection.revisionId,
              activeSelection.occurrence,
            )
          }
          onComment={(body) =>
            source.commentOnSelection(
              activeSelection.selectedText,
              activeSelection.sourceContent,
              activeSelection.revisionId,
              activeSelection.occurrence,
              body,
            )
          }
          onAsk={() => void source.askAbout(activeSelection.selectedText)}
        />
      )}
      {editorSelection &&
        !activeSelection &&
        mode !== 'preview' &&
        document.content_type !== 'application/pdf' && (
          <TextSelectionToolbar
            key={`editor:${editorSelection.rect.left}:${editorSelection.rect.top}:${editorSelection.text.length}`}
            documentId={document.document_id}
            documentTitle={document.title}
            documentPath={document.path}
            contentType={document.content_type}
            selectedText={editorSelection.text}
            anchor={editorSelection.rect}
            onDismiss={() => source.setEditorSelection(null)}
            onFormat={
              document.content_type === 'text/markdown'
                ? (format) => editorRef.current?.applyFormat(format)
                : undefined
            }
            onKeep={() => {
              const captured = source.editorSnapshot.current
              if (!captured?.selectedText) return Promise.reject(new Error('Select the passage again.'))
              return source.keepSelection(
                captured.selectedText,
                captured.content,
                captured.revisionId,
                captured.occurrence,
              )
            }}
            onComment={(body) => {
              const captured = source.editorSnapshot.current
              if (!captured?.selectedText) return Promise.reject(new Error('Select the passage again.'))
              return source.commentOnSelection(
                captured.selectedText,
                captured.content,
                captured.revisionId,
                captured.occurrence,
                body,
              )
            }}
            onAsk={() => void source.askAbout(editorSelection.text)}
          />
        )}
    </section>
  )
}

function CitedRevisionEvidence({
  document,
  target,
  revision,
  loading,
  error,
  onClose,
}: {
  document: Document
  target: CitationTarget
  revision?: Revision
  loading: boolean
  error: boolean
  onClose: () => void
}) {
  const current = target.revisionId === document.current_revision_id
  const ref = useRef<HTMLElement>(null)
  const quoteRef = useRef<HTMLElement>(null)
  const hasQuote = !target.textLocator && target.quoteStart !== undefined && target.quoteEnd !== undefined
  const quoteLocator = useMemo<TextLocator | undefined>(
    () =>
      !target.textLocator &&
      revision &&
      target.quoteStart !== undefined &&
      target.quoteEnd !== undefined &&
      Number.isInteger(target.quoteStart) &&
      Number.isInteger(target.quoteEnd) &&
      target.quoteStart >= 0 &&
      target.quoteEnd > target.quoteStart &&
      target.quoteEnd <= revision.content.length
        ? {
            exact: revision.content.slice(target.quoteStart, target.quoteEnd),
            start: target.quoteStart,
            end: target.quoteEnd,
            prefix: '',
            suffix: '',
            representation: 'source',
          }
        : undefined,
    [revision, target],
  )
  const locator = target.textLocator ?? quoteLocator
  const sourceText = revision ? evidenceTextForLocator(revision.content, document.content_type, locator) : ''
  const passage =
    locator && sourceText.slice(locator.start, locator.end) === locator.exact
      ? locator
      : locator
        ? locatePassage(sourceText, locator.exact)
        : undefined
  useEffect(() => {
    if (!revision || !locator) return
    const frame = requestAnimationFrame(() => {
      if (hasQuote && quoteLocator) {
        quoteRef.current?.scrollIntoView({ block: 'nearest' })
        quoteRef.current?.focus({ preventScroll: true })
        return
      }
      ref.current?.focus({ preventScroll: true })
      ref.current?.querySelector('mark')?.scrollIntoView({ block: 'center' })
    })
    return () => cancelAnimationFrame(frame)
  }, [revision, target, locator, hasQuote, quoteLocator])
  return (
    <section ref={ref} tabIndex={-1} className="citation-evidence" aria-labelledby="citation-evidence-title">
      <header>
        <div>
          <p className="section-label">Pinned chat citation</p>
          <strong id="citation-evidence-title">
            {current ? 'Cited revision is the current head' : 'Source changed since this citation'}
          </strong>
          <small>
            Cited {shortRevision(target.revisionId)} · current {shortRevision(document.current_revision_id)}
          </small>
        </div>
        <button type="button" className="secondary-action" onClick={onClose}>
          Close cited revision
        </button>
      </header>
      {loading && <StateMessage compact kind="loading" title="Loading the immutable cited revision…" />}
      {error && (
        <StateMessage
          compact
          kind="error"
          title="The cited revision is not available in this document’s history"
          description="The current head has not been substituted."
        />
      )}
      {quoteLocator && document.content_type !== 'application/pdf' && (
        <section
          ref={quoteRef}
          tabIndex={-1}
          className="citation-quote"
          aria-label="Exact cited passage"
          data-source-revision={revision?.revision_id}
        >
          <p className="section-label">Exact cited passage</p>
          <blockquote>{quoteLocator.exact}</blockquote>
        </section>
      )}
      {revision && hasQuote && !quoteLocator && (
        <StateMessage
          compact
          kind="error"
          title="The passage locator is outside this revision"
          description="The current head has not been substituted."
        />
      )}
      {revision && (
        <details open data-source-revision={revision.revision_id}>
          <summary>Exact cited content</summary>
          {document.content_type === 'text/markdown' ? (
            <Suspense fallback={<div className="markdown-preview muted">Preparing cited Markdown…</div>}>
              <MarkdownPreview content={revision.content} />
            </Suspense>
          ) : document.content_type === 'text/html' ? (
            <Suspense fallback={<div className="markdown-preview muted">Preparing cited HTML…</div>}>
              <HtmlPreview content={revision.content} />
            </Suspense>
          ) : document.content_type === 'text/csv' ? (
            <Suspense fallback={<div className="csv-preview muted">Preparing cited table…</div>}>
              <CsvPreview content={revision.content} />
            </Suspense>
          ) : null}
          {document.content_type === 'text/html' && <SelectableHtmlText content={revision.content} />}
          {passage && (
            <pre className="cited-source-text" aria-label="Exact cited passage">
              {sourceText.slice(0, passage.start)}
              <mark>{sourceText.slice(passage.start, passage.end)}</mark>
              {sourceText.slice(passage.end)}
            </pre>
          )}
          {locator && !passage && (
            <StateMessage
              compact
              kind="error"
              title="The cited passage is absent from this revision"
              description="The pin has been preserved. The current head has not been substituted."
            />
          )}
        </details>
      )}
    </section>
  )
}

function shortRevision(value?: string) {
  if (!value) return 'unknown revision'
  return value.length > 12 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value
}

function MobileInspectorToggle() {
  const { preferences, updatePreferences } = useTheme()
  if (preferences.rightVisible) return null
  return (
    <button
      type="button"
      className="icon-button mobile-inspector-toggle pdf-mobile-inspector-toggle"
      aria-label="Open document inspector"
      title="Open document inspector"
      onClick={() => updatePreferences({ rightVisible: true, rightTab: 'research' })}
    >
      <PanelRightOpen size="var(--icon-control)" />
    </button>
  )
}

type DocumentDetails = { title: string; path: string }

/**
 * The title and path inputs. They mount with the dialog, and a field the person has not
 * edited follows the document, so saving a path never restores an older title.
 */
function DocumentDetailsFields({
  document,
  busy,
  onSave,
}: {
  document: Document
  busy: boolean
  onSave: (details: DocumentDetails) => void
}) {
  const [edited, setEdited] = useState<Partial<DocumentDetails>>({})
  const title = edited.title ?? document.title
  const path = edited.path ?? document.path ?? ''
  return (
    <>
      <label>
        Title
        <input
          value={title}
          onChange={(event) => {
            const { value } = event.target
            setEdited((current) => ({ ...current, title: value }))
          }}
        />
      </label>
      <label>
        Workspace path
        <input
          value={path}
          onChange={(event) => {
            const { value } = event.target
            setEdited((current) => ({ ...current, path: value }))
          }}
        />
      </label>
      <button
        type="button"
        className="secondary-action"
        disabled={busy}
        onClick={() => onSave({ title, path })}
      >
        Save details
      </button>
    </>
  )
}

function DocumentToolbar({
  document,
  saveState,
  mode,
  onMode,
  canCloseGroup,
  onSplit,
  onCloseGroup,
  onUpdated,
  onDeleted,
}: {
  document: Document
  saveState: SaveState
  mode: EditorMode
  onMode: (mode: EditorMode) => void
  canCloseGroup: boolean
  onSplit: (direction: 'horizontal' | 'vertical') => void
  onCloseGroup: () => void
  onUpdated: (document: Document) => void
  onDeleted: () => Promise<void>
}) {
  const navigate = useNavigate()
  const sessions = useDocumentSessions()
  const saveDetails = useMutation({
    mutationFn: async ({ title, path }: DocumentDetails) => {
      let current = document
      if (title !== document.title) current = await sessions.rename(document.document_id, title)
      if (path !== (document.path ?? '')) {
        current = document.path
          ? await api.moveDocument(current, path)
          : await api.materializeDocument(current, path)
      }
      return current
    },
    onSuccess: onUpdated,
  })
  const duplicate = useMutation({
    mutationFn: () => api.duplicateDocument(document),
    onSuccess: async (created) =>
      navigate({ to: '/documents/$documentId', params: { documentId: created.document_id } }),
  })
  const remove = useMutation({ mutationFn: () => api.deleteDocument(document), onSuccess: onDeleted })
  const { updatePreferences } = useTheme()
  const busy = saveState !== 'saved' || saveDetails.isPending || duplicate.isPending || remove.isPending
  const changeMode = (nextMode: EditorMode) => {
    onMode(nextMode)
    updatePreferences({ editorMode: nextMode })
  }
  const openChat = () => {
    void navigate({
      to: '/chat',
      search: {
        document: document.document_id,
        revision: document.current_revision_id,
        returnTo: `/documents/${document.document_id}`,
      },
    })
  }
  return (
    <div className="document-toolbar">
      <div className="mode-switch" role="radiogroup" aria-label="Editor view">
        {(['edit', 'split', 'preview'] as const).map((candidate) => (
          <button
            key={candidate}
            role="radio"
            aria-checked={mode === candidate}
            className={`${mode === candidate ? 'active' : ''} ${
              candidate === 'split' ? 'mode-split-button' : ''
            }`.trim()}
            onClick={() => changeMode(candidate)}
          >
            {candidate.charAt(0).toUpperCase() + candidate.slice(1)}
          </button>
        ))}
      </div>
      <div className="document-toolbar-actions">
        <div className="mobile-document-actions" aria-label="Document actions">
          <button type="button" className="secondary-action" onClick={openChat}>
            <MessageSquare size="var(--icon-inline)" /> Ask
          </button>
        </div>
        {document.content_type === 'text/csv' && (
          <a className="secondary-action" href={api.workbookUrl([document.document_id])} download>
            <Download size="var(--icon-inline)" /> Download Excel
          </a>
        )}
        <ActionDialog
          label="Document actions"
          icon={<MoreHorizontal size="var(--icon-control)" />}
          className="document-actions-trigger"
        >
          {(close) => (
            <div className="document-actions-form">
              <div className="document-layout-actions">
                <button
                  type="button"
                  className="secondary-action"
                  disabled={!canSplitActiveGroup('horizontal')}
                  onClick={() => {
                    onSplit('horizontal')
                    close()
                  }}
                >
                  <Columns2 size="var(--icon-inline)" /> Split right
                </button>
                <button
                  type="button"
                  className="secondary-action"
                  disabled={!canSplitActiveGroup('vertical')}
                  onClick={() => {
                    onSplit('vertical')
                    close()
                  }}
                >
                  <Rows2 size="var(--icon-inline)" /> Split down
                </button>
                {canCloseGroup && (
                  <button
                    type="button"
                    className="secondary-action"
                    onClick={() => {
                      onCloseGroup()
                      close()
                    }}
                  >
                    <PanelRightClose size="var(--icon-inline)" /> Close group
                  </button>
                )}
              </div>
              <hr />
              <DocumentDetailsFields
                document={document}
                busy={busy}
                onSave={(details) => saveDetails.mutate(details, { onSuccess: close })}
              />
              <button
                type="button"
                className="secondary-action"
                disabled={busy}
                onClick={() => duplicate.mutate(undefined, { onSuccess: close })}
              >
                Duplicate
              </button>
              <button
                type="button"
                className="danger-button"
                disabled={busy}
                onClick={() => remove.mutate(undefined, { onSuccess: close })}
              >
                Move to trash
              </button>
              {(saveDetails.isError || duplicate.isError || remove.isError) && (
                <StateMessage
                  compact
                  kind="error"
                  title={writeFailureMessage(
                    saveDetails.error ?? duplicate.error ?? remove.error,
                    'The document action could not be completed.',
                  )}
                />
              )}
            </div>
          )}
        </ActionDialog>
        <button
          type="button"
          className="icon-button mobile-inspector-toggle"
          aria-label="Open document inspector"
          title="More document tools"
          onClick={() => updatePreferences({ rightVisible: true })}
        >
          <PanelRightOpen size="var(--icon-control)" />
        </button>
      </div>
    </div>
  )
}

export function MobileCompanionBar({ currentDocument }: { currentDocument: Document }) {
  const workbench = useWorkbench()
  const navigate = useNavigate()
  const groups = collectGroups(workbench.root)
  const isPdf = currentDocument.content_type === 'application/pdf'
  const isCurrentDraft =
    !isPdf && (currentDocument.path?.startsWith('drafts/') || !currentDocument.path?.startsWith('sources/'))

  const currentGroup = groups.find((g) => g.tabs.some((t) => t.documentId === currentDocument.document_id))
  const otherGroup = groups.find((g) => g.activeTabId && g.activeTabId !== currentDocument.document_id)
  const otherTabInGroup = currentGroup?.tabs.find((t) => t.documentId !== currentDocument.document_id)
  const candidateDocId = otherGroup?.activeTabId ?? otherTabInGroup?.documentId

  const candidateDocQuery = useQuery({
    queryKey: queryKeys.document.detail(candidateDocId),
    queryFn: () =>
      candidateDocId ? api.getDocument(candidateDocId) : Promise.reject(new Error('No candidate document')),
    enabled: Boolean(candidateDocId),
  })

  // SAFETY: In non-strict router context, search params may contain an optional project query parameter.
  const search = useSearch({ strict: false }) as { project?: string }
  const projectQuery = useQuery<ProjectDetail | null>({
    queryKey: queryKeys.projects.detail(search?.project),
    queryFn: () => (search?.project ? api.getProject(search.project) : null),
    enabled: Boolean(search?.project),
  })

  const projectDocs = projectQuery.data?.documents ?? []
  const connectedProjectDoc = isCurrentDraft
    ? projectDocs.find((d) => d.role === 'source' && d.document_id !== currentDocument.document_id)
    : projectDocs.find(
        (d) => (d.role === 'draft' || d.role === 'note') && d.document_id !== currentDocument.document_id,
      )

  const targetDoc = candidateDocQuery.data
  const targetId = targetDoc?.document_id ?? connectedProjectDoc?.document_id
  const targetTitle = targetDoc?.title ?? connectedProjectDoc?.document_title ?? ''
  const targetPath = targetDoc?.path ?? connectedProjectDoc?.document_path ?? ''
  const targetIsPdf = targetDoc?.content_type === 'application/pdf' || targetPath.endsWith('.pdf')
  const targetLabel = targetIsPdf || targetPath.startsWith('sources/') ? 'source' : 'draft'

  if (!targetId) return null

  const handleSwitch = () => {
    if (otherGroup && otherGroup.activeTabId === targetId) {
      workbench.setActiveGroup(otherGroup.id)
    } else if (currentGroup && otherTabInGroup?.documentId === targetId) {
      workbench.activateTab(currentGroup.id, targetId)
    }
    void navigate({
      to: '/documents/$documentId',
      params: { documentId: targetId },
      search: (prev) => prev,
    })
  }

  return (
    <div className="mobile-companion-bar" role="region" aria-label="Connected companion surface">
      <button
        type="button"
        className="mobile-companion-button"
        onClick={handleSwitch}
        aria-label={`Switch to connected ${targetLabel}: ${targetTitle || 'Untitled'}`}
      >
        <ArrowRightLeft
          size="var(--icon-inline)"
          className="mobile-companion-icon-switch"
          aria-hidden="true"
        />
        <span className="mobile-companion-meta">Switch to {targetLabel}:</span>
        <span className="mobile-companion-title">{targetTitle || targetPath || 'Untitled'}</span>
      </button>
    </div>
  )
}
