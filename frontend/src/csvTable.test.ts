import { describe, expect, it } from 'vitest'
import { numericColumns, parseCsv } from './csvTable'

describe('parseCsv', () => {
  it('keeps commas, quotes, and line breaks inside quoted cells', () => {
    expect(parseCsv('a,b\n"x, y","say ""hi""\nagain"\n')).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"\nagain'],
    ])
  })

  it('reads Windows line endings, a missing last newline, and empty cells', () => {
    expect(parseCsv('a,b\r\n1,\r\n,2')).toEqual([
      ['a', 'b'],
      ['1', ''],
      ['', '2'],
    ])
  })

  it('skips blank lines and returns nothing for empty text', () => {
    expect(parseCsv('a\n\n1\n')).toEqual([['a'], ['1']])
    expect(parseCsv('')).toEqual([])
  })
})

describe('numericColumns', () => {
  it('ignores empty cells but not text', () => {
    const rows = [
      ['item', 'price', 'code'],
      ['Desk', '1,200.50', '12'],
      ['Chair', '', '12b'],
    ]
    expect([...numericColumns(rows)]).toEqual([1])
  })
})
