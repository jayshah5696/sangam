import { useMemo, useState } from 'react'
import { numericColumns, parseCsv } from '../csvTable'
import { StateMessage } from './ui/StateMessage'

const PAGE = 500

/** A CSV document as a table that scrolls inside its own box. The first row is the header. */
export function CsvPreview({ content }: { content: string }) {
  const [shown, setShown] = useState(PAGE)
  const rows = useMemo(() => parseCsv(content), [content])
  const numeric = useMemo(() => numericColumns(rows), [rows])
  const [header, ...body] = rows
  if (!header) {
    return (
      <div className="csv-preview">
        <StateMessage
          kind="empty"
          title="This table is empty"
          description="Switch to Edit and type the column names on the first line, separated by commas."
        />
      </div>
    )
  }
  const width = Math.max(...rows.map((row) => row.length))
  const columns = Array.from({ length: width }, (_, column) => column)
  return (
    <div className="csv-preview">
      <section className="csv-scroll" aria-label="Table" tabIndex={0}>
        <table>
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column} scope="col" className={numeric.has(column) ? 'numeric' : undefined}>
                  {header[column]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.slice(0, shown).map((row, index) => (
              <tr key={index}>
                {columns.map((column) => (
                  <td key={column} className={numeric.has(column) ? 'numeric' : undefined}>
                    {row[column]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <p className="csv-summary">
        {body.length} {body.length === 1 ? 'row' : 'rows'}
        {body.length > shown && (
          <button type="button" className="secondary-action" onClick={() => setShown(shown + PAGE)}>
            Show more
          </button>
        )}
      </p>
    </div>
  )
}
