import { describe, expect, it } from 'vitest'
import {
  idlePdfInteraction,
  pdfInteractionReducer,
  rectFromPoints,
  type PdfInteractionEvent,
} from './pdfInteraction'

const selection = {
  pageNumber: 1,
  selectedText: 'passage',
  geometry: [],
  readerTop: 0,
  anchor: { left: 0, right: 0, top: 0, bottom: 0, width: 0 },
}
const point = { x: 0.2, y: 0.2 }
const started = { type: 'areaStarted', pageNumber: 2, pointerId: 7, point } as const

const after = (...events: PdfInteractionEvent[]) => events.reduce(pdfInteractionReducer, idlePdfInteraction)

describe('PDF interaction', () => {
  it('replaces a text selection with area selection, and refuses text while an area is armed', () => {
    const armed = after({ type: 'textSelected', selection, scrollTop: 0 }, { type: 'areaToggled' })
    expect(armed).toEqual({ mode: 'areaArmed' })
    expect(pdfInteractionReducer(armed, { type: 'textSelected', selection, scrollTop: 0 })).toBe(armed)
  })

  it('drags with one pointer only', () => {
    const dragging = after({ type: 'areaToggled' }, started)
    expect(pdfInteractionReducer(dragging, { type: 'areaMoved', pointerId: 8, point: { x: 1, y: 1 } })).toBe(
      dragging,
    )
    expect(pdfInteractionReducer(dragging, { type: 'areaFinished', pointerId: 8 })).toBe(dragging)
    expect(after({ type: 'areaToggled' }, started, { type: 'areaFinished', pointerId: 7 })).toEqual({
      mode: 'idle',
    })
  })

  it('drops the drag but stays armed when the browser cancels the pointer', () => {
    expect(after({ type: 'areaToggled' }, started, { type: 'areaCancelled', pointerId: 7 })).toEqual({
      mode: 'areaArmed',
    })
  })

  it('drops the drag when area selection is switched off', () => {
    expect(after({ type: 'areaToggled' }, started, { type: 'areaToggled' })).toEqual({ mode: 'idle' })
  })

  it('does not start a drag that was not armed', () => {
    expect(after(started)).toEqual({ mode: 'idle' })
  })

  it('dismisses a named selection only while it is still the current one', () => {
    const current = after({ type: 'textSelected', selection: { ...selection }, scrollTop: 0 })
    expect(pdfInteractionReducer(current, { type: 'textDismissed', selection })).toBe(current)
    expect(pdfInteractionReducer(current, { type: 'textDismissed' })).toEqual({ mode: 'idle' })
  })

  it('normalizes a rectangle dragged up and to the left', () => {
    expect(rectFromPoints({ x: 0.75, y: 0.5 }, { x: 0.25, y: 0.25 })).toEqual({
      x: 0.25,
      y: 0.25,
      width: 0.5,
      height: 0.25,
    })
  })
})
