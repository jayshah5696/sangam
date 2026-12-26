import { describe, expect, it } from 'vitest'
import { floatingPosition, markdownSelectionCitation } from './pdfAnnotationUi'
import { pageAtOffset } from './pdfGeometry'

describe('floatingPosition', () => {
  it('goes below the selection when above would cover the reader toolbar', () => {
    const anchor = { left: 100, right: 200, top: 120, bottom: 140, width: 100 }
    const size = { width: 80, height: 40 }
    expect(floatingPosition(anchor, size, { width: 400, height: 800 }).top).toBe(72)
    expect(floatingPosition(anchor, size, { width: 400, height: 800, top: 100 }).top).toBe(148)
  })

  it('centers above the selection and clamps to the viewport', () => {
    expect(
      floatingPosition(
        { left: 2, right: 42, top: 80, bottom: 100, width: 40 },
        { width: 120, height: 40 },
        { width: 300, height: 200 },
      ),
    ).toEqual({ left: 8, top: 32 })
  })

  it('moves below a selection near the viewport top', () => {
    expect(
      floatingPosition(
        { left: 100, right: 140, top: 6, bottom: 24, width: 40 },
        { width: 100, height: 40 },
        { width: 300, height: 200 },
      ),
    ).toEqual({ left: 70, top: 32 })
  })

  it('keeps a toolbar for a below-viewport selection inside the viewport', () => {
    expect(
      floatingPosition(
        { left: 100, right: 140, top: 220, bottom: 240, width: 40 },
        { width: 100, height: 40 },
        { width: 300, height: 200 },
      ),
    ).toEqual({ left: 70, top: 152 })
  })
})

describe('markdownSelectionCitation', () => {
  it('quotes each selected line and links to the PDF page', () => {
    expect(markdownSelectionCitation('Paper', 'doc-1', 3, 'first\nsecond')).toBe(
      '> first\n> second\n\n[Paper, p. 3](sangam://document/doc-1?page=3)',
    )
  })
})

describe('pageAtOffset', () => {
  it('finds the last page that starts at or above the offset', () => {
    const pages = [10, 110, 210, 310].map((offsetTop) => ({ offsetTop }))
    expect([0, 10, 109, 110, 250, 9_000].map((offset) => pageAtOffset(pages, offset))).toEqual([
      1, 1, 1, 2, 3, 4,
    ])
    expect(pageAtOffset([], 50)).toBe(0)
  })
})
