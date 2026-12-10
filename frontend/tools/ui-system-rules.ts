/**
 * Pure CSS token, typography, motion, and hover-guard rules for Sangam's UI system.
 */

const FORBIDDEN_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/font-size:\s*[\d.]+px\b/g, 'use a semantic text token (raw px font sizes are only allowed in tokens.css)'],
  [/font-size:\s*[\d.]+rem\b/g, 'use a semantic text token (raw rem font sizes are only allowed in tokens.css)'],
  [/font-size:\s*clamp\(/g, 'use a display text token defined in tokens.css'],
  [/font:\s*[^;]*(?:Inter|Georgia|"SFMono-Regular")/g, 'use semantic font tokens in font shorthand'],
  [/border-radius:\s*(?:5|6|7|8|9|10|11|12|99|999)px\b/g, 'use a semantic radius token'],
  [
    /transition(?:-duration|-delay)?:\s*[^;]*\b(?:\d+(?:\.\d+)?m?s|\.\d+s)\b/g,
    'use a semantic motion token (raw transition durations and delays are only allowed in tokens.css)',
  ],
  [/transition:\s*all\b/g, 'do not use transition: all; animate explicit properties'],
  [/cubic-bezier\(/g, 'use a semantic easing token defined in tokens.css'],
  [/#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g, 'use a semantic color token (raw hex colors are only allowed in tokens.css)'],
  [/\brgba?\(/g, 'use a semantic color token (raw rgb/rgba colors are only allowed in tokens.css)'],
  [
    /text-transform:\s*(?:uppercase|capitalize)\b/g,
    'do not use text-transform: uppercase or capitalize in application chrome',
  ],
]

/**
 * Inspect one CSS stylesheet for forbidden literals, undefined custom properties, and unguarded :hover rules.
 */
export function checkCssViolations(
  relativePath: string,
  source: string,
  definedVariables: ReadonlySet<string>,
  isTokensFile: boolean,
): string[] {
  const violations: string[] = []
  const lines = source.split('\n')
  let braceDepth = 0
  let hoverMediaDepth: number | null = null

  for (const [index, line] of lines.entries()) {
    const lineNumber = index + 1
    if (!isTokensFile) {
      for (const [pattern, guidance] of FORBIDDEN_PATTERNS) {
        pattern.lastIndex = 0
        if (pattern.test(line)) {
          violations.push(`${relativePath}:${lineNumber}: ${guidance}`)
        }
      }

      for (const match of line.matchAll(/font-family:\s*([^;{}]+)/g)) {
        const rawValue = match[1]
        if (!rawValue) continue
        const value = rawValue.trim()
        if (!value.startsWith('var(') && value !== 'inherit') {
          violations.push(
            `${relativePath}:${lineNumber}: use a semantic font token (var(--font-*)) or inherit instead of raw font-family`,
          )
        }
      }

      if (/@media\b[^@{]*\(\s*hover:\s*hover\s*\)/.test(line)) {
        hoverMediaDepth = braceDepth
      }
      if (/:hover\b/.test(line) && hoverMediaDepth === null) {
        violations.push(
          `${relativePath}:${lineNumber}: guard :hover rules inside @media (hover: hover) and (pointer: fine)`,
        )
      }
    }

    for (const match of line.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)) {
      const tokenName = match[1]
      if (tokenName && !definedVariables.has(tokenName)) {
        violations.push(`${relativePath}:${lineNumber}: define ${tokenName} before using it`)
      }
    }

    const opens = (line.match(/\{/g) ?? []).length
    const closes = (line.match(/\}/g) ?? []).length
    braceDepth += opens - closes
    if (hoverMediaDepth !== null && braceDepth <= hoverMediaDepth) {
      hoverMediaDepth = null
    }
  }

  return violations
}

/**
 * Ensure inline JSX Escape key handlers call stopPropagation so nested forms do not dismiss parent overlays.
 */
export function checkInlineEscapeViolations(relativePath: string, source: string): string[] {
  const violations: string[] = []
  for (const match of source.matchAll(/onKeyDown=\{[\s\S]{0,400}?key\s*===\s*['"]Escape['"][\s\S]{0,200}?\}/g)) {
    if (!match[0].includes('stopPropagation')) {
      const lineNumber = source.slice(0, match.index ?? 0).split('\n').length
      violations.push(
        `${relativePath}:${lineNumber}: inline onKeyDown Escape handler must call stopPropagation() to avoid dismissing parent overlays`,
      )
    }
  }
  return violations
}
