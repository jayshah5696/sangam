import DOMPurify from 'dompurify'
import MarkdownIt from 'markdown-it'
import { useEffect, useMemo, useRef } from 'react'
import { internalDocumentHref } from '../internalLinks'
import { isWorkspaceAssetReference } from '../assetReferences'

const markdown = new MarkdownIt({
  html: false,
  linkify: true,
  typographer: true,
})

markdown.core.ruler.after('inline', 'task_list', (state) => {
  state.tokens.forEach((token, index) => {
    const item = state.tokens[index - 2]
    const text = token.children?.[0]
    const marker = /^\[([ xX])\]\s+/.exec(token.content)
    if (token.type !== 'inline' || item?.type !== 'list_item_open' || !marker || text?.type !== 'text') return
    const done = marker[1] !== ' '
    const checkbox = new state.Token('html_inline', '', 0)
    checkbox.content = `<input type="checkbox" disabled${done ? ' checked' : ''} aria-label="${done ? 'Done' : 'Not done'}">`
    text.content = text.content.slice(marker[0].length)
    token.children?.unshift(checkbox)
    item.attrJoin('class', 'task-list-item')
  })
})

const defaultLinkOpen = markdown.renderer.rules.link_open
markdown.renderer.rules.link_open = (tokens, index, options, environment, self) => {
  const token = tokens[index]!
  const href = String(token.attrGet('href') ?? '')
  const internal = internalDocumentHref(href)
  if (internal) {
    token.attrSet('href', internal)
    token.attrSet('data-sangam-document', 'true')
  } else if (/^https?:\/\//i.test(href)) {
    token.attrSet('target', '_blank')
    token.attrSet('rel', 'noopener noreferrer')
  }
  return defaultLinkOpen
    ? defaultLinkOpen(tokens, index, options, environment, self)
    : self.renderToken(tokens, index, options)
}

const defaultHeadingOpen =
  markdown.renderer.rules.heading_open ??
  ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options))

markdown.renderer.rules.heading_open = (tokens, index, options, environment, self) => {
  const token = tokens[index]!
  if (token.map) {
    token.attrSet('data-line', String(token.map[0] + 1))
  }
  return defaultHeadingOpen(tokens, index, options, environment, self)
}

for (const rule of ['paragraph_open', 'list_item_open', 'blockquote_open'] as const) {
  const fallback =
    markdown.renderer.rules[rule] ??
    ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options))
  markdown.renderer.rules[rule] = (tokens, index, options, environment, self) => {
    const token = tokens[index]!
    if (token.map && !token.hidden) token.attrSet('data-line', String(token.map[0] + 1))
    return fallback(tokens, index, options, environment, self)
  }
}

const defaultValidateLink = markdown.validateLink.bind(markdown)
markdown.validateLink = (url) => internalDocumentHref(url) !== null || defaultValidateLink(url)

type MarkdownPreviewProps = {
  content: string
  resolveAsset?: (reference: string) => Promise<string>
  readable?: boolean
}

export function MarkdownPreview({ content, resolveAsset, readable = false }: MarkdownPreviewProps) {
  const previewRef = useRef<HTMLDivElement>(null)
  const safeHtml = useMemo(
    () =>
      DOMPurify.sanitize(markdown.render(content), {
        USE_PROFILES: { html: true },
        ADD_ATTR: ['target', 'data-line'],
      }),
    [content],
  )
  const markup = useMemo(() => ({ __html: safeHtml }), [safeHtml])

  useEffect(() => {
    const host = previewRef.current
    if (!host || !resolveAsset) return
    let cancelled = false
    const objectUrls: string[] = []
    const images = Array.from(host.querySelectorAll<HTMLImageElement>('img[src]'))
    void Promise.all(
      images.map(async (element) => {
        const reference = element.getAttribute('src') ?? ''
        if (!isWorkspaceAssetReference(reference)) return
        const objectUrl = await resolveAsset(reference)
        objectUrls.push(objectUrl)
        if (!cancelled) element.src = objectUrl
      }),
    ).catch(() => undefined)
    return () => {
      cancelled = true
      objectUrls.forEach(URL.revokeObjectURL)
    }
  }, [resolveAsset, safeHtml])

  useEffect(() => {
    const host = previewRef.current
    if (!host) return
    const diagrams = Array.from(host.querySelectorAll('code.language-mermaid'))
    if (diagrams.length === 0) return
    let cancelled = false
    void import('mermaid').then(async ({ default: mermaid }) => {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: 'neutral',
        deterministicIds: true,
        deterministicIDSeed: 'sangam-preview',
      })
      for (const [index, code] of diagrams.entries()) {
        if (cancelled) return
        const pre = code.parentElement
        if (!pre) continue
        try {
          const result = await mermaid.render(`sangam-mermaid-${index}`, code.textContent ?? '')
          const container = document.createElement('figure')
          container.className = 'mermaid-diagram'
          container.innerHTML = DOMPurify.sanitize(result.svg, {
            USE_PROFILES: { svg: true, svgFilters: true },
          })
          pre.replaceWith(container)
        } catch {
          pre.classList.add('mermaid-error')
          pre.setAttribute('aria-label', 'Mermaid diagram could not be rendered')
        }
      }
    })
    return () => {
      cancelled = true
    }
  }, [safeHtml])

  return (
    <article
      className={`markdown-preview${readable ? ' markdown-preview--readable' : ''}`}
      ref={previewRef}
      dangerouslySetInnerHTML={markup}
    />
  )
}
