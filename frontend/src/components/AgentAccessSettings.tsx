import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { ChevronRight, MoreHorizontal, X } from 'lucide-react'
import { api, type AgentToken, type IssuedAgentToken, type TokenScope } from '../api'
import { ActionMenu, ActionMenuItem } from './ActionMenu'
import { InfoTip } from './ui/InfoTip'
import { ModalDialog } from './ui/ModalDialog'
import { SettingsSection } from './ui/SettingsSection'
import { OneTimeSecret } from './OneTimeSecret'
import { mcpSettingsQuery, mcpSetup } from './McpAccessSettings'
import { StateMessage } from './ui/StateMessage'
import { queryKeys } from '../queryKeys'
import { formatDateTime } from '../formatDateTime'

type Capability = TokenScope['capability']

export type ScopePrefixes = {
  read: string
  search: string
  write: string
}

export type TokenPresetId = 'read-only' | 'assistant' | 'scoped-writer'

const capabilities: Capability[] = [
  'read',
  'search',
  'create',
  'update',
  'move',
  'tag',
  'restore',
  'delete',
  'publish',
  'inference',
]

const mutationCapabilities = new Set<Capability>([
  'create',
  'update',
  'move',
  'tag',
  'restore',
  'delete',
  'publish',
])

export type TokenPreset = {
  label: string
  capabilities: Capability[]
  prefixes: ScopePrefixes
}

const capabilityNames = {
  read: 'Read',
  search: 'Search',
  create: 'Create',
  update: 'Edit',
  move: 'Move',
  tag: 'Tag',
  restore: 'Restore',
  delete: 'Delete',
  publish: 'Publish',
  inference: 'Use AI',
} satisfies Record<Capability, string>

const sensitiveCapabilityDescriptions = new Map<Capability, string>([
  ['restore', 'Restore can replace a document with an older version.'],
  ['delete', 'Delete can move documents to trash.'],
  ['publish', 'Publish can make documents public.'],
  ['inference', 'Use AI spends your AI model budget.'],
])

export const tokenPresets = {
  'read-only': {
    label: 'Read only',
    capabilities: ['read', 'search'],
    prefixes: { read: 'agents', search: 'agents', write: 'agents' },
  },
  'scoped-writer': {
    label: 'Read and edit',
    capabilities: ['read', 'search', 'create', 'update', 'move', 'tag'],
    prefixes: { read: 'agents', search: 'agents', write: 'agents' },
  },
  assistant: {
    label: 'Read and use AI',
    capabilities: ['read', 'search', 'inference'],
    prefixes: { read: 'agents', search: 'agents', write: 'agents' },
  },
} satisfies Record<TokenPresetId, TokenPreset>

export const defaultTokenLifetimeHours = 24
export const expiryWarningDays = 7

export function agentSetupInstructions(origin = window.location.origin): string {
  return [
    '# Store the one-time token in your agent secret manager as SANGAM_TOKEN.',
    `export SANGAM_API_URL='${origin}'`,
    `curl --fail "$SANGAM_API_URL/skills/sangam/SKILL.md"`,
    `curl --fail "$SANGAM_API_URL/api/v1/openapi.json"`,
    '',
    'Follow the Sangam skill. Send SANGAM_TOKEN only as an Authorization: Bearer header.',
  ].join('\n')
}

function normalizePrefixInput(value: string): string | null {
  const normalized = value
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/\*\*$/, '')
  return normalized || null
}

export function defaultExpirationValue(now = new Date()): string {
  const expiresAt = new Date(now.getTime() + defaultTokenLifetimeHours * 60 * 60 * 1000)
  const localTime = new Date(expiresAt.getTime() - expiresAt.getTimezoneOffset() * 60 * 1000)
  return localTime.toISOString().slice(0, 16)
}

function tokenExpiry(token: AgentToken, now = new Date()): 'valid' | 'soon' | 'expired' {
  if (!token.expires_at) return 'valid'
  const remaining = new Date(token.expires_at).getTime() - now.getTime()
  if (remaining <= 0) return 'expired'
  return remaining <= expiryWarningDays * 24 * 60 * 60 * 1000 ? 'soon' : 'valid'
}

export function buildTokenScopes(selected: Set<Capability>, prefixes: ScopePrefixes): TokenScope[] {
  return capabilities
    .filter((capability) => selected.has(capability))
    .map((capability) => ({
      capability,
      path_prefix:
        capability === 'inference'
          ? null
          : normalizePrefixInput(
              capability === 'read'
                ? prefixes.read
                : capability === 'search'
                  ? prefixes.search
                  : prefixes.write,
            ),
    }))
}

export function sensitiveCapabilities(selected: Set<Capability>): Capability[] {
  return capabilities.filter(
    (capability) => selected.has(capability) && sensitiveCapabilityDescriptions.has(capability),
  )
}

/** One plain phrase per folder, such as "Read and search in notes". */
export function describeScopes(scopes: TokenScope[]): string[] {
  const byFolder = new Map<string | null, string[]>()
  const phrases: string[] = []
  for (const scope of scopes) {
    if (scope.capability === 'inference') continue
    const names = byFolder.get(scope.path_prefix) ?? []
    names.push(capabilityNames[scope.capability])
    byFolder.set(scope.path_prefix, names)
  }
  for (const [folder, names] of byFolder) {
    const verbs = names.map((name, index) => (index === 0 ? name : name.toLowerCase()))
    const last = verbs.pop()
    const list = verbs.length ? `${verbs.join(', ')} and ${last}` : last
    phrases.push(`${list} in ${folder ?? 'all folders'}`)
  }
  if (scopes.some((scope) => scope.capability === 'inference')) phrases.push('Use AI')
  return phrases
}

export function calculateFutureDate(days: number): string {
  const target = new Date(Date.now() + days * 24 * 60 * 60 * 1000)
  return localExpirationValue(target.toISOString())
}

export function calculateDurationExtension(createdAt: string, expiresAt: string): string {
  const created = new Date(createdAt).getTime()
  const expires = new Date(expiresAt).getTime()
  const duration = Math.max(expires - created, 7 * 24 * 60 * 60 * 1000)
  const target = new Date(Date.now() + duration)
  return localExpirationValue(target.toISOString())
}

function localExpirationValue(value: string | null): string {
  if (!value) return ''
  const expiresAt = new Date(value)
  return new Date(expiresAt.getTime() - expiresAt.getTimezoneOffset() * 60 * 1000).toISOString().slice(0, 16)
}

function prefixesFromScopes(scopes: TokenScope[]): ScopePrefixes {
  const prefix = (capability: Capability) =>
    scopes.find((scope) => scope.capability === capability)?.path_prefix ?? ''
  const write = scopes.find((scope) => mutationCapabilities.has(scope.capability))?.path_prefix ?? ''
  return { read: prefix('read'), search: prefix('search'), write }
}

type TokenAccess = {
  selected: Set<Capability>
  prefixes: ScopePrefixes
  sensitiveConfirmed: boolean
}

type TokenAccessError = 'capability' | 'folder' | 'confirmation' | null

function tokenAccessError({ selected, prefixes, sensitiveConfirmed }: TokenAccess): TokenAccessError {
  if (selected.size === 0) return 'capability'
  const changesDocuments = [...selected].some((capability) => mutationCapabilities.has(capability))
  if (changesDocuments && normalizePrefixInput(prefixes.write) === null) return 'folder'
  if (sensitiveCapabilities(selected).length > 0 && !sensitiveConfirmed) return 'confirmation'
  return null
}

function focusAccessError(form: HTMLFormElement) {
  requestAnimationFrame(() => {
    const field = form.querySelector<HTMLElement>('[data-access-error]')
    field?.closest('details')?.setAttribute('open', '')
    field?.focus()
  })
}

export function AgentAccessSettings() {
  const queryClient = useQueryClient()
  const tokens = useQuery({ queryKey: queryKeys.agentTokens.root, queryFn: api.listAgentTokens })
  const mcp = useQuery(mcpSettingsQuery)
  const health = useQuery({
    queryKey: queryKeys.activity.accessHealth,
    queryFn: () =>
      api.activitySummary({ since: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString() }),
  })
  const [creating, setCreating] = useState(false)
  const [issued, setIssued] = useState<IssuedAgentToken | null>(null)
  const [editing, setEditing] = useState<AgentToken | null>(null)
  const [rotating, setRotating] = useState<AgentToken | null>(null)

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.agentTokens.root }),
      queryClient.invalidateQueries({ queryKey: queryKeys.activity.summaryRoot }),
    ])
  const issue = useMutation({
    mutationFn: api.issueAgentToken,
    onSuccess: async (token) => {
      setCreating(false)
      setIssued(token)
      await refresh()
    },
  })
  const rotate = useMutation({
    mutationFn: (tokenId: string) => api.rotateAgentToken(tokenId),
    onSuccess: async (token) => {
      setRotating(null)
      setIssued(token)
      await refresh()
    },
  })
  const update = useMutation({
    mutationFn: ({ tokenId, ...body }: TokenChange & { tokenId: string }) =>
      api.updateAgentToken(tokenId, body),
    onSuccess: async () => {
      setEditing(null)
      await refresh()
    },
  })
  const revoke = useMutation({
    mutationFn: (tokenId: string) => api.revokeAgentToken(tokenId),
    onSuccess: refresh,
  })

  const activeTokens = tokens.data?.filter((token) => !token.revoked_at) ?? []
  const revokedTokens = tokens.data?.filter((token) => token.revoked_at) ?? []
  const attention = health.data?.access_health.attention_count ?? 0

  return (
    <>
      {attention > 0 && (
        <Link
          className="settings-link settings-attention"
          to="/activity"
          search={{ view: 'insights', range: '7d', attention: true }}
        >
          {attention === 1 ? '1 access problem to review' : `${attention} access problems to review`}
          <ChevronRight size="var(--icon-control)" aria-hidden="true" />
        </Link>
      )}
      <SettingsSection
        id="agent-access"
        title="Access tokens"
        info="Agents sign in to Sangam with an access token."
        action={
          <button
            type="button"
            className="primary-button"
            onClick={() => {
              issue.reset()
              setCreating(true)
            }}
          >
            Create access token
          </button>
        }
      >
        {tokens.isLoading && <StateMessage compact kind="loading" title="Loading access tokens" />}
        {tokens.isError && (
          <StateMessage
            compact
            kind="error"
            title="Access tokens could not be loaded"
            action={<button onClick={() => void tokens.refetch()}>Retry</button>}
          />
        )}
        {tokens.data && activeTokens.length === 0 && (
          <StateMessage compact kind="empty" title="No active access tokens" />
        )}
        {revoke.isError && (
          <p className="error-text" role="alert">
            The token could not be revoked. {revoke.error.message}
          </p>
        )}
        <ul className="page-list">
          {activeTokens.map((token) => (
            <TokenRow
              key={token.token_id}
              token={token}
              onEdit={() => {
                update.reset()
                setEditing(token)
              }}
              onRotate={() => {
                rotate.reset()
                setRotating(token)
              }}
              onRevoke={() => revoke.mutate(token.token_id)}
            />
          ))}
        </ul>
        {revokedTokens.length > 0 && (
          <details className="settings-disclosure">
            <summary>Revoked tokens</summary>
            <ul className="page-list">
              {revokedTokens.map((token) => (
                <li key={token.token_id} id={token.token_id} className="page-row token-row" tabIndex={-1}>
                  <div>
                    <h3>{token.actor_display_name}</h3>
                    <div className="page-row-meta">
                      <span>{token.label}</span>
                      <span>Revoked {formatDateTime(token.revoked_at!)}</span>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </details>
        )}
      </SettingsSection>

      {creating && (
        <CreateTokenDialog
          pending={issue.isPending}
          error={issue.isError ? issue.error.message : null}
          onClose={() => setCreating(false)}
          onCreate={(input) => issue.mutate(input)}
        />
      )}
      {issued && (
        <ModalDialog className="settings-dialog" ariaLabel="New access token" onClose={() => setIssued(null)}>
          <OneTimeSecret
            title="Copy this token now"
            description="You cannot see it again after you close this window."
            value={issued.token}
            copyLabel="Copy token"
            setupCopies={[
              ...(mcp.data?.enabled
                ? [
                    {
                      label: 'Copy MCP setup',
                      copiedLabel: 'MCP setup copied',
                      value: mcpSetup().instructions,
                    },
                  ]
                : []),
              {
                label: 'Copy API setup',
                copiedLabel: 'API setup copied',
                value: agentSetupInstructions(),
              },
            ]}
            dismissLabel="I saved it"
            onDismiss={() => setIssued(null)}
          />
        </ModalDialog>
      )}
      {rotating && (
        <ModalDialog
          className="settings-dialog"
          ariaLabel={`Rotate token for ${rotating.label}`}
          onClose={() => setRotating(null)}
        >
          <DialogHeader title="Rotate access token" onClose={() => setRotating(null)} />
          <div className="settings-dialog-body">
            <p role="alert">
              The current token stops working at once. {rotating.actor_display_name} cannot use Sangam until
              you give it the new token.
            </p>
            {rotate.isError && (
              <p className="error-text" role="alert">
                {rotate.error.message}
              </p>
            )}
            <div className="dialog-actions">
              <button type="button" onClick={() => setRotating(null)} disabled={rotate.isPending}>
                Cancel
              </button>
              <button
                type="button"
                className="danger-action"
                disabled={rotate.isPending}
                onClick={() => rotate.mutate(rotating.token_id)}
              >
                Rotate token
              </button>
            </div>
          </div>
        </ModalDialog>
      )}
      {editing && (
        <EditTokenDialog
          key={`${editing.token_id}:${editing.version}`}
          token={editing}
          pending={update.isPending}
          error={update.isError ? update.error.message : null}
          onClose={() => setEditing(null)}
          onSave={(input) => update.mutate({ tokenId: editing.token_id, ...input })}
        />
      )}
    </>
  )
}

function TokenRow({
  token,
  onEdit,
  onRotate,
  onRevoke,
}: {
  token: AgentToken
  onEdit: () => void
  onRotate: () => void
  onRevoke: () => void
}) {
  const expiry = tokenExpiry(token)
  return (
    <li id={token.token_id} className="page-row token-row" tabIndex={-1}>
      <div>
        <h3>{token.actor_display_name}</h3>
        <div className="page-row-meta">
          <span>{token.label}</span>
          {describeScopes(token.scopes).map((phrase) => (
            <span key={phrase}>{phrase}</span>
          ))}
          <span>{token.last_used_at ? `Last used ${formatDateTime(token.last_used_at)}` : 'Never used'}</span>
          {token.recent_denied_count > 0 && (
            <span className="token-denied">
              {token.recent_denied_count === 1
                ? '1 denied request today'
                : `${token.recent_denied_count} denied requests today`}
            </span>
          )}
          {token.expires_at && (
            <span className={`token-expiry-${expiry}`}>
              {expiry === 'expired' ? 'Expired' : 'Expires'} {formatDateTime(token.expires_at)}
            </span>
          )}
        </div>
      </div>
      <div className="settings-actions">
        <button type="button" onClick={onEdit}>
          {expiry === 'expired' ? 'Renew' : 'Edit'}
        </button>
        <ActionMenu
          className="icon-button"
          label={`More actions for ${token.label}`}
          icon={<MoreHorizontal size="var(--icon-control)" />}
        >
          {(close) => (
            <>
              <ViewActivityItem token={token} onSelect={close} />
              <ActionMenuItem
                onSelect={() => {
                  close()
                  onRotate()
                }}
              >
                Rotate token
              </ActionMenuItem>
              <ActionMenuItem
                className="danger"
                onSelect={() => {
                  close()
                  onRevoke()
                }}
              >
                Revoke token
              </ActionMenuItem>
            </>
          )}
        </ActionMenu>
      </div>
    </li>
  )
}

function ViewActivityItem({ token, onSelect }: { token: AgentToken; onSelect: () => void }) {
  const navigate = useNavigate()
  return (
    <ActionMenuItem
      onSelect={() => {
        onSelect()
        void navigate({
          to: '/activity',
          search: { view: 'activity', range: '30d', actor_id: token.actor_id, token_id: token.token_id },
        })
      }}
    >
      View activity
    </ActionMenuItem>
  )
}

function DialogHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <header>
      <h2>{title}</h2>
      <button type="button" className="icon-button" aria-label={`Close ${title}`} onClick={onClose}>
        <X size="var(--icon-control)" />
      </button>
    </header>
  )
}

function CreateTokenDialog({
  pending,
  error,
  onClose,
  onCreate,
}: {
  pending: boolean
  error: string | null
  onClose: () => void
  onCreate: (input: Parameters<typeof api.issueAgentToken>[0]) => void
}) {
  const [actorId, setActorId] = useState('agent:researcher')
  const [displayName, setDisplayName] = useState('Researcher')
  const [label, setLabel] = useState('Research workspace')
  const [expiresAt, setExpiresAt] = useState(defaultExpirationValue)
  const [preset, setPreset] = useState<TokenPresetId | null>('read-only')
  const [access, setAccess] = useState<TokenAccess>(() => presetAccess('read-only'))
  const [attempted, setAttempted] = useState(false)
  const accessError = tokenAccessError(access)
  const scopes = buildTokenScopes(access.selected, access.prefixes)

  return (
    <ModalDialog className="settings-dialog" ariaLabel="Create access token" onClose={onClose}>
      <DialogHeader title="Create access token" onClose={onClose} />
      <form
        className="settings-dialog-body"
        onSubmit={(event) => {
          event.preventDefault()
          setAttempted(true)
          if (accessError) return focusAccessError(event.currentTarget)
          onCreate({
            actor_id: actorId,
            display_name: displayName,
            label,
            scopes,
            expires_at: expiresAt ? new Date(expiresAt).toISOString() : null,
          })
        }}
      >
        <div className="settings-form">
          <label className="settings-field">
            Agent name
            <input required value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
          </label>
          <div className="settings-field">
            <span>
              <label htmlFor="agent-id">Agent ID</label>
              <InfoTip label="About Agent ID">
                Activity is grouped by this ID. Use the same ID when one agent has more than one token.
              </InfoTip>
            </span>
            <input
              id="agent-id"
              required
              value={actorId}
              onChange={(event) => setActorId(event.target.value)}
              autoComplete="off"
            />
          </div>
          <label className="settings-field">
            Token name
            <input required value={label} onChange={(event) => setLabel(event.target.value)} />
          </label>
          <div className="settings-field">
            <span>
              <label htmlFor="token-expires">Expires</label>
              <InfoTip label="About Expires">Clear the date for a token that does not expire.</InfoTip>
            </span>
            <input
              id="token-expires"
              type="datetime-local"
              value={expiresAt}
              onChange={(event) => setExpiresAt(event.target.value)}
            />
          </div>
        </div>

        <div className="token-access">
          <div className="segments" role="group" aria-label="Access">
            {tokenPresetIds.map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={preset === id}
                onClick={() => {
                  setPreset(id)
                  setAccess(presetAccess(id))
                }}
              >
                {tokenPresets[id].label}
              </button>
            ))}
          </div>
          <p className="token-summary">
            {describeScopes(scopes).map((phrase) => (
              <span key={phrase}>{phrase}</span>
            ))}
          </p>
          <details className="settings-disclosure">
            <summary>Change folders and permissions</summary>
            <TokenAccessFields
              access={access}
              error={attempted ? accessError : null}
              onChange={(next) => {
                setPreset(null)
                setAccess(next)
              }}
            />
          </details>
          <SensitiveAccess access={access} error={attempted ? accessError : null} onChange={setAccess} />
        </div>

        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary-button" disabled={pending}>
            Create access token
          </button>
        </div>
      </form>
    </ModalDialog>
  )
}

const tokenPresetIds: TokenPresetId[] = ['read-only', 'scoped-writer', 'assistant']

function presetAccess(id: TokenPresetId): TokenAccess {
  const { capabilities, prefixes } = tokenPresets[id]
  return { selected: new Set(capabilities), prefixes: { ...prefixes }, sensitiveConfirmed: false }
}

function TokenAccessFields({
  access,
  error,
  onChange,
}: {
  access: TokenAccess
  error: TokenAccessError
  onChange: (access: TokenAccess) => void
}) {
  const setFolder = (kind: keyof ScopePrefixes, value: string) =>
    onChange({ ...access, prefixes: { ...access.prefixes, [kind]: value } })
  return (
    <div className="token-access-fields">
      <div className="token-folders">
        <label className="settings-field">
          Read folder
          <input
            value={access.prefixes.read}
            placeholder="All folders"
            onChange={(event) => setFolder('read', event.target.value)}
          />
        </label>
        <label className="settings-field">
          Search folder
          <input
            value={access.prefixes.search}
            placeholder="All folders"
            onChange={(event) => setFolder('search', event.target.value)}
          />
        </label>
        <label className="settings-field">
          Change folder
          <input
            value={access.prefixes.write}
            aria-invalid={error === 'folder'}
            aria-describedby={error === 'folder' ? 'token-folder-error' : undefined}
            data-access-error={error === 'folder' || undefined}
            onChange={(event) => setFolder('write', event.target.value)}
          />
        </label>
      </div>
      {error === 'folder' && (
        <p className="error-text" id="token-folder-error" role="alert">
          Enter the folder this token can change.
        </p>
      )}
      <fieldset className="token-capabilities">
        <legend>Permissions</legend>
        {capabilities.map((capability) => (
          <label key={capability} className="settings-check">
            <input
              type="checkbox"
              checked={access.selected.has(capability)}
              data-access-error={(error === 'capability' && capability === capabilities[0]) || undefined}
              onChange={() => {
                const selected = new Set(access.selected)
                if (!selected.delete(capability)) selected.add(capability)
                onChange({ ...access, selected, sensitiveConfirmed: false })
              }}
            />
            {capabilityNames[capability]}
          </label>
        ))}
      </fieldset>
      {error === 'capability' && (
        <p className="error-text" role="alert">
          Choose at least one permission.
        </p>
      )}
    </div>
  )
}

function SensitiveAccess({
  access,
  error,
  onChange,
}: {
  access: TokenAccess
  error: TokenAccessError
  onChange: (access: TokenAccess) => void
}) {
  const sensitive = sensitiveCapabilities(access.selected)
  if (sensitive.length === 0) return null
  return (
    <div className="token-warning">
      <ul role="alert">
        {sensitive.map((capability) => (
          <li key={capability}>{sensitiveCapabilityDescriptions.get(capability)}</li>
        ))}
      </ul>
      <label className="settings-check">
        <input
          type="checkbox"
          checked={access.sensitiveConfirmed}
          data-access-error={error === 'confirmation' || undefined}
          aria-describedby={error === 'confirmation' ? 'token-confirm-error' : undefined}
          onChange={(event) => onChange({ ...access, sensitiveConfirmed: event.target.checked })}
        />
        Allow this
      </label>
      {error === 'confirmation' && (
        <p className="error-text" id="token-confirm-error" role="alert">
          Confirm this access before you continue.
        </p>
      )}
    </div>
  )
}

type TokenChange = {
  expected_version: number
  label: string
  scopes: TokenScope[]
  expires_at: string | null
}

function EditTokenDialog({
  token,
  pending,
  error,
  onClose,
  onSave,
}: {
  token: AgentToken
  pending: boolean
  error: string | null
  onClose: () => void
  onSave: (input: TokenChange) => void
}) {
  const expired = tokenExpiry(token) === 'expired'
  const title = expired ? 'Renew access token' : 'Edit access token'
  const [label, setLabel] = useState(token.label)
  const [expiresAt, setExpiresAt] = useState(() =>
    expired ? calculateFutureDate(7) : localExpirationValue(token.expires_at),
  )
  const [access, setAccess] = useState<TokenAccess>(() => ({
    selected: new Set(token.scopes.map((scope) => scope.capability)),
    prefixes: prefixesFromScopes(token.scopes),
    sensitiveConfirmed: false,
  }))
  const [attempted, setAttempted] = useState(false)
  const accessError = tokenAccessError(access)

  return (
    <ModalDialog
      className="settings-dialog"
      ariaLabel={`${expired ? 'Renew' : 'Edit'} ${token.label}`}
      onClose={onClose}
    >
      <DialogHeader title={title} onClose={onClose} />
      <form
        className="settings-dialog-body"
        onSubmit={(event) => {
          event.preventDefault()
          setAttempted(true)
          if (accessError) return focusAccessError(event.currentTarget)
          onSave({
            expected_version: token.version,
            label,
            scopes: buildTokenScopes(access.selected, access.prefixes),
            expires_at: expiresAt ? new Date(expiresAt).toISOString() : null,
          })
        }}
      >
        <p>{token.actor_display_name} keeps using the same token.</p>
        <div className="settings-form">
          <label className="settings-field">
            Token name
            <input
              required
              pattern=".*\S.*"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
            />
          </label>
          <label className="settings-field">
            Expires
            <input
              type="datetime-local"
              value={expiresAt}
              onChange={(event) => setExpiresAt(event.target.value)}
            />
          </label>
        </div>
        <div className="settings-actions" role="group" aria-label="Set when the token expires">
          {[7, 30, 90].map((days) => (
            <button key={days} type="button" onClick={() => setExpiresAt(calculateFutureDate(days))}>
              In {days} days
            </button>
          ))}
          {token.expires_at && (
            <button
              type="button"
              onClick={() => setExpiresAt(calculateDurationExtension(token.created_at, token.expires_at!))}
            >
              Same length as before
            </button>
          )}
          <button type="button" onClick={() => setExpiresAt('')}>
            Never
          </button>
        </div>
        <TokenAccessFields access={access} error={attempted ? accessError : null} onChange={setAccess} />
        <SensitiveAccess access={access} error={attempted ? accessError : null} onChange={setAccess} />
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary-button" disabled={pending}>
            {expired ? 'Renew token' : 'Save token'}
          </button>
        </div>
      </form>
    </ModalDialog>
  )
}
