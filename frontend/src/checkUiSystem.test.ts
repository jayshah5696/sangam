import { describe, expect, it } from 'vitest'
import { checkCssViolations, checkInlineEscapeViolations } from '../tools/ui-system-rules'

const DEFINED = new Set([
  '--font-ui',
  '--font-display',
  '--font-mono',
  '--text-control',
  '--accent',
  '--surface',
  '--motion-fast',
  '--ease-ui-out',
])

describe('UI system CSS rules', () => {
  it('rejects raw font families, transition: all, uppercase chrome, and unguarded hover rules', () => {
    const css = [
      '.chip { font-family: Arial, sans-serif; }',
      '.card { transition: all var(--motion-fast) var(--ease-ui-out); }',
      '.eyebrow { text-transform: uppercase; }',
      '.label { text-transform: capitalize; }',
      '.row:hover { background: var(--surface); }',
    ].join('\n')

    const violations = checkCssViolations('src/styles/test.css', css, DEFINED, false)
    expect(violations).toHaveLength(5)
    expect(violations[0]).toContain('semantic font token')
    expect(violations[1]).toContain('transition: all')
    expect(violations[2]).toContain('text-transform')
    expect(violations[3]).toContain('text-transform')
    expect(violations[4]).toContain('@media (hover: hover)')
  })

  it('accepts semantic font tokens, explicit transitions, and media-guarded hover rules', () => {
    const css = [
      '.chip { font-family: var(--font-ui); font-size: var(--text-control); }',
      '.btn { font-family: inherit; transition: opacity var(--motion-fast) var(--ease-ui-out); }',
      '@media (hover: hover) and (pointer: fine) {',
      '  .row:hover { background: var(--surface); }',
      '}',
    ].join('\n')

    expect(checkCssViolations('src/styles/test.css', css, DEFINED, false)).toEqual([])
  })

  it('flags hover rules that appear after a closed hover media query', () => {
    const css = [
      '@media (hover: hover) and (pointer: fine) {',
      '  .ok:hover { color: var(--accent); }',
      '}',
      '.leaked:hover { color: var(--accent); }',
    ].join('\n')

    const violations = checkCssViolations('src/styles/test.css', css, DEFINED, false)
    expect(violations).toHaveLength(1)
    expect(violations[0]).toContain('src/styles/test.css:4:')
  })

  it('requires stopPropagation in inline JSX Escape handlers', () => {
    const bad = `<input onKeyDown={(event) => { if (event.key === 'Escape') close() }} />`
    const good = `<input onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); close() } }} />`
    expect(checkInlineEscapeViolations('src/Form.tsx', bad)).toHaveLength(1)
    expect(checkInlineEscapeViolations('src/Form.tsx', good)).toEqual([])
  })
})
