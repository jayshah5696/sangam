import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { MoreHorizontal } from 'lucide-react'
import { api, type BackupSet } from '../api'
import { ActionMenu, ActionMenuItem } from '../components/ActionMenu'
import { PageHeader } from '../components/ui/PageHeader'
import { StateMessage } from '../components/ui/StateMessage'
import { queryKeys } from '../queryKeys'
import { formatDateTime } from '../formatDateTime'

export const Route = createFileRoute('/backups')({ component: BackupsPage })

function BackupsPage() {
  const queryClient = useQueryClient()
  const backups = useQuery({ queryKey: queryKeys.backups.root, queryFn: api.listBackups })
  const create = useMutation({
    mutationFn: api.createBackup,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.backups.root }),
  })
  return (
    <section className="page settings-page">
      <PageHeader
        title="Backups"
        info="Sangam also makes a backup every night. It keeps the newest 14 unless the server is set to keep more or fewer."
        action={
          <button className="primary-button" disabled={create.isPending} onClick={() => create.mutate()}>
            {create.isPending ? 'Backing up…' : 'Back up now'}
          </button>
        }
      />
      {create.isError && (
        <p className="error-text" role="alert">
          The backup could not be made. {create.error.message}
        </p>
      )}
      {backups.isLoading && <StateMessage kind="loading" title="Loading backups" />}
      {backups.isError && (
        <StateMessage
          kind="error"
          title="Backups could not be loaded"
          action={<button onClick={() => void backups.refetch()}>Retry</button>}
        />
      )}
      {backups.data?.length === 0 && <StateMessage kind="empty" title="No backups yet" />}
      {backups.data && backups.data.length > 0 && (
        <ul className="page-list">
          {backups.data.map((backup) => (
            <BackupRow key={backup.backup_id} backup={backup} />
          ))}
        </ul>
      )}
    </section>
  )
}

function BackupRow({ backup }: { backup: BackupSet }) {
  const queryClient = useQueryClient()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const verify = useMutation({
    mutationFn: () => api.verifyBackup(backup.backup_id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.backups.root }),
  })
  const remove = useMutation({
    mutationFn: () => api.deleteBackup(backup.backup_id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.backups.root }),
  })
  const created = formatDateTime(backup.created_at)
  return (
    <li className="page-row backup-row">
      <div>
        <h2>{created}</h2>
        {verify.isPending ? (
          <span className="muted" role="status">
            Checking this backup…
          </span>
        ) : verify.isError ? (
          <span className="error-text" role="alert">
            The check failed. Do not rely on this backup.
          </span>
        ) : verify.isSuccess ? (
          <span className="muted" role="status">
            This backup is complete
          </span>
        ) : (
          !backup.verified_at && <span className="muted">Not checked</span>
        )}
        {remove.isError && (
          <span className="error-text" role="alert">
            This backup could not be deleted. Try again.
          </span>
        )}
        <details className="settings-disclosure">
          <summary>Files</summary>
          <ul className="backup-files">
            {backup.artifacts.map((artifact) => (
              <li key={artifact.name}>
                <code>{artifact.name}</code>
                <span>{formatBytes(artifact.size_bytes)}</span>
                <code>SHA-256 {artifact.sha256}</code>
              </li>
            ))}
          </ul>
        </details>
      </div>
      {confirmDelete ? (
        <div className="settings-actions" role="group" aria-label="Confirm backup deletion">
          <button className="danger-action" disabled={remove.isPending} onClick={() => remove.mutate()}>
            Delete backup
          </button>
          <button autoFocus disabled={remove.isPending} onClick={() => setConfirmDelete(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <ActionMenu
          className="icon-button"
          label={`Actions for the backup from ${created}`}
          icon={<MoreHorizontal size="var(--icon-control)" />}
        >
          {(close) => (
            <>
              <ActionMenuItem
                disabled={verify.isPending}
                onSelect={() => {
                  close()
                  verify.mutate()
                }}
              >
                Check backup
              </ActionMenuItem>
              <ActionMenuItem
                className="danger"
                onSelect={() => {
                  close()
                  remove.reset()
                  setConfirmDelete(true)
                }}
              >
                Delete backup
              </ActionMenuItem>
            </>
          )}
        </ActionMenu>
      )}
    </li>
  )
}

function formatBytes(value: number) {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}
