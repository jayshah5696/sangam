import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type PointerEvent as ReactPointerEvent,
  type SetStateAction,
} from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Copy,
  Map as MapIcon,
  Maximize2,
  MessageSquare,
  Quote,
  StickyNote,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import {
  getDocument,
  GlobalWorkerOptions,
  TextLayer,
  type PDFDocumentProxy,
  type PDFPageProxy,
} from 'pdfjs-dist'
import workerSource from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { api, type Annotation, type Document } from '../api'
import type { PdfViewState } from '../documentSessions'
import { normalizePdfRect, pageAtOffset } from '../pdfGeometry'
import {
  idlePdfInteraction,
  pdfInteractionReducer,
  rectFromPoints,
  type PdfInteraction,
  type PdfInteractionEvent,
  type PdfPoint,
} from '../pdfInteraction'
import { citationLink } from '../citationNavigation'
import { PdfAnnotationPreview } from './PdfAnnotationPreview'
import { PdfSelectionToolbar, type PdfTextSelection } from './PdfSelectionToolbar'
import { annotationTypeLabel, type AnnotationDraft } from './pdfResearchTypes'
import { queryKeys } from '../queryKeys'
import { StateMessage } from './ui/StateMessage'

GlobalWorkerOptions.workerSrc = workerSource

type PageSize = { width: number; height: number }
type PdfLoad =
  | { status: 'loading' }
  | { status: 'ready'; pdf: PDFDocumentProxy; pageSize: PageSize }
  | { status: 'error'; message: string }
type AreaDrag = Extract<PdfInteraction, { mode: 'areaDragging' }>

const defaultPageSize: PageSize = { width: 612, height: 792 }

const noAnnotations: Annotation[] = []

type PdfViewerProps = {
  document: Document
  pdfState: PdfViewState
  setPageNumber: (pageNumber: number) => void
  updatePdfState: (patch: Partial<PdfViewState>) => void
  annotations: Annotation[]
  onSelectAnnotation: (annotationId: string) => void
  onOpenResearch: () => void
  setDraft: Dispatch<SetStateAction<AnnotationDraft | null>>
}

/** One reader per document, so no page, selection, or drag outlives the PDF it belongs to. */
export function PdfViewer(props: PdfViewerProps) {
  return <PdfReader key={props.document.document_id} {...props} />
}

function PdfReader({
  document,
  pdfState,
  setPageNumber,
  updatePdfState,
  annotations,
  onSelectAnnotation,
  onOpenResearch,
  setDraft,
}: PdfViewerProps) {
  const queryClient = useQueryClient()
  const pageNumber = pdfState.pageNumber
  const scrollRef = useRef<HTMLDivElement>(null)
  const initialStateRef = useRef(pdfState)
  useEffect(() => {
    initialStateRef.current = pdfState
  }, [pdfState])
  const [load, setLoad] = useState<PdfLoad>({ status: 'loading' })
  const [loadAttempt, setLoadAttempt] = useState(0)
  const pdf = load.status === 'ready' ? load.pdf : null
  const pageSize = load.status === 'ready' ? load.pageSize : defaultPageSize
  const [availableWidth, setAvailableWidth] = useState(0)
  const [interaction, dispatch] = useReducer(pdfInteractionReducer, idlePdfInteraction)
  const latestInteraction = useRef(interaction)
  useEffect(() => {
    latestInteraction.current = interaction
  }, [interaction])
  const textSelection = interaction.mode === 'textSelected' ? interaction.selection : null
  const isSelectingArea = interaction.mode === 'areaArmed' || interaction.mode === 'areaDragging'
  const createHighlight = useMutation({
    mutationFn: ({ selection, color }: { selection: PdfTextSelection; color: string }) =>
      api.createAnnotation(document.document_id, {
        page_number: selection.pageNumber,
        annotation_type: 'text_highlight',
        selected_text: selection.selectedText,
        geometry: selection.geometry,
        color,
      }),
    onSuccess: async (_annotation, { selection }) => {
      await queryClient.invalidateQueries({
        queryKey: queryKeys.annotations.forDocument(document.document_id),
      })
      const current = latestInteraction.current
      if (current.mode !== 'textSelected' || current.selection !== selection) return
      dispatch({ type: 'textDismissed', selection })
      window.getSelection()?.removeAllRanges()
    },
  })
  const retryExtraction = useMutation({
    mutationFn: () => api.retryPdfExtraction(document.document_id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.document.detail(document.document_id) })
    },
  })

  useEffect(() => {
    const task = getDocument({ url: api.pdfContentUrl(document.document_id) })
    let active = true
    const open = async () => {
      const loaded = await task.promise
      const firstPage = await loaded.getPage(1)
      if (!active) return
      const { width, height } = firstPage.getViewport({ scale: 1 })
      setLoad({ status: 'ready', pdf: loaded, pageSize: { width, height } })
    }
    open().catch((error) => {
      if (active)
        setLoad({ status: 'error', message: error instanceof Error ? error.message : String(error) })
    })
    return () => {
      active = false
      void task.destroy()
    }
  }, [document.document_id, loadAttempt])
  const retryLoad = () => {
    setLoad({ status: 'loading' })
    setLoadAttempt((attempt) => attempt + 1)
  }

  useEffect(() => {
    const host = scrollRef.current
    if (!host) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setAvailableWidth(entry.contentRect.width)
    })
    observer.observe(host)
    return () => observer.disconnect()
  }, [])

  const fitScale = Math.max(0.4, Math.min(2.4, (availableWidth - 32) / pageSize.width))
  const effectiveScale = pdfState.zoomMode === 'fit-width' && availableWidth ? fitScale : pdfState.scale

  useLayoutEffect(() => {
    const host = scrollRef.current
    if (!pdf || !host || host.clientHeight === 0) return
    const state = initialStateRef.current
    const boundedPage = Math.min(Math.max(state.pageNumber, 1), pdf.numPages)
    if (state.scrollTop > 0) host.scrollTop = state.scrollTop
    else if (boundedPage > 1) pageElement(document.document_id, boundedPage)?.scrollIntoView()
  }, [pdf, availableWidth, effectiveScale, document.document_id])

  const scrollToPage = (next: number) => {
    const bounded = Math.min(Math.max(next, 1), pdf?.numPages ?? 1)
    const host = scrollRef.current
    const target = pageElement(document.document_id, bounded)
    if (host && target) {
      target.scrollIntoView({ block: 'start' })
      setPageNumber(bounded)
    } else {
      setPageNumber(bounded)
    }
  }
  const chooseScale = (nextScale: number) => {
    updatePdfState({ scale: nextScale, zoomMode: 'custom' })
  }
  const fitWidth = () => {
    updatePdfState({ scale: effectiveScale, zoomMode: 'fit-width' })
  }
  const dismissSelection = useCallback(() => {
    dispatch({ type: 'textDismissed' })
    window.getSelection()?.removeAllRanges()
  }, [])
  const captureSelection = useCallback((selection: PdfTextSelection) => {
    dispatch({ type: 'textSelected', selection, scrollTop: scrollRef.current?.scrollTop ?? null })
  }, [])
  const toggleArea = () => {
    dispatch({ type: 'areaToggled' })
    window.getSelection()?.removeAllRanges()
  }

  const annotationsByPage = useMemo(() => {
    const byPage = new Map<number, Annotation[]>()
    for (const annotation of annotations) {
      const page = byPage.get(annotation.page_number)
      if (page) page.push(annotation)
      else byPage.set(annotation.page_number, [annotation])
    }
    return byPage
  }, [annotations])

  return (
    <section className="pdf-reader">
      <div className="pdf-toolbar">
        <div className="pdf-toolbar-group">
          <div className="pdf-page-controls">
            <button
              className="icon-button"
              title="Previous page"
              aria-label="Previous PDF page"
              disabled={pageNumber <= 1}
              onClick={() => scrollToPage(pageNumber - 1)}
            >
              <ChevronLeft size="var(--icon-control)" />
            </button>
            <label>
              <span className="pdf-page-word">Page</span>
              <input
                inputMode="numeric"
                aria-label="PDF page number"
                key={pageNumber}
                defaultValue={pageNumber}
                onBlur={(event) => {
                  const next = Number(event.currentTarget.value)
                  if (pdf && Number.isInteger(next) && next >= 1 && next <= pdf.numPages) scrollToPage(next)
                  else event.currentTarget.value = String(pageNumber)
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return
                  const next = Number(event.currentTarget.value)
                  if (pdf && Number.isInteger(next) && next >= 1 && next <= pdf.numPages) scrollToPage(next)
                }}
              />
              <span>of {pdf?.numPages ?? document.pdf_page_count ?? '…'}</span>
            </label>
            <button
              className="icon-button"
              title="Next page"
              aria-label="Next PDF page"
              disabled={!pdf || pageNumber >= pdf.numPages}
              onClick={() => scrollToPage(pageNumber + 1)}
            >
              <ChevronRight size="var(--icon-control)" />
            </button>
          </div>
          <div className="pdf-zoom-controls">
            <button
              className="icon-button"
              title="Zoom out"
              aria-label="Zoom out"
              disabled={effectiveScale <= 0.4}
              onClick={() => chooseScale(Math.max(0.4, Number((effectiveScale - 0.2).toFixed(1))))}
            >
              <ZoomOut size="var(--icon-control)" />
            </button>
            <output aria-label="PDF zoom">{Math.round(effectiveScale * 100)}%</output>
            <button
              className="icon-button"
              title="Zoom in"
              aria-label="Zoom in"
              disabled={effectiveScale >= 2.4}
              onClick={() => chooseScale(Math.min(2.4, Number((effectiveScale + 0.2).toFixed(1))))}
            >
              <ZoomIn size="var(--icon-control)" />
            </button>
            <button
              className={pdfState.zoomMode === 'fit-width' ? 'icon-button active' : 'icon-button'}
              type="button"
              aria-label="Fit PDF to width"
              title="Fit to width"
              onClick={fitWidth}
            >
              <Maximize2 size="var(--icon-control)" />
            </button>
          </div>
        </div>
        <div className="pdf-toolbar-actions">
          <button
            className={isSelectingArea ? 'icon-button active' : 'icon-button'}
            type="button"
            title={isSelectingArea ? 'Cancel area selection' : 'Highlight an area'}
            aria-label={isSelectingArea ? 'Cancel area selection' : 'Area highlight'}
            onClick={toggleArea}
          >
            <MapIcon size="var(--icon-control)" />
          </button>
          <button
            type="button"
            className="icon-button"
            title="Copy page link"
            aria-label="Copy page link"
            onClick={() =>
              void navigator.clipboard.writeText(
                `[${document.title}, p. ${pageNumber}](${citationLink({ documentId: document.document_id, pageNumber })})`,
              )
            }
          >
            <Copy size="var(--icon-control)" />
          </button>
        </div>
      </div>
      {document.pdf_extraction_status !== 'ready' && (
        <div className={`pdf-extraction-state ${document.pdf_extraction_status ?? 'pending'}`}>
          <span>
            {document.pdf_extraction_status === 'failed'
              ? 'The text of this PDF could not be read. You cannot search it.'
              : 'Reading the text of this PDF…'}
          </span>
          {document.pdf_extraction_error && <small>{document.pdf_extraction_error}</small>}
          {document.pdf_extraction_status === 'failed' && (
            <button disabled={retryExtraction.isPending} onClick={() => retryExtraction.mutate()}>
              Retry
            </button>
          )}
        </div>
      )}
      <div
        className="pdf-page-scroll"
        ref={scrollRef}
        onScroll={(event) => {
          const host = event.currentTarget
          if (host.clientHeight === 0) return
          if (
            interaction.mode === 'textSelected' &&
            interaction.scrollTop !== null &&
            host.scrollTop !== interaction.scrollTop
          )
            dismissSelection()
          const position = host.scrollTop + host.offsetTop + host.clientHeight * 0.35
          updatePdfState({
            scrollTop: host.scrollTop,
            pageNumber: pageAtOffset(host.querySelectorAll<HTMLElement>('[data-pdf-page]'), position),
          })
        }}
      >
        {load.status === 'loading' && <StateMessage kind="loading" title="Opening PDF" />}
        {load.status === 'error' && (
          <StateMessage
            kind="error"
            title="The PDF could not be opened"
            description={load.message}
            action={
              <button type="button" className="secondary-action" onClick={retryLoad}>
                Retry
              </button>
            }
          />
        )}
        {pdf &&
          Array.from({ length: pdf.numPages }, (_, index) => {
            const number = index + 1
            return (
              <PdfPage
                key={number}
                pdf={pdf}
                documentId={document.document_id}
                pageNumber={number}
                scale={effectiveScale}
                pageSize={pageSize}
                annotations={annotationsByPage.get(number) ?? noAnnotations}
                active={Math.abs(number - pageNumber) <= 1}
                isSelectingArea={
                  interaction.mode === 'areaDragging'
                    ? number === interaction.pageNumber
                    : interaction.mode === 'areaArmed' && number === pageNumber
                }
                drag={
                  interaction.mode === 'areaDragging' && interaction.pageNumber === number
                    ? interaction
                    : null
                }
                onSelectAnnotation={onSelectAnnotation}
                onTextSelection={captureSelection}
                setDraft={setDraft}
                dispatch={dispatch}
              />
            )
          })}
      </div>
      {textSelection && (
        <PdfSelectionToolbar
          key={`${textSelection.pageNumber}:${textSelection.selectedText}:${JSON.stringify(textSelection.geometry)}`}
          pinnedRevisionId={document.current_revision_id}
          documentId={document.document_id}
          documentTitle={document.title}
          selection={textSelection}
          pending={createHighlight.isPending}
          onHighlight={(color) => createHighlight.mutate({ selection: textSelection, color })}
          onAddNote={() => {
            setDraft({
              annotationType: 'comment',
              selectedText: textSelection.selectedText,
              geometry: textSelection.geometry,
            })
            onOpenResearch()
            dispatch({ type: 'textDismissed' })
          }}
          onDismiss={dismissSelection}
        />
      )}
    </section>
  )
}

const PdfPage = memo(function PdfPage({
  pdf,
  documentId,
  pageNumber,
  scale,
  pageSize,
  annotations,
  active,
  isSelectingArea,
  drag,
  onSelectAnnotation,
  onTextSelection,
  setDraft,
  dispatch,
}: {
  pdf: PDFDocumentProxy
  documentId: string
  pageNumber: number
  scale: number
  pageSize: PageSize
  annotations: Annotation[]
  active: boolean
  isSelectingArea: boolean
  drag: AreaDrag | null
  onSelectAnnotation: (annotationId: string) => void
  onTextSelection: (selection: PdfTextSelection) => void
  setDraft: Dispatch<SetStateAction<AnnotationDraft | null>>
  dispatch: Dispatch<PdfInteractionEvent>
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textLayerRef = useRef<HTMLDivElement>(null)
  const [nearViewport, setNearViewport] = useState(active)
  const queryClient = useQueryClient()
  const areaPreview = drag && rectFromPoints(drag.start, drag.end)
  const [failedScale, setFailedScale] = useState<number | null>(null)
  const [openPreview, setPreview] = useState<{
    annotation: Annotation
    anchor: HTMLElement
    scale: number
  } | null>(null)
  const preview = openPreview?.scale === scale ? openPreview : null
  const removeAnnotation = useMutation({
    mutationFn: (annotation: Annotation) => api.deleteAnnotation(annotation),
    onSuccess: async (annotation) => {
      setPreview((current) =>
        current?.annotation.annotation_id === annotation.annotation_id ? null : current,
      )
      await queryClient.invalidateQueries({
        queryKey: queryKeys.annotations.forDocument(annotation.document_id),
      })
    },
  })
  const width = pageSize.width * scale
  const height = pageSize.height * scale

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const scrollHost = host.closest('.pdf-page-scroll')
    const renderObserver = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setNearViewport(true)
      },
      { root: scrollHost, rootMargin: '100% 0px' },
    )
    const releaseObserver = new IntersectionObserver(
      ([entry]) => {
        if (entry && !entry.isIntersecting && scrollHost?.clientHeight) setNearViewport(false)
      },
      { root: scrollHost, rootMargin: '300% 0px' },
    )
    renderObserver.observe(host)
    releaseObserver.observe(host)
    return () => {
      renderObserver.disconnect()
      releaseObserver.disconnect()
    }
  }, [])

  useEffect(() => {
    if (!nearViewport || !canvasRef.current || !textLayerRef.current) return
    let activeRender = true
    let page: PDFPageProxy | null = null
    let textLayer: TextLayer | null = null
    let renderTask: ReturnType<PDFPageProxy['render']> | null = null
    const draw = async () => {
      const loadedPage = await pdf.getPage(pageNumber)
      if (!activeRender) return
      page = loadedPage
      const textContent = await loadedPage.getTextContent()
      const canvas = canvasRef.current
      const textHost = textLayerRef.current
      if (!activeRender || !canvas || !textHost) return
      const viewport = loadedPage.getViewport({ scale })
      const outputScale = window.devicePixelRatio || 1
      canvas.width = Math.floor(viewport.width * outputScale)
      canvas.height = Math.floor(viewport.height * outputScale)
      canvas.style.width = `${viewport.width}px`
      canvas.style.height = `${viewport.height}px`
      textHost.replaceChildren()
      textLayer = new TextLayer({ textContentSource: textContent, container: textHost, viewport })
      renderTask = loadedPage.render({
        canvas,
        viewport,
        transform: outputScale === 1 ? undefined : [outputScale, 0, 0, outputScale, 0, 0],
      })
      await Promise.all([renderTask.promise, textLayer.render()])
      if (activeRender) setFailedScale(null)
    }
    draw().catch(() => {
      if (activeRender) setFailedScale(scale)
    })
    return () => {
      activeRender = false
      renderTask?.cancel()
      textLayer?.cancel()
      page?.cleanup()
    }
  }, [nearViewport, pageNumber, pdf, scale])

  const selectText = () => {
    if (isSelectingArea) return
    const host = hostRef.current
    const selection = window.getSelection()
    if (!host || !selection || selection.isCollapsed || !selection.toString().trim()) return
    const range = selection.getRangeAt(0)
    if (!host.contains(range.commonAncestorContainer)) return
    const hostBounds = host.getBoundingClientRect()
    const geometry = Array.from(range.getClientRects())
      .filter((rect) => rect.width > 0 && rect.height > 0)
      .map((rect) => normalizePdfRect(rect, hostBounds))
    if (geometry.length === 0) return
    const bounds = range.getBoundingClientRect()
    onTextSelection({
      pageNumber,
      selectedText: selection.toString().trim(),
      geometry,
      readerTop: hostRef.current?.closest('.pdf-page-scroll')?.getBoundingClientRect().top ?? 0,
      anchor: {
        left: bounds.left,
        right: bounds.right,
        top: bounds.top,
        bottom: bounds.bottom,
        width: bounds.width,
      },
    })
  }
  const beginArea = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!isSelectingArea || drag || !hostRef.current) return
    event.currentTarget.setPointerCapture(event.pointerId)
    window.getSelection()?.removeAllRanges()
    dispatch({
      type: 'areaStarted',
      pageNumber,
      pointerId: event.pointerId,
      point: pointInHost(event, hostRef.current),
    })
  }
  const updateArea = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag || !hostRef.current) return
    dispatch({
      type: 'areaMoved',
      pointerId: event.pointerId,
      point: pointInHost(event, hostRef.current),
    })
  }
  const finishAreaSelection = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag || drag.pointerId !== event.pointerId) return
    if (areaPreview && areaPreview.width > 0.005 && areaPreview.height > 0.005) {
      setDraft({ annotationType: 'area_highlight', selectedText: null, geometry: [areaPreview] })
    }
    window.getSelection()?.removeAllRanges()
    dispatch({ type: 'areaFinished', pointerId: event.pointerId })
  }

  return (
    <article
      id={`pdf-page-${documentId}-${pageNumber}`}
      className={`pdf-page ${isSelectingArea ? 'is-selecting-area' : ''}`}
      data-pdf-page={pageNumber}
      ref={hostRef}
      style={{ width, height }}
      aria-label={`PDF page ${pageNumber}`}
      onMouseUp={selectText}
      onPointerDown={beginArea}
      onPointerMove={updateArea}
      onPointerUp={finishAreaSelection}
      onPointerCancel={(event) => dispatch({ type: 'areaCancelled', pointerId: event.pointerId })}
    >
      {nearViewport && <canvas ref={canvasRef} />}
      {nearViewport && <div className="textLayer" ref={textLayerRef} />}
      <div className="pdf-annotation-layer">
        {annotations.flatMap((annotation) =>
          annotation.geometry.map((rect, index) => (
            <button
              className={`pdf-annotation-mark ${annotation.annotation_type}`}
              key={`${annotation.annotation_id}:${index}`}
              aria-label={`Open ${annotationTypeLabel(annotation.annotation_type)} annotation`}
              // SAFETY: CSS custom variable in inline style object
              style={
                {
                  left: `${rect.x * 100}%`,
                  top: `${rect.y * 100}%`,
                  width: `${rect.width * 100}%`,
                  height: `${rect.height * 100}%`,
                  '--annotation-color': annotation.color,
                } as CSSProperties
              }
              onMouseEnter={(event) => setPreview({ annotation, anchor: event.currentTarget, scale })}
              onFocus={(event) => setPreview({ annotation, anchor: event.currentTarget, scale })}
              onClick={() => onSelectAnnotation(annotation.annotation_id)}
            >
              {annotation.annotation_type === 'area_highlight' && index === 0 && (
                <span className="pdf-area-highlight-chip" aria-hidden="true">
                  <MapIcon size="var(--icon-detail)" />
                </span>
              )}
            </button>
          )),
        )}
        {areaPreview && (
          <i
            className="pdf-area-preview"
            style={{
              left: `${areaPreview.x * 100}%`,
              top: `${areaPreview.y * 100}%`,
              width: `${areaPreview.width * 100}%`,
              height: `${areaPreview.height * 100}%`,
            }}
          />
        )}
      </div>
      <div className="pdf-annotation-gutter" aria-label={`Page ${pageNumber} annotation pins`}>
        {annotations
          .filter((annotation) => annotation.geometry.length === 0)
          .map((annotation) => (
            <button
              type="button"
              key={annotation.annotation_id}
              data-annotation-id={annotation.annotation_id}
              aria-label={`Open ${annotationTypeLabel(annotation.annotation_type)} annotation`}
              // SAFETY: CSS custom variable in inline style object
              style={{ '--annotation-color': annotation.color } as CSSProperties}
              onMouseEnter={(event) => setPreview({ annotation, anchor: event.currentTarget, scale })}
              onFocus={(event) => setPreview({ annotation, anchor: event.currentTarget, scale })}
              onClick={() => onSelectAnnotation(annotation.annotation_id)}
            >
              <AnnotationPinIcon annotation={annotation} />
            </button>
          ))}
      </div>
      {nearViewport && failedScale === scale && (
        <StateMessage compact kind="error" title={`Page ${pageNumber} could not be drawn`} />
      )}
      <span className="pdf-page-label">{pageNumber}</span>
      {preview && (
        <PdfAnnotationPreview
          annotation={preview.annotation}
          anchor={preview.anchor}
          deleting={removeAnnotation.isPending}
          onEdit={() => {
            onSelectAnnotation(preview.annotation.annotation_id)
            setPreview(null)
          }}
          onDelete={() => removeAnnotation.mutate(preview.annotation)}
          onDismiss={() => setPreview(null)}
        />
      )}
    </article>
  )
})

function AnnotationPinIcon({ annotation }: { annotation: Annotation }) {
  if (annotation.annotation_type === 'bookmark') return <Bookmark size="var(--icon-inline)" />
  if (annotation.annotation_type === 'citation_marker') return <Quote size="var(--icon-inline)" />
  if (annotation.annotation_type === 'comment') return <MessageSquare size="var(--icon-inline)" />
  return <StickyNote size="var(--icon-inline)" />
}

function pageElement(documentId: string, pageNumber: number) {
  return window.document.getElementById(`pdf-page-${documentId}-${pageNumber}`)
}

function pointInHost(event: ReactPointerEvent<HTMLElement>, host: HTMLElement): PdfPoint {
  const bounds = host.getBoundingClientRect()
  return {
    x: Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)),
    y: Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height)),
  }
}
