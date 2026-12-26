import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Link } from '@tanstack/react-router'
import { api, type ReconciliationConflict } from '../api'
import { PageHeader } from '../components/ui/PageHeader'
import { StateMessage } from '../components/ui/StateMessage'
import { queryKeys } from '../queryKeys'

export const Route = createFileRoute('/reconciliation')({ component: ReconciliationPage })

function ReconciliationPage() {
  const queryClient = useQueryClient()
  const report = useQuery({ queryKey: queryKeys.reconciliation.root, queryFn: api.reconciliation })
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.reconciliation.root }),
      queryClient.invalidateQueries({ queryKey: queryKeys.documents.root }),
      queryClient.invalidateQueries({ queryKey: queryKeys.folders.root }),
    ])
  }
  const scan = useMutation({ mutationFn: api.scanWorkspace, onSuccess: refresh })
  return (
    <section className="page settings-page">
      <PageHeader
        title="External file changes"
        info="Another app can change, move, or add files in your Sangam folder. You choose what happens to them here."
        action={
          <button className="primary-button" onClick={() => scan.mutate()} disabled={scan.isPending}>
            {scan.isPending ? 'Checking…' : 'Check for changes'}
          </button>
        }
      />
      {scan.isError && (
        <p className="error-text" role="alert">
          The check could not finish. {scan.error.message}
        </p>
      )}
      {report.isLoading && <StateMessage kind="loading" title="Loading file changes" />}
      {report.isError && (
        <StateMessage
          kind="error"
          title="File changes could not be loaded"
          action={<button onClick={() => void report.refetch()}>Retry</button>}
        />
      )}
      {report.data?.conflicts.length === 0 && <StateMessage kind="empty" title="No file changes to review" />}
      {report.data && report.data.conflicts.length > 0 && (
        <ul className="page-list">
          {report.data.conflicts.map((conflict) => (
            <FileChange key={conflict.conflict_id} conflict={conflict} onResolved={refresh} />
          ))}
        </ul>
      )}
    </section>
  )
}

function FileChange({
  conflict,
  onResolved,
}: {
  conflict: ReconciliationConflict
  onResolved: () => Promise<void>
}) {
  const resolve = useMutation({
    mutationFn: async (
      choice: 'accept-disk' | 'restore-database' | 'recognize-move' | 'import' | 'ignore',
    ) => {
      if (choice === 'accept-disk') return api.acceptDisk(conflict.conflict_id)
      if (choice === 'restore-database') return api.restoreDatabase(conflict.conflict_id)
      if (choice === 'recognize-move') return api.recognizeMove(conflict.conflict_id)
      if (choice === 'import') return api.importUnknown(conflict.path)
      return api.ignoreUnknown(conflict.conflict_id)
    },
    onSuccess: onResolved,
  })
  const name = <code>{conflict.path}</code>
  return (
    <li className="page-row file-change">
      <div>
        <h2>
          {conflict.document_id ? (
            <Link to="/documents/$documentId" params={{ documentId: conflict.document_id }}>
              {name}
            </Link>
          ) : (
            name
          )}
        </h2>
        <p>
          {conflict.conflict_type === 'unexpected_hash' &&
            'Another app changed this file. Keeping the Sangam version overwrites those changes.'}
          {conflict.conflict_type === 'unknown_file' && 'This file is not in Sangam.'}
          {conflict.conflict_type === 'possible_move' && (
            <>
              This file is missing.{' '}
              {conflict.candidate_path && (
                <>
                  The same content is now in <code>{conflict.candidate_path}</code>.
                </>
              )}
            </>
          )}
        </p>
        {resolve.isError && (
          <span className="error-text" role="alert">
            Nothing was changed. {resolve.error.message}
          </span>
        )}
      </div>
      <div className="settings-actions">
        {conflict.conflict_type === 'unexpected_hash' && (
          <>
            <button disabled={resolve.isPending} onClick={() => resolve.mutate('accept-disk')}>
              Keep file version
            </button>
            <button disabled={resolve.isPending} onClick={() => resolve.mutate('restore-database')}>
              Keep Sangam version
            </button>
          </>
        )}
        {conflict.conflict_type === 'possible_move' && conflict.candidate_path && (
          <button disabled={resolve.isPending} onClick={() => resolve.mutate('recognize-move')}>
            Use new location
          </button>
        )}
        {conflict.conflict_type === 'unknown_file' && (
          <>
            <button disabled={resolve.isPending} onClick={() => resolve.mutate('import')}>
              Import document
            </button>
            <button disabled={resolve.isPending} onClick={() => resolve.mutate('ignore')}>
              Ignore file
            </button>
          </>
        )}
      </div>
    </li>
  )
}
