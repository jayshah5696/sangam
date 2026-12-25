// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MarkdownPreview } from './MarkdownPreview'

afterEach(cleanup)

describe('MarkdownPreview', () => {
  it('renders tables and stable document links while keeping raw scripts inert', () => {
    const { container } = render(
      <MarkdownPreview
        content={`# Safe preview

| Feature | State |
| --- | --- |
| Sanitizing | Ready |

[Linked note](sangam://document/123e4567-e89b-12d3-a456-426614174000)

<script>window.__unsafe = true</script>`}
      />,
    )

    expect(screen.getByRole('heading', { name: 'Safe preview' })).toBeTruthy()
    expect(container.querySelector('table')).toBeTruthy()
    expect(container.querySelector('script')).toBeNull()
    expect('__unsafe' in window).toBe(false)
    expect(screen.getByRole('link', { name: 'Linked note' }).getAttribute('href')).toBe(
      '/documents/123e4567-e89b-12d3-a456-426614174000',
    )
  })

  it('hardens external links', () => {
    render(<MarkdownPreview content="[Reference](https://example.com)" />)
    const link = screen.getByRole('link', { name: 'Reference' })
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('renders task list markers as read-only checkboxes and leaves other brackets alone', () => {
    const { container } = render(
      <MarkdownPreview content={'- [x] Freeze the **gold** set\n- [ ] Re-run\n- [y] Not a task'} />,
    )
    const [done, open] = screen.getAllByRole<HTMLInputElement>('checkbox')
    expect(screen.getAllByRole('checkbox')).toHaveLength(2)
    expect([done?.checked, done?.disabled, open?.checked]).toEqual([true, true, false])
    expect(container.querySelector('li')?.textContent).toBe('Freeze the gold set')
    expect(screen.getByText('[y] Not a task')).toBeTruthy()
  })

  it('applies the readable measure only when requested', () => {
    const { container, rerender } = render(<MarkdownPreview content="# Readable" readable />)
    expect(container.querySelector('.markdown-preview--readable')).toBeTruthy()

    rerender(<MarkdownPreview content="# Evidence" />)
    expect(container.querySelector('.markdown-preview--readable')).toBeNull()
  })
})
