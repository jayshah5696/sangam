import type { PdfRect } from './api'

type RectBounds = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>

export function normalizePdfRect(rect: RectBounds, host: RectBounds): PdfRect {
  const height = Math.max(1, Math.round(rect.height))
  return {
    x: Math.max(0, (rect.left - host.left) / host.width),
    y: Math.max(0, (rect.top - host.top) / host.height),
    width: Math.min(1, rect.width / host.width),
    height: Math.min(1, height / host.height),
  }
}

/** Find the last page that starts at or above `offset`; pages are laid out top to bottom. */
export function pageAtOffset(pages: ArrayLike<Pick<HTMLElement, 'offsetTop'>>, offset: number): number {
  let low = Math.min(1, pages.length)
  let high = pages.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (pages[middle - 1]!.offsetTop <= offset) low = middle
    else high = middle - 1
  }
  return low
}
