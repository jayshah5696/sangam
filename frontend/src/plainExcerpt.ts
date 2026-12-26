/** Drop pipe tables from an excerpt whose lines were joined with spaces, including one cut off at the end. */
function withoutTables(text: string): string {
  const rule = /\|(?:\s*:?-{3,}:?\s*\|)+/.exec(text)
  const header = rule && /\|(?:[^|]+\|)+\s*$/.exec(text.slice(0, rule.index))
  if (!rule || !header) return text.replace(/\|(?:\s[^|]+\s\|){2,}[^|]*$/, '')
  const columns = header[0].split('|').length - 2
  const rows = new RegExp(`^(?:[\\s:|-]*$|(?:\\s*\\|(?:[^|]*\\|){${columns}})*(?:\\s*\\|.*$)?)`, 's')
  const rest = text.slice(rule.index + rule[0].length).replace(rows, '')
  return withoutTables(`${text.slice(0, header.index)}${rest.trimStart()}`)
}

/** Turn a one-line Markdown excerpt into readable text for compact list rows. */
export function plainExcerpt(markdown: string) {
  return withoutTables(markdown)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|`)(.+?)\1/g, '$2')
    .replace(/(^|\s)([*_])(\S(?:.*?\S)?)\2(?=\W|$)/g, '$1$3')
    .replace(/^[-*+>]\s+/, '')
    .replace(/([.,:;!?])\s[-*+>]\s+/g, '$1 ')
    .replace(/\s[-*+>]\s+/g, ', ')
    .replace(/\*\*|`/g, '')
    .trim()
}
