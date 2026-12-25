import type { PdfRect } from './api'
import type { PdfTextSelection } from './components/PdfSelectionToolbar'

export type PdfPoint = { x: number; y: number }

/**
 * What the pointer is doing in the PDF reader. Text selection and area selection are one
 * state, so the reader can never offer actions for both.
 */
export type PdfInteraction =
  | { mode: 'idle' }
  | { mode: 'textSelected'; selection: PdfTextSelection; scrollTop: number | null }
  | { mode: 'areaArmed' }
  | { mode: 'areaDragging'; pageNumber: number; pointerId: number; start: PdfPoint; end: PdfPoint }

export type PdfInteractionEvent =
  | { type: 'textSelected'; selection: PdfTextSelection; scrollTop: number | null }
  /** Without a selection, any selection is dismissed. With one, only that selection is. */
  | { type: 'textDismissed'; selection?: PdfTextSelection }
  | { type: 'areaToggled' }
  | { type: 'areaStarted'; pageNumber: number; pointerId: number; point: PdfPoint }
  | { type: 'areaMoved'; pointerId: number; point: PdfPoint }
  | { type: 'areaFinished'; pointerId: number }
  /** The browser took the pointer, for example to scroll. Area selection stays armed for another try. */
  | { type: 'areaCancelled'; pointerId: number }

export const idlePdfInteraction: PdfInteraction = { mode: 'idle' }

export function pdfInteractionReducer(state: PdfInteraction, event: PdfInteractionEvent): PdfInteraction {
  const areaActive = state.mode === 'areaArmed' || state.mode === 'areaDragging'
  switch (event.type) {
    case 'textSelected':
      if (areaActive) return state
      return { mode: 'textSelected', selection: event.selection, scrollTop: event.scrollTop }
    case 'textDismissed':
      if (state.mode !== 'textSelected') return state
      return event.selection && event.selection !== state.selection ? state : idlePdfInteraction
    case 'areaToggled':
      return areaActive ? idlePdfInteraction : { mode: 'areaArmed' }
    case 'areaStarted':
      if (state.mode !== 'areaArmed') return state
      return {
        mode: 'areaDragging',
        pageNumber: event.pageNumber,
        pointerId: event.pointerId,
        start: event.point,
        end: event.point,
      }
    case 'areaMoved':
      if (state.mode !== 'areaDragging' || state.pointerId !== event.pointerId) return state
      return { ...state, end: event.point }
    case 'areaFinished':
      if (state.mode !== 'areaDragging' || state.pointerId !== event.pointerId) return state
      return idlePdfInteraction
    case 'areaCancelled':
      if (state.mode !== 'areaDragging' || state.pointerId !== event.pointerId) return state
      return { mode: 'areaArmed' }
  }
}

export function rectFromPoints(start: PdfPoint, end: PdfPoint): PdfRect {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  }
}
