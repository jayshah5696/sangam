import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Upload } from 'lucide-react'
import { api, type Document } from '../../api'
import { useWorkbench } from '../../workbench'
import { queryKeys } from '../../queryKeys'

export function PdfReplacementControl({ document }: { document: Document }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const workbench = useWorkbench()
  const replacement = useMutation({
    mutationFn: (file: File) => {
      const parent = document.path?.includes('/')
        ? document.path.slice(0, document.path.lastIndexOf('/') + 1)
        : ''
      const filename = file.name.toLowerCase().endsWith('.pdf') ? file.name : `${file.name}.pdf`
      return api.importPdf(
        file,
        file.name.replace(/\.pdf$/i, '') || `${document.title} replacement`,
        `${parent}${filename}`,
        document.document_id,
      )
    },
    onSuccess: async (replacementDocument) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.documents.root })
      workbench.ensureDocumentOpen(replacementDocument.document_id, replacementDocument.title)
      await navigate({
        to: '/documents/$documentId',
        params: { documentId: replacementDocument.document_id },
      })
    },
  })
  return (
    <section className="metadata-editor pdf-replacement-properties">
      <div>
        <strong>Replacement PDF</strong>
        <p className="small-muted">Import a new immutable document linked to this source.</p>
      </div>
      <label className="pdf-replacement-button" aria-disabled={replacement.isPending || undefined}>
        <Upload size="var(--icon-inline)" />
        <span>{replacement.isPending ? 'Importing…' : 'Choose PDF'}</span>
        <input
          type="file"
          accept="application/pdf,.pdf"
          disabled={replacement.isPending}
          onChange={(event) => {
            const file = event.target.files?.[0]
            if (file) replacement.mutate(file)
          }}
        />
      </label>
      {replacement.isSuccess && <p className="operation-result">Replacement imported.</p>}
      {replacement.isError && (
        <p className="error-text" role="alert">
          The replacement could not be imported.
        </p>
      )}
    </section>
  )
}
