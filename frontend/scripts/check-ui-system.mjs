import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { checkCssViolations, checkInlineEscapeViolations } from '../tools/ui-system-rules.ts'

const stylesDirectory = new URL('../src/styles/', import.meta.url)
const sourceDirectory = new URL('../src/', import.meta.url)
const cssRatchetUrl = new URL('./css-comment-ratchet.json', import.meta.url)
const files = (await readdir(stylesDirectory)).filter((file) => file.endsWith('.css'))
const violations = []
const definedVariables = new Set()

const cssRatchet = JSON.parse(await readFile(cssRatchetUrl, 'utf8')).files ?? {}
const seenCssKeys = new Set()

function checkCssComments(relativePath, source) {
  seenCssKeys.add(relativePath)
  const budget = cssRatchet[relativePath] ?? 0
  const matches = [...source.matchAll(/\/\*[\s\S]*?\*\//g)]
  if (matches.length > budget) {
    for (const match of matches.slice(budget)) {
      const lineNumber = source.slice(0, match.index).split('\n').length
      violations.push(
        `${relativePath}:${lineNumber}: delete CSS comments; move non-obvious UI invariants to docs/adr/`,
      )
    }
  } else if (budget > 0 && matches.length < budget) {
    violations.push(
      `${relativePath}:1: file has ${matches.length} CSS comments, below ratchet budget ${budget}; lower or remove its entry in frontend/scripts/css-comment-ratchet.json`,
    )
  }
}

const sources = new Map()
for (const file of files) {
  const source = await readFile(new URL(file, stylesDirectory), 'utf8')
  sources.set(file, source)
  checkCssComments(join('src/styles', file), source)
  for (const match of source.matchAll(/--[a-zA-Z0-9_-]+\s*:/g)) {
    definedVariables.add(match[0].slice(0, -1).trim())
  }
}

const rootStylesSource = await readFile(new URL('styles.css', sourceDirectory), 'utf8')
checkCssComments('src/styles.css', rootStylesSource)
for (const staleKey of Object.keys(cssRatchet)) {
  if (!seenCssKeys.has(staleKey)) {
    violations.push(`scripts/css-comment-ratchet.json:1: stale CSS ratchet entry "${staleKey}"`)
  }
}

for (const [file, source] of sources) {
  violations.push(
    ...checkCssViolations(join('src/styles', file), source, definedVariables, file === 'tokens.css'),
  )
}

const sourceFiles = (await readdir(sourceDirectory, { recursive: true })).filter((file) =>
  file.endsWith('.tsx'),
)
const definedClasses = new Set()
for (const source of sources.values()) {
  for (const match of source.matchAll(/\.([A-Za-z_][\w-]*)/g)) definedClasses.add(match[1])
}
const knownHooks = new Set(
  (await readFile(new URL('./ui-system-unstyled-classes.txt', import.meta.url), 'utf8'))
    .split('\n')
    .filter((line) => line && !line.startsWith('#')),
)

for (const file of sourceFiles) {
  if (/\.(?:test|spec)\./.test(file)) continue
  const source = await readFile(new URL(file, sourceDirectory), 'utf8')
  violations.push(...checkInlineEscapeViolations(join('src', file), source))
  for (const match of source.matchAll(/<([a-zA-Z0-9]+)\s+([^>]*\berror-text\b[^>]*)>/g)) {
    if (!/\brole=/.test(match[2])) {
      const lineNumber = source.slice(0, match.index).split('\n').length
      violations.push(
        `${join('src', file)}:${lineNumber}: element with "error-text" must specify an accessible role (e.g. role="alert")`,
      )
    }
  }
  for (const [index, line] of source.split('\n').entries()) {
    if (/\bsize=\{[^}\n]*\b\d+(?:\.\d+)?\b[^}\n]*\}/.test(line)) {
      violations.push(
        `${join('src', file)}:${index + 1}: use a semantic icon size token instead of a raw number`,
      )
    }
    for (const match of line.matchAll(/className="([^"{}$]*)"/g)) {
      for (const name of match[1].split(/\s+/).filter(Boolean)) {
        if (!definedClasses.has(name) && !knownHooks.has(name)) {
          violations.push(`${join('src', file)}:${index + 1}: class "${name}" has no stylesheet rule`)
        }
      }
    }
  }
}

if (violations.length) {
  console.error(`UI system violations:\n${violations.join('\n')}`)
  process.exitCode = 1
} else {
  console.log('UI system token check passed.')
}
