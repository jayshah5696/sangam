import { useCallback, useEffect, useState } from 'react'
import type { CSSProperties } from 'react'
import { useQuery } from '@tanstack/react-query'
import { createRootRouteWithContext, Link, Outlet, useLocation, useNavigate } from '@tanstack/react-router'
import type { QueryClient } from '@tanstack/react-query'
import {
  CloudOff,
  FileText,
  FolderKanban,
  Globe2,
  MessageSquareText,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  ShieldAlert,
  Trash2,
} from 'lucide-react'
import { api } from '../api'
import { FileExplorerPanel } from '../components/FileExplorer'
import { CommandPalette } from '../components/CommandPalette'
import { SettingsRouteSidebar, SettingsSidebar, type SettingsCategory } from '../components/SettingsSidebar'
import { ResizeHandle } from '../components/ResizeHandle'
import { activateTabFromKeyboard } from '../components/tabKeyboard'
import { WorkspaceSearch } from '../components/search/WorkspaceSearch'
import { OPEN_SEARCH_EVENT } from '../savedViews'
import { useTheme } from '../theme'
import { useWorkbenchRecovery } from '../workbench'
import { useMediaQuery } from '../useMediaQuery'
import { ModalDialog } from '../components/ui/ModalDialog'
import { queryKeys } from '../queryKeys'

type RouterContext = { queryClient: QueryClient }
type SidebarMode = 'files' | 'search'

export const Route = createRootRouteWithContext<RouterContext>()({ component: RootLayout })

function RootLayout() {
  const navigate = useNavigate()
  const location = useLocation()
  const { preferences, updatePreferences } = useTheme()
  const layoutRecovery = useWorkbenchRecovery()
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>('files')
  const [mobileSidebarLocationKey, setMobileSidebarLocationKey] = useState<string | null>(null)
  const narrowSidebar = useMediaQuery('(max-width: 1100px)')
  const isDocumentWorkspace = location.pathname === '/' || location.pathname.startsWith('/documents/')
  const isSettings = location.pathname.startsWith('/settings')
  const isActivity = location.pathname.startsWith('/activity')
  const isOperations = ['/reconciliation', '/backups', '/karakeep'].includes(location.pathname)
  const usesSettingsRail = isSettings || isActivity || isOperations
  const settingsCategory = isActivity ? 'agents' : isOperations ? 'operations' : undefined
  const locationKey = location.state.__TSR_key ?? location.href
  const sidebarVisible = narrowSidebar ? mobileSidebarLocationKey === locationKey : preferences.leftVisible

  useEffect(() => {
    if (mobileSidebarLocationKey === null || mobileSidebarLocationKey === locationKey) return
    const frame = window.requestAnimationFrame(() => setMobileSidebarLocationKey(null))
    return () => window.cancelAnimationFrame(frame)
  }, [locationKey, mobileSidebarLocationKey])

  useEffect(() => {
    if (usesSettingsRail || location.pathname.startsWith('/p/')) return
    sessionStorage.setItem('sangam.settings-return-to', location.href)
  }, [location.href, location.pathname, usesSettingsRail])

  const returnFromSettings = useCallback(() => {
    const returnTo = sessionStorage.getItem('sangam.settings-return-to')
    void navigate({ href: returnTo?.startsWith('/') ? returnTo : '/', replace: true })
  }, [navigate])

  useEffect(() => {
    if (!usesSettingsRail) return
    const exitSettings = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"], [role="listbox"]')) {
        return
      }
      event.preventDefault()
      returnFromSettings()
    }
    window.addEventListener('keydown', exitSettings)
    return () => window.removeEventListener('keydown', exitSettings)
  }, [returnFromSettings, usesSettingsRail])

  useEffect(() => {
    const open = () => {
      setSidebarMode('search')
      if (narrowSidebar) setMobileSidebarLocationKey(locationKey)
      else updatePreferences({ leftVisible: true })
    }
    window.addEventListener(OPEN_SEARCH_EVENT, open)
    return () => window.removeEventListener(OPEN_SEARCH_EVENT, open)
  }, [locationKey, narrowSidebar, updatePreferences])

  if (location.pathname.startsWith('/p/')) return <Outlet />

  const chooseSidebarMode = async (next: SidebarMode) => {
    setSidebarMode(next)
    if (!isDocumentWorkspace) await navigate({ to: '/' })
  }

  const showSidebar = () => {
    if (narrowSidebar) setMobileSidebarLocationKey(locationKey)
    else updatePreferences({ leftVisible: true })
  }

  const hideSidebar = () => {
    if (narrowSidebar) {
      setMobileSidebarLocationKey(null)
      window.requestAnimationFrame(() =>
        document.querySelector<HTMLButtonElement>('.sidebar-reveal')?.focus(),
      )
    } else updatePreferences({ leftVisible: false })
  }

  return (
    <div className={`workbench-shell ${sidebarVisible ? '' : 'sidebar-collapsed'}`}>
      {sidebarVisible ? (
        <>
          <PrimarySidebar
            mode={sidebarMode}
            modal={narrowSidebar}
            onCollapse={hideSidebar}
            onMode={(next) => void chooseSidebarMode(next)}
            settings={usesSettingsRail}
            settingsCategory={settingsCategory}
            onSettingsBack={returnFromSettings}
            style={{ width: preferences.leftWidth }}
          />
          <ResizeHandle
            side="left"
            value={preferences.leftWidth}
            min={220}
            max={460}
            onChange={(leftWidth) => updatePreferences({ leftWidth })}
          />
        </>
      ) : (
        <button
          className="sidebar-reveal icon-button"
          aria-label={usesSettingsRail ? 'Show settings sidebar' : 'Show workspace sidebar'}
          title={usesSettingsRail ? 'Show settings sidebar' : 'Show workspace sidebar'}
          onClick={showSidebar}
        >
          <PanelLeftOpen size="var(--icon-control)" />
        </button>
      )}
      <div className="workbench-center">
        {layoutRecovery.recovered && (
          <div className="layout-recovery-notice" role="status">
            <span>Your saved layout could not be opened, so it was reset.</span>
            <button onClick={layoutRecovery.dismiss}>Dismiss</button>
          </div>
        )}
        <main className="workbench-main" aria-label="Workspace content">
          <Outlet />
        </main>
      </div>
      <CommandPalette
        onFiles={() => {
          setSidebarMode('files')
          showSidebar()
          if (!isDocumentWorkspace) void navigate({ to: '/' })
        }}
        onSearch={() => {
          setSidebarMode('search')
          showSidebar()
          if (!isDocumentWorkspace) void navigate({ to: '/' })
        }}
      />
    </div>
  )
}

function PrimarySidebar({
  mode,
  modal,
  onCollapse,
  onMode,
  settings,
  settingsCategory,
  onSettingsBack,
  style,
}: {
  mode: SidebarMode
  modal: boolean
  onCollapse: () => void
  onMode: (mode: SidebarMode) => void
  settings: boolean
  settingsCategory?: SettingsCategory
  onSettingsBack: () => void
  style: CSSProperties
}) {
  const label = settings ? 'Settings sidebar' : 'Workspace sidebar'
  const className = 'primary-sidebar ui-rail ui-rail--inverse'
  const contents = (
    <>
      <header className="sidebar-brandbar ui-rail-header">
        <Link to="/" className="sidebar-brand">
          <span className="sidebar-brand-mark" aria-hidden="true" />
          <strong>Sangam</strong>
        </Link>
        <button
          className="quiet-icon"
          aria-label={settings ? 'Hide settings sidebar' : 'Hide workspace sidebar'}
          title="Hide sidebar"
          onClick={onCollapse}
        >
          <PanelLeftClose size="var(--icon-control)" />
        </button>
      </header>
      {settings ? (
        settingsCategory ? (
          <SettingsSidebar activeCategory={settingsCategory} onBack={onSettingsBack} />
        ) : (
          <SettingsRouteSidebar onBack={onSettingsBack} />
        )
      ) : (
        <>
          <div className="sidebar-mode-switch" role="tablist" aria-label="Workspace navigation">
            <button
              role="tab"
              id="workspace-tab-files"
              aria-controls="workspace-panel"
              aria-selected={mode === 'files'}
              tabIndex={mode === 'files' ? 0 : -1}
              className={mode === 'files' ? 'active' : ''}
              onClick={() => onMode('files')}
              onKeyDown={activateTabFromKeyboard}
            >
              <FileText size="var(--icon-inline)" /> Files
            </button>
            <button
              role="tab"
              id="workspace-tab-search"
              aria-controls="workspace-panel"
              aria-selected={mode === 'search'}
              tabIndex={mode === 'search' ? 0 : -1}
              className={mode === 'search' ? 'active' : ''}
              onClick={() => onMode('search')}
              onKeyDown={activateTabFromKeyboard}
            >
              <Search size="var(--icon-inline)" /> Search
            </button>
          </div>
          {mode === 'files' && (
            <div
              className="sidebar-tab-panel"
              id="workspace-panel"
              role="tabpanel"
              aria-labelledby="workspace-tab-files"
            >
              <FileExplorerPanel />
            </div>
          )}
          {mode === 'search' && (
            <div
              className="sidebar-tab-panel"
              id="workspace-panel"
              role="tabpanel"
              aria-labelledby="workspace-tab-search"
            >
              <WorkspaceSearch />
            </div>
          )}
          <SidebarLinks onNavigate={modal ? onCollapse : undefined} />
        </>
      )}
    </>
  )
  return modal ? (
    <ModalDialog className={className} ariaLabel={label} onClose={onCollapse}>
      {contents}
    </ModalDialog>
  ) : (
    <aside className={className} style={style} aria-label={label}>
      {contents}
    </aside>
  )
}

function SidebarLinks({ onNavigate }: { onNavigate?: () => void }) {
  const { preferences } = useTheme()
  const links = [
    {
      id: 'projects' as const,
      to: '/projects' as const,
      label: 'Projects',
      icon: FolderKanban,
    },
    {
      id: 'chat' as const,
      to: '/chat' as const,
      label: 'Chat',
      icon: MessageSquareText,
    },
    {
      id: 'review' as const,
      to: '/review' as const,
      label: 'Review',
      icon: ShieldAlert,
    },
    {
      id: 'publications' as const,
      to: '/publications' as const,
      label: 'Publications',
      icon: Globe2,
    },
    { id: 'trash' as const, to: '/trash' as const, label: 'Trash', icon: Trash2 },
    {
      id: 'settings' as const,
      to: '/settings' as const,
      label: 'Settings',
      icon: Settings,
    },
  ]
  const visibleLinks = links.filter((link) => preferences.sidebarFooterTools?.[link.id] ?? true)
  return (
    <div className="sidebar-footer">
      {visibleLinks.length > 0 && (
        <nav className="sidebar-footer-nav" aria-label="Workspace tools">
          {visibleLinks.map(({ to, label, icon: Icon }) => (
            <Link
              key={to}
              to={to}
              activeProps={{ className: 'active', 'aria-current': 'page' }}
              onClick={onNavigate}
            >
              <Icon size="var(--icon-inline)" aria-hidden="true" />
              <span>{label}</span>
            </Link>
          ))}
        </nav>
      )}
      <WorkspaceFreshness />
    </div>
  )
}

function WorkspaceFreshness() {
  const [online, setOnline] = useState(() => navigator.onLine)

  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])

  const conflicts = useQuery({
    queryKey: queryKeys.reconciliation.root,
    queryFn: api.reconciliation,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  })
  const conflictCount = conflicts.data?.conflicts.length ?? 0
  if (online && !conflicts.isError && conflictCount === 0) return null

  const statusClass = !online ? 'offline' : conflicts.isError ? 'unavailable' : 'conflict'

  return (
    <div className={`workspace-freshness ${statusClass}`} role="status" aria-live="polite">
      {!online ? (
        <>
          <CloudOff size="var(--icon-inline)" />
          <span>Offline</span>
        </>
      ) : conflicts.isError ? (
        <button type="button" onClick={() => void conflicts.refetch()}>
          <CloudOff size="var(--icon-inline)" />
          <span>Server unavailable</span>
          <span>Retry</span>
        </button>
      ) : (
        <Link to="/reconciliation" aria-label={`${conflictCount} unresolved workspace conflicts`}>
          <ShieldAlert size="var(--icon-inline)" />
          <span>
            {conflictCount} unresolved {conflictCount === 1 ? 'conflict' : 'conflicts'}
          </span>
        </Link>
      )}
    </div>
  )
}
