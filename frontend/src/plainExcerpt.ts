/** Turn a one-line Markdown excerpt into readable text for compact list rows. */
export function plainExcerpt(markdown: string) {
  return markdown
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|`)(.+?)\1/g, '$2')
    .replace(/(^|\s)([*_])(\S(?:.*?\S)?)\2(?=\W|$)/g, '$1$3')
    .replace(/^[-*+>]\s+/, '')
    .replace(/\s[-*+>]\s+/g, ' · ')
    .replace(/\*\*|`/g, '')
    .trim()
}
