import { useState, type FormEvent } from 'react'
import { queryOptions, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { z } from 'zod'
import { api } from '../api'
import { CopyButton } from './ui/CopyButton'
import { SettingRow } from './ui/SettingRow'
import { SettingsSection } from './ui/SettingsSection'
import { StateMessage } from './ui/StateMessage'
import { queryKeys } from '../queryKeys'

export const mcpSettingsQuery = queryOptions({
  queryKey: queryKeys.mcpSettings.root,
  queryFn: api.getMcpSettings,
})

export function mcpSetup() {
  const url = new URL('/mcp/', window.location.origin)
  const instructions = [
    'Connect to Sangam using Streamable HTTP.',
    `MCP server URL: ${url.href}`,
    "Store the Sangam access token in your client's secret store and send it as Authorization: Bearer <token>.",
    'Call search to discover Sangam operations and their permission requirements.',
    "Use skills.list and skills.get through execute to find and load the workspace's registered instructions.",
  ].join('\n')
  return { url, instructions }
}

const catalogSchema = z.object({
  operations: z.array(z.object({ operation_id: z.string() })),
})

async function checkMcpConnection(url: URL, token: string) {
  const { Client, StreamableHTTPClientTransport, UnauthorizedError } =
    await import('@modelcontextprotocol/client')
  const client = new Client(
    { name: 'Sangam connection check', version: '1.0.0' },
    { versionNegotiation: { mode: 'auto' } },
  )
  const options = { signal: AbortSignal.timeout(8000) }
  try {
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        authProvider: { token: async () => token },
        requestInit: { redirect: 'error' },
      }),
      options,
    )
    const reply = await client.callTool(
      { name: 'search', arguments: { query: 'documents.search', limit: 1 } },
      options,
    )
    const catalog = catalogSchema.safeParse(reply.structuredContent)
    return !reply.isError &&
      catalog.success &&
      catalog.data.operations.some((operation) => operation.operation_id === 'documents.search')
      ? 'connected'
      : 'unavailable'
  } catch (error) {
    return error instanceof UnauthorizedError ? 'rejected' : 'unavailable'
  } finally {
    await client.close()
  }
}

export function McpAccessSettings() {
  const config = useQuery(mcpSettingsQuery)
  const [check, setCheck] = useState<'idle' | 'checking' | 'connected' | 'rejected' | 'unavailable'>('idle')
  const { url, instructions } = mcpSetup()

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const token = z.string().trim().min(1).safeParse(new FormData(form).get('mcp-token'))
    if (!token.success) return
    form.reset()
    setCheck('checking')
    try {
      setCheck(await checkMcpConnection(url, token.data))
    } catch {
      setCheck('unavailable')
    }
  }

  return (
    <SettingsSection
      id="mcp-setup"
      title="MCP setup"
      info={
        config.data?.enabled
          ? 'To turn MCP off, set SANGAM_MCP_ENABLED=false on the server, then restart Sangam.'
          : undefined
      }
    >
      {config.isPending && <StateMessage compact kind="loading" title="Loading MCP settings" />}
      {config.isError && (
        <StateMessage
          compact
          kind="error"
          title="MCP settings could not be loaded"
          action={<button onClick={() => void config.refetch()}>Retry</button>}
        />
      )}
      {config.data?.enabled === false && (
        <p className="settings-problem">
          MCP is off. To use it, set <code>SANGAM_MCP_ENABLED=true</code> on the server, then restart Sangam.
        </p>
      )}
      {config.data?.enabled && (
        <>
          <SettingRow label="Server URL" htmlFor="mcp-url">
            <input id="mcp-url" className="mcp-url" readOnly value={url.href} />
            <CopyButton label="Copy server URL" value={url.href} />
          </SettingRow>
          <details className="settings-disclosure">
            <summary>Connect an agent</summary>
            <div className="mcp-instructions">
              <pre>{instructions}</pre>
              <CopyButton label="Copy MCP setup" value={instructions} />
            </div>
            <form className="settings-inline-form" onSubmit={(event) => void submit(event)}>
              <label className="settings-field">
                Access token to test
                <input
                  name="mcp-token"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  required
                  disabled={check === 'checking'}
                />
              </label>
              <button type="submit" disabled={check === 'checking'}>
                Test connection
              </button>
            </form>
            {check === 'checking' && <StateMessage compact kind="loading" title="Testing the connection" />}
            {check === 'connected' && <StateMessage compact kind="success" title="The connection works" />}
            {check === 'rejected' && (
              <StateMessage
                compact
                kind="error"
                title="Sangam did not accept this token"
                description="Use an access token that is not expired or revoked."
              />
            )}
            {check === 'unavailable' && (
              <StateMessage
                compact
                kind="error"
                title="The connection failed"
                description="Check that SANGAM_MCP_ALLOWED_HOSTS includes this address, then try again."
              />
            )}
          </details>
          <Link
            className="settings-link"
            to="/activity"
            search={{ view: 'activity', via: 'mcp', range: '7d' }}
          >
            MCP activity
            <ChevronRight size="var(--icon-control)" aria-hidden="true" />
          </Link>
        </>
      )}
    </SettingsSection>
  )
}
