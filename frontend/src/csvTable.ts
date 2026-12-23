/** RFC 4180 text as rows of cells. A quoted cell may hold commas, quotes, and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const endRow = () => {
    row.push(cell)
    if (row.length > 1 || row[0] !== '') rows.push(row)
    row = []
    cell = ''
  }
  for (let index = 0; index < text.length; index += 1) {
    const character = text.charAt(index)
    if (quoted) {
      if (character !== '"') cell += character
      else if (text.charAt(index + 1) === '"') {
        cell += '"'
        index += 1
      } else quoted = false
    } else if (character === '"' && cell === '') quoted = true
    else if (character === ',') {
      row.push(cell)
      cell = ''
    } else if (character === '\n') endRow()
    else if (character !== '\r') cell += character
  }
  if (cell !== '' || row.length > 0) endRow()
  return rows
}

const NUMBER = /^-?[$€£]?\d[\d,]*(\.\d+)?%?$/

/** The columns to align right: every filled cell below the header reads as a number. */
export function numericColumns(rows: string[][]): Set<number> {
  const numeric = new Set<number>()
  const [header, ...body] = rows
  header?.forEach((_name, column) => {
    const filled = body.map((row) => row[column] ?? '').filter(Boolean)
    if (filled.length > 0 && filled.every((value) => NUMBER.test(value.trim()))) numeric.add(column)
  })
  return numeric
}
