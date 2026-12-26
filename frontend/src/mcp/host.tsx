import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { StateMessage } from '../components/ui/StateMessage'
import { ThemeProvider, themes, useTheme } from '../theme'
import { hostAppearance } from './appearance'
import {
  errorSchema,
  programHitsSchema,
  resourceSchema,
  workspaceSchema,
  type PresentArguments,
  type Workspace,
} from './contracts'
import '../styles.css'
import '../styles/mcp-workspace.css'

const APP_URI = 'ui://sangam/document-workspace.html'

/**
 * Lifecycle of the MCP connection and its App frame. `replacing` marks a load that keeps the frozen
 * outgoing frame visible until the new one is ready.
 */
type HostLifecycle =
  | { phase: 'disconnected' }
  | { phase: 'connectedIdle' }
  | { phase: 'tearingDown' }
  | { phase: 'loadingApp'; replacing: boolean }
  | { phase: 'active' }

type ResourceWatch = Awaited<ReturnType<Client['listen']>>

function McpHost() {
  const { preferences, updatePreferences } = useTheme()
  const [key, setKey] = useState('')
  const [lifecycle, setLifecycle] = useState<HostLifecycle>({ phase: 'disconnected' })
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<ReturnType<typeof programHitsSchema.parse>['output']['items']>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [trace, setTrace] = useState<string[]>([])
  const client = useRef<Client | null>(null)
  const bridge = useRef<AppBridge | null>(null)
  const mount = useRef<HTMLDivElement | null>(null)
  const opened = useRef<{ layoutId: string } | null>(null)
  const resourceWatch = useRef<ResourceWatch | null>(null)
  const currentWorkspace = useRef<string | null>(null)
  const openGeneration = useRef(0)
  const watchGeneration = useRef(0)
  const unmounted = useRef(false)
  const connected = lifecycle.phase !== 'disconnected'
  const hasWorkspace =
    lifecycle.phase === 'active' ||
    lifecycle.phase === 'tearingDown' ||
    (lifecycle.phase === 'loadingApp' && lifecycle.replacing)

  useEffect(() => {
    const observer = new MutationObserver(() => bridge.current?.setHostContext(hostAppearance()))
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-ui-font', 'data-ui-density', 'data-editor-size', 'style'],
    })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    unmounted.current = false
    return () => {
      unmounted.current = true
      openGeneration.current += 1
      watchGeneration.current += 1
      currentWorkspace.current = null
      const connections = [resourceWatch.current, bridge.current, client.current]
      resourceWatch.current = null
      bridge.current = null
      client.current = null
      void Promise.allSettled(connections.map((connection) => connection?.close()))
    }
  }, [])

  function record(line: string) {
    setTrace((previous) => [...previous.slice(-19), line])
  }

  function rememberWorkspace(workspace: Workspace) {
    const previous = currentWorkspace.current
    currentWorkspace.current = workspace.workspace_id
    opened.current = { layoutId: workspace.layout.layout_id }
    const url = new URL(location.href)
    url.searchParams.set('document', workspace.document.document_id)
    url.searchParams.set('workspace', workspace.workspace_id)
    url.searchParams.set('layout', workspace.layout.layout_id)
    history.replaceState(null, '', url)
    if (previous !== workspace.workspace_id) void watchWorkspace(workspace.workspace_id)
  }

  /** Invalidates any subscription still being negotiated and closes the established one. */
  async function stopWatching() {
    watchGeneration.current += 1
    const watch = resourceWatch.current
    resourceWatch.current = null
    await closeQuietly(watch)
  }

  /** Reports a failed close in the trace, because a dead connection must not block its replacement. */
  async function closeQuietly(connection: { close: () => Promise<void> } | null) {
    try {
      await connection?.close()
    } catch (failure) {
      record(failure instanceof Error ? failure.message : 'A previous connection did not close cleanly.')
    }
  }

  async function watchWorkspace(workspaceId: string) {
    const connection = client.current
    if (!connection || !connection.getServerCapabilities()?.resources?.subscribe) return
    const stopping = stopWatching()
    const generation = watchGeneration.current
    await stopping
    if (watchGeneration.current !== generation) return
    try {
      const watch = await connection.listen({ resourceSubscriptions: [`sangam://workspace/${workspaceId}`] })
      if (watchGeneration.current !== generation) {
        await closeQuietly(watch)
        return
      }
      resourceWatch.current = watch
      record('Subscribed to workspace resource changes.')
      void watch.closed.then((reason) => {
        if (resourceWatch.current !== watch) return
        resourceWatch.current = null
        record(`Resource stream ended (${reason}). App polling remains active.`)
      })
    } catch (failure) {
      if (watchGeneration.current !== generation) return
      record(
        failure instanceof Error
          ? failure.message
          : 'Resource subscription unavailable. App polling remains active.',
      )
    }
  }

  async function run(operation: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The MCP request failed.')
    } finally {
      setBusy(false)
    }
  }

  async function connect() {
    const apiKey = key
    const next = new Client(
      { name: 'Sangam local MCP host', version: '0.1.0' },
      {
        capabilities: { extensions: { 'io.modelcontextprotocol/ui': {} } },
        versionNegotiation: { mode: 'auto' },
      },
    )
    try {
      await next.connect(
        new StreamableHTTPClientTransport(new URL('/mcp/', location.origin), {
          authProvider: { token: async () => apiKey },
        }),
      )
      await next.listTools()
    } catch (failure) {
      await closeQuietly(next)
      throw failure
    }
    if (unmounted.current) {
      await closeQuietly(next)
      return
    }
    next.setNotificationHandler('notifications/resources/updated', async (notification) => {
      const workspaceId = currentWorkspace.current
      const target = bridge.current
      if (!workspaceId || !target || notification.params.uri !== `sangam://workspace/${workspaceId}`) return
      const response = resourceSchema.parse(await next.readResource({ uri: notification.params.uri }))
      const text = response.contents[0]?.text
      if (!text) throw new Error('Workspace resource returned no snapshot.')
      const snapshot = workspaceSchema.parse(JSON.parse(text))
      if (bridge.current === target && currentWorkspace.current === workspaceId)
        await target.sendToolResult({ content: [], structuredContent: snapshot })
    })
    client.current = next
    setLifecycle({ phase: 'connectedIdle' })
    setKey('')
    setTrace(['Connected to the real /mcp endpoint. Discovered public tools.'])
    const params = new URL(location.href).searchParams
    const documentId = params.get('document')
    const workspaceId = params.get('workspace')
    const layoutId = params.get('layout')
    if (layoutId) await open({ layout_id: layoutId })
    else if (documentId && workspaceId) await open({ document_id: documentId, workspace_id: workspaceId })
  }

  async function search() {
    const connection = client.current
    if (!connection) return
    const discovery = await connection.callTool({
      name: 'search',
      arguments: { query: 'documents.search documents.read' },
    })
    if (discovery.isError) throw new Error('Operation discovery failed.')
    const code = `await documents_search(query=${JSON.stringify(query)}, limit=10)`
    const reply = await connection.callTool({
      name: 'execute',
      arguments: { code, execution_key: crypto.randomUUID() },
    })
    if (reply.isError) {
      const parsed = errorSchema.safeParse(reply.structuredContent)
      throw new Error(parsed.success ? parsed.data.error.message : 'Document search failed.')
    }
    setHits(programHitsSchema.parse(reply.structuredContent).output.items)
    setTrace((previous) => [
      ...previous,
      'search → discovered documents.search',
      `execute → fresh Monty Python: ${code}`,
    ])
  }

  /**
   * Replaces the App frame. The live workspace subscription stays in place until the outgoing App
   * confirms teardown, and a load that fails afterwards removes the outgoing frame it froze.
   */
  async function open(args: PresentArguments) {
    const connection = client.current
    const container = mount.current
    if (!connection || !container) return
    const generation = ++openGeneration.current
    const previous = bridge.current
    if (previous) {
      setLifecycle({ phase: 'tearingDown' })
      try {
        await previous.teardownResource({})
      } catch (failure) {
        if (openGeneration.current === generation) setLifecycle({ phase: 'active' })
        throw failure
      }
      if (openGeneration.current !== generation) return
    }
    setLifecycle({ phase: 'loadingApp', replacing: previous !== null })
    bridge.current = null
    currentWorkspace.current = null
    await stopWatching()
    try {
      const reply = await connection.callTool({ name: 'present', arguments: args })
      if (reply.isError) {
        const parsed = errorSchema.safeParse(reply.structuredContent)
        throw new Error(parsed.success ? parsed.data.error.message : 'The workspace could not be opened.')
      }
      const workspace = workspaceSchema.parse(reply.structuredContent)
      const resources = resourceSchema.parse(await connection.readResource({ uri: APP_URI }))
      const html = resources.contents[0]?.text
      if (!html) throw new Error('The server did not return its App HTML.')
      if (openGeneration.current !== generation) return
      const { iframe, target } = createFrame(container)
      const next = createBridge(connection)
      next.oninitialized = async () => {
        await next.sendToolResult(reply)
      }
      bridge.current = next
      await next.connect(new PostMessageTransport(target, target))
      if (openGeneration.current !== generation) return
      const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'">`
      iframe.srcdoc = html.replace('<head>', `<head>${csp}`)
      rememberWorkspace(workspace)
      setLifecycle({ phase: 'active' })
      record('present → fetched ui:// HTML → standard AppBridge → sandboxed iframe')
    } catch (failure) {
      if (openGeneration.current === generation) {
        container.replaceChildren()
        const failed = bridge.current
        bridge.current = null
        setLifecycle({ phase: 'connectedIdle' })
        await closeQuietly(failed)
      }
      throw failure
    } finally {
      await closeQuietly(previous)
    }
  }

  function createFrame(container: HTMLDivElement) {
    container.replaceChildren()
    const iframe = document.createElement('iframe')
    iframe.title = 'Sangam document workspace'
    iframe.sandbox.add('allow-scripts')
    container.append(iframe)
    const target = iframe.contentWindow
    if (!target) throw new Error('The App frame could not be created.')
    return { iframe, target }
  }

  function createBridge(connection: Client) {
    const next = new AppBridge(
      null,
      { name: 'Sangam local MCP host', version: '0.1.0' },
      { serverTools: {} },
      { hostContext: hostAppearance() },
    )
    next.oncalltool = async (params) => {
      if (params.name !== 'mcp_app') throw new Error('This App can call only its typed interaction tool.')
      const result = await connection.callTool(params)
      if (!result.isError && bridge.current === next) {
        const current = workspaceSchema.safeParse(result.structuredContent)
        if (current.success) rememberWorkspace(current.data)
      }
      record('App bridge → mcp_app → current grants → shared document services')
      return result
    }
    return next
  }

  return (
    <main className="mcp-host" style={{ gridTemplateColumns: `${preferences.leftWidth}px minmax(0, 1fr)` }}>
      <aside className="mcp-host-rail ui-rail ui-rail--surface" aria-label="Documents">
        <header className="mcp-host-header ui-rail-header">
          <a href="/">Sangam</a>
        </header>
        {!connected ? (
          <form
            className="mcp-connect"
            onSubmit={(event) => {
              event.preventDefault()
              void run(connect)
            }}
          >
            <h1>Connect</h1>
            <label>
              Sangam API key
              <input
                type="password"
                autoComplete="off"
                value={key}
                onChange={(event) => setKey(event.target.value)}
                required
              />
            </label>
            <button className="primary-button" disabled={busy} type="submit">
              Connect
            </button>
          </form>
        ) : (
          <>
            <section className="mcp-host-tools">
              <div>
                <form
                  className="mcp-search"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void run(search)
                  }}
                >
                  <label>
                    Find a document
                    <input value={query} onChange={(event) => setQuery(event.target.value)} required />
                  </label>
                  <button className="primary-button" disabled={busy} type="submit">
                    Search documents
                  </button>
                </form>
              </div>
              <button
                className="secondary-action"
                disabled={busy || !opened.current}
                onClick={() => {
                  const state = opened.current
                  if (state) void run(() => open({ layout_id: state.layoutId }))
                }}
              >
                Reopen app
              </button>
            </section>
            {hits.length > 0 && (
              <ul className="mcp-results">
                {hits.map((hit) => (
                  <li key={hit.document_id}>
                    <button
                      className="secondary-action"
                      disabled={busy}
                      onClick={() => {
                        void run(() => open({ document_id: hit.document_id }))
                      }}
                      aria-label={`Open ${hit.title}`}
                    >
                      {hit.title}
                      <span>{hit.path}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {error && <StateMessage kind="error" title="Connection or action failed" description={error} />}
        <label className="mcp-theme-control">
          Theme
          <select
            aria-label="Theme"
            value={preferences.theme}
            onChange={(event) => {
              const theme = themes.find((entry) => entry.id === event.target.value)
              if (theme) updatePreferences({ theme: theme.id })
            }}
          >
            {preferences.theme.startsWith('custom:') && <option value={preferences.theme}>Custom</option>}
            {themes.map((theme) => (
              <option key={theme.id} value={theme.id}>
                {theme.name}
              </option>
            ))}
          </select>
        </label>
        {connected && new URL(location.href).searchParams.has('debug') && (
          <details className="mcp-trace">
            <summary>Connection and tool trace</summary>
            <ol>
              {trace.map((line, index) => (
                <li key={`${index}-${line}`}>{line}</li>
              ))}
            </ol>
          </details>
        )}
      </aside>
      <section className="mcp-host-workspace" aria-label="Document workspace">
        {!hasWorkspace && <StateMessage kind="empty" title="Open a document" />}
        <div ref={mount} className="mcp-app-mount" />
      </section>
    </main>
  )
}

const root = document.getElementById('root')
if (!root) throw new Error('MCP host root is missing')
export const hostRoot = createRoot(root)
hostRoot.render(
  <ThemeProvider>
    <McpHost />
  </ThemeProvider>,
)
