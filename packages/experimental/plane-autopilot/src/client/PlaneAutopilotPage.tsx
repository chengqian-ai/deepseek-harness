/** Main Plane Autopilot page: ticket-sorted session list with filters on the left, embedded DeepSeek session on the right. */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { PropsLocale, PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  AutopilotPhase, AutopilotStatus, PlanePriority, ProjectMapping, TicketCommentItem, TicketRecord,
} from '../types.ts'
import type {
  AutopilotApiResult, PlaneCatalogResponse, PlaneProjectMetaResponse, PostTicketCommentApiResult,
  ProjectMappingDraft, TicketDetailApiResult,
} from './api.ts'
import {
  ACTIVE_FILTER_PHASES, defaultTabForTicket, filterTickets, resolveSessionTarget,
  type PhaseFilterGroup, type TicketSessionTab,
} from './filters.ts'
import { ProjectSettingsModal } from './ProjectSettingsModal.tsx'
import type {} from './slots.ts'
import {
  collectTicketSubagents, descendantsOfSession,
  type AutopilotSubagentItem, type SubagentRegistrySnapshot,
} from './subagents.ts'
import { AgentCommentCard, resolveLatestAgentComment, TicketDetailDrawer } from './TicketDetailDrawer.tsx'
import css from './PlaneAutopilotPage.module.css'

/** Host actions injected into {@link PlaneAutopilotPage}. */
export interface PlaneAutopilotInjected {
  /** Read current engine state. */
  readonly loadState: () => Promise<AutopilotApiResult>
  /** Trigger an immediate work item and comment poll. */
  readonly pollNow: () => Promise<AutopilotApiResult>
  /** Retry a failed work item. */
  readonly retryTicket: (workItemId: string) => Promise<AutopilotApiResult>
  /** Clean up a non-active work item's worktree. */
  readonly cleanupWorktree: (workItemId: string) => Promise<AutopilotApiResult>
  /** Read available Plane workspaces and projects for settings. */
  readonly loadCatalog: () => Promise<PlaneCatalogResponse>
  /** Read a Plane project's states for settings. */
  readonly loadProjectMeta: (workspaceSlug: string, projectId: string) => Promise<PlaneProjectMetaResponse>
  /** Save updated project mappings. */
  readonly saveProjects: (projects: readonly ProjectMappingDraft[]) => Promise<AutopilotApiResult>
  /** Load Plane comments and agent-comment metadata for one work item. */
  readonly loadTicketDetail: (workItemId: string) => Promise<TicketDetailApiResult>
  /** Post a human comment directly to a Plane work item. */
  readonly postTicketComment: (workItemId: string, text: string) => Promise<PostTicketCommentApiResult>
  /** Open the Host/Desktop directory picker for selecting a local repository root. */
  readonly pickDirectory: () => Promise<string | null>
  /** Read the current Session projections and live running status snapshot. */
  readonly readSubagentRegistry: () => SubagentRegistrySnapshot
  /** Subscribe to Session projection and live running status changes. */
  readonly subscribeSubagentRegistry: (listener: () => void) => () => void
  /** Refresh subagent catalog projections for a work item's root and active Sessions. */
  readonly prepareSubagents: (seedSessionIds: readonly SessionId[]) => Promise<void>
}

/** Full props passed to {@link PlaneAutopilotPage} by the `main` slot. */
export type PlaneAutopilotPageProps = PlaneAutopilotInjected & PropsLocale<'plane.autopilot'> & PropsRenderFactories

const REFRESH_INTERVAL_MS = 10_000

function phaseClassName(phase: AutopilotPhase): string {
  switch (phase) {
    case 'blocked':
      return css.phaseBlocked ?? ''
    case 'analyzing':
    case 'developing':
      return css.phaseRunning ?? ''
    case 'done':
      return css.phaseDone ?? ''
    case 'failed':
      return css.phaseFailed ?? ''
    case 'queued':
    case 'ready':
    case 'cancelled':
      return css.phaseNeutral ?? ''
  }
}

function formatRelativeTime(timestamp: number, now: number, t: PropsLocale<'plane.autopilot'>['t']): string {
  const diffMin = Math.max(0, Math.floor((now - timestamp) / 60_000))
  if (diffMin < 1) return t('timeJustNow')
  if (diffMin < 60) return t('timeMinutesAgo', { n: diffMin })
  const diffHours = Math.floor(diffMin / 60)
  if (diffHours < 24) return t('timeHoursAgo', { n: diffHours })
  return t('timeDaysAgo', { n: Math.floor(diffHours / 24) })
}

/**
 * Render the standalone Plane Autopilot workspace page.
 * @param props - injected API actions, locale translator, and factory renderer.
 * @returns dual-column ticket session workspace.
 */
export function PlaneAutopilotPage({
  loadState, pollNow, retryTicket, cleanupWorktree, loadCatalog, loadProjectMeta, saveProjects, loadTicketDetail,
  postTicketComment, pickDirectory, readSubagentRegistry, subscribeSubagentRegistry, prepareSubagents,
  renderFactorySlot, t,
}: PlaneAutopilotPageProps): ReactNode {
  const [status, setStatus] = useState<AutopilotStatus | null>(null)
  const [projects, setProjects] = useState<readonly ProjectMapping[]>([])
  const [tickets, setTickets] = useState<readonly TicketRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [polling, setPolling] = useState(false)
  const [busyAction, setBusyAction] = useState<'retry' | 'cleanup' | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)

  const [group, setGroup] = useState<PhaseFilterGroup>('all')
  const [projectFilter, setProjectFilter] = useState<string>('all')
  const [priorityFilter, setPriorityFilter] = useState<PlanePriority | 'all'>('all')
  const [query, setQuery] = useState('')

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<TicketSessionTab>('analyst')
  const [focusedSubagentId, setFocusedSubagentId] = useState<SessionId | null>(null)
  const [subagentMenuOpen, setSubagentMenuOpen] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [ticketComments, setTicketComments] = useState<readonly TicketCommentItem[]>([])
  const [commentPrefix, setCommentPrefix] = useState('【Agent评论】：')
  const [commentsLoading, setCommentsLoading] = useState(false)
  const [commentsError, setCommentsError] = useState<string | null>(null)
  const [mobileShowDetail, setMobileShowDetail] = useState(false)
  const subagentMenuRef = useRef<HTMLDivElement | null>(null)
  const detailRequestRef = useRef(0)

  const subagentRegistry = useSyncExternalStore(
    subscribeSubagentRegistry,
    readSubagentRegistry,
    readSubagentRegistry,
  )

  const applyResult = useCallback((result: AutopilotApiResult): void => {
    if (!result.ok) {
      setNotice(result.message)
      return
    }
    setNotice(result.status.lastError)
    setStatus(result.status)
    setProjects(result.projects)
    setTickets(result.tickets)
  }, [])

  useEffect(() => {
    let alive = true
    const refresh = async (): Promise<void> => {
      const result = await loadState()
      if (!alive) return
      applyResult(result)
      setLoading(false)
    }
    void refresh()
    const timer = window.setInterval(() => { void refresh() }, REFRESH_INTERVAL_MS)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [applyResult, loadState])

  const projectNames = useMemo(() => {
    const map = new Map<string, string>()
    for (const project of projects) map.set(project.projectId, project.name || project.identifier || project.projectId)
    return map
  }, [projects])

  const counts = useMemo(() => {
    let blocked = 0
    let active = 0
    let done = 0
    let failed = 0
    for (const ticket of tickets) {
      if (ticket.phase === 'blocked') blocked += 1
      else if (ACTIVE_FILTER_PHASES.has(ticket.phase)) active += 1
      else if (ticket.phase === 'done') done += 1
      else if (ticket.phase === 'failed') failed += 1
    }
    return { all: tickets.length, blocked, active, done, failed }
  }, [tickets])

  const filtered = useMemo(
    () => filterTickets(tickets, { group, projectId: projectFilter, priority: priorityFilter, query }),
    [group, priorityFilter, projectFilter, query, tickets],
  )

  const selectedTicket = useMemo(
    () => tickets.find(ticket => ticket.workItemId === selectedId) ?? filtered[0] ?? null,
    [filtered, selectedId, tickets],
  )

  const selectTicket = (ticket: TicketRecord): void => {
    setSelectedId(ticket.workItemId)
    setActiveTab(defaultTabForTicket(ticket))
    setFocusedSubagentId(null)
    setSubagentMenuOpen(false)
    setMobileShowDetail(true)
  }

  const ticketSubagents = useMemo(
    () => (selectedTicket === null ? [] : collectTicketSubagents(selectedTicket, subagentRegistry)),
    [selectedTicket, subagentRegistry],
  )
  const runningSubagents = useMemo(
    () => ticketSubagents.filter(item => item.running),
    [ticketSubagents],
  )
  const focusedSubagent = useMemo(
    () => (focusedSubagentId === null ? null : ticketSubagents.find(item => item.id === focusedSubagentId) ?? null),
    [focusedSubagentId, ticketSubagents],
  )

  useEffect(() => {
    if (selectedTicket === null) return
    const seeds: SessionId[] = [selectedTicket.rootSessionId]
    if (selectedTicket.analystSessionId !== null) seeds.push(selectedTicket.analystSessionId)
    if (selectedTicket.developerSessionId !== null) seeds.push(selectedTicket.developerSessionId)
    void prepareSubagents(seeds)
  }, [
    prepareSubagents,
    selectedTicket?.rootSessionId,
    selectedTicket?.analystSessionId,
    selectedTicket?.developerSessionId,
    selectedTicket?.phase,
  ])

  useEffect(() => {
    if (!subagentMenuOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      if (!subagentMenuRef.current?.contains(event.target as Node)) setSubagentMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setSubagentMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [subagentMenuOpen])

  const openSubagentInPage = useCallback((item: AutopilotSubagentItem): void => {
    if (item.target === null || selectedTicket === null) return
    setSubagentMenuOpen(false)
    if (item.id === selectedTicket.analystSessionId) {
      setActiveTab('analyst')
      setFocusedSubagentId(null)
      return
    }
    if (item.id === selectedTicket.developerSessionId) {
      setActiveTab('developer')
      setFocusedSubagentId(null)
      return
    }
    setFocusedSubagentId(item.id)
  }, [selectedTicket])

  const toggleSubagentMenu = (): void => {
    const next = !subagentMenuOpen
    setSubagentMenuOpen(next)
    if (next && selectedTicket !== null) {
      const seeds: SessionId[] = [selectedTicket.rootSessionId]
      if (selectedTicket.analystSessionId !== null) seeds.push(selectedTicket.analystSessionId)
      if (selectedTicket.developerSessionId !== null) seeds.push(selectedTicket.developerSessionId)
      void prepareSubagents(seeds)
    }
  }

  const handlePollNow = async (): Promise<void> => {
    setPolling(true)
    const result = await pollNow()
    setPolling(false)
    applyResult(result)
  }

  const handleRetry = async (workItemId: string): Promise<void> => {
    setBusyAction('retry')
    const result = await retryTicket(workItemId)
    setBusyAction(null)
    applyResult(result)
  }

  const handleCleanup = async (workItemId: string): Promise<void> => {
    setBusyAction('cleanup')
    const result = await cleanupWorktree(workItemId)
    setBusyAction(null)
    applyResult(result)
  }

  const closeSettings = useCallback((): void => { setSettingsOpen(false) }, [])
  const closeDrawer = useCallback((): void => { setDrawerOpen(false) }, [])

  const refreshTicketDetail = useCallback(async (workItemId: string): Promise<void> => {
    const seq = ++detailRequestRef.current
    setCommentsLoading(true)
    const result = await loadTicketDetail(workItemId)
    if (detailRequestRef.current !== seq) return
    setCommentsLoading(false)
    if (!result.ok) {
      setCommentsError(result.message)
      return
    }
    setTicketComments(result.comments)
    setCommentPrefix(result.commentPrefix)
    setCommentsError(result.commentsError)
  }, [loadTicketDetail])

  useEffect(() => {
    if (selectedTicket === null) {
      detailRequestRef.current += 1
      setTicketComments([])
      setCommentsError(null)
      setCommentsLoading(false)
      return
    }
    void refreshTicketDetail(selectedTicket.workItemId)
  }, [
    refreshTicketDetail,
    selectedTicket?.workItemId,
    selectedTicket?.agentCommentIds.length,
    selectedTicket?.pendingComment,
    selectedTicket?.phase,
  ])

  const latestAgentComment = useMemo(
    () => (selectedTicket === null ? null : resolveLatestAgentComment(selectedTicket, ticketComments, commentPrefix)),
    [commentPrefix, selectedTicket, ticketComments],
  )

  const openDrawer = useCallback(() => { setDrawerOpen(true) }, [])
  const handleRefreshSelectedTicket = useCallback(() => {
    if (selectedTicket !== null) void refreshTicketDetail(selectedTicket.workItemId)
  }, [refreshTicketDetail, selectedTicket])

  const handlePostComment = useCallback(async (workItemId: string, text: string): Promise<PostTicketCommentApiResult> => {
    const result = await postTicketComment(workItemId, text)
    if (result.ok) {
      setTicketComments(prev => (prev.some(item => item.id === result.comment.id) ? prev : [...prev, result.comment]))
      void loadState().then(applyResult)
    }
    return result
  }, [applyResult, loadState, postTicketComment])

  const activeRunningCount = useMemo(
    () => tickets.filter(ticket => ticket.phase === 'analyzing' || ticket.phase === 'developing').length,
    [tickets],
  )

  const baseSessionTarget = selectedTicket === null ? null : resolveSessionTarget(selectedTicket, activeTab)
  const sessionTarget = focusedSubagent?.target ?? baseSessionTarget
  const viewedSessionId: SessionId | null = sessionTarget === null
    ? null
    : typeof sessionTarget === 'string' ? sessionTarget : sessionTarget.childSessionId
  const runningDescendants = useMemo(
    () => (viewedSessionId === null ? [] : descendantsOfSession(ticketSubagents, viewedSessionId).filter(item => item.running)),
    [ticketSubagents, viewedSessionId],
  )
  const now = Date.now()

  return (
    <div
      className={css.page}
      data-mobile-detail={mobileShowDetail ? 'true' : 'false'}
      data-detail-drawer={drawerOpen && selectedTicket !== null ? 'true' : 'false'}
    >
      <aside className={css.listColumn} aria-label={t('pageTitle')}>
        <header className={css.listHeader}>
          <div className={css.titleBlock}>
            <h1 className={css.pageTitle}>{t('pageTitle')}</h1>
            <span className={css.statusText}>
              {status === null || !status.connected
                ? t('statusDisconnected')
                : t('statusConnected', { active: activeRunningCount, max: status.maxActiveTickets })}
            </span>
          </div>
          <div className={css.headerActions}>
            <button
              type="button"
              className={css.secondaryButton}
              disabled={polling || status?.connected !== true}
              onClick={() => { void handlePollNow() }}
            >
              {polling ? t('polling') : t('pollNow')}
            </button>
            <button
              type="button"
              className={css.secondaryButton}
              onClick={() => { setSettingsOpen(true) }}
            >
              {t('settings')}
            </button>
          </div>
        </header>

        {notice !== null && notice.length > 0 && (
          <div className={css.compactNotice} role="status">{notice}</div>
        )}

        <div className={css.groupTabs} role="tablist">
          {(
            [
              ['all', t('filterAll'), counts.all],
              ['blocked', t('filterBlocked'), counts.blocked],
              ['active', t('filterActive'), counts.active],
              ['done', t('filterDone'), counts.done],
              ['failed', t('filterFailed'), counts.failed],
            ] as const
          ).map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={group === key}
              className={group === key ? css.groupTabActive : css.groupTab}
              onClick={() => { setGroup(key) }}
            >
              <span>{label}</span>
              <span className={css.groupCount}>{count}</span>
            </button>
          ))}
        </div>

        <div className={css.filterBar}>
          <input
            type="search"
            className={css.searchInput}
            value={query}
            placeholder={t('searchPlaceholder')}
            aria-label={t('searchPlaceholder')}
            onChange={(event) => { setQuery(event.target.value) }}
          />
          <div className={css.filterSelects}>
            <select
              className={css.select}
              value={projectFilter}
              aria-label={t('allProjects')}
              onChange={(event) => { setProjectFilter(event.target.value) }}
            >
              <option value="all">{t('allProjects')}</option>
              {projects.map(project => (
                <option key={project.projectId} value={project.projectId}>
                  {project.name || project.identifier || project.projectId}
                </option>
              ))}
            </select>
            <select
              className={css.select}
              value={priorityFilter}
              aria-label={t('allPriorities')}
              onChange={(event) => { setPriorityFilter(event.target.value as PlanePriority | 'all') }}
            >
              <option value="all">{t('allPriorities')}</option>
              {(['urgent', 'high', 'medium', 'low', 'none'] as const).map(priority => (
                <option key={priority} value={priority}>{t(`priority.${priority}`)}</option>
              ))}
            </select>
          </div>
        </div>

        <div className={css.ticketList} role="list">
          {loading ? (
            <div className={css.skeletonList} aria-busy="true">
              <div className={css.skeletonRow} />
              <div className={css.skeletonRow} />
              <div className={css.skeletonRow} />
            </div>
          ) : projects.length === 0 && tickets.length === 0 ? (
            <div className={css.emptyPanel}>
              <p className={css.emptyTitle}>{t('emptyNoProjectsTitle')}</p>
              <p className={css.emptyBody}>{t('emptyNoProjectsBody')}</p>
              <button type="button" className={css.primaryButton} onClick={() => { setSettingsOpen(true) }}>
                {t('settings')}
              </button>
            </div>
          ) : tickets.length === 0 ? (
            <div className={css.emptyPanel}>
              <p className={css.emptyTitle}>{t('emptyNoTicketsTitle')}</p>
              <p className={css.emptyBody}>{t('emptyNoTicketsBody')}</p>
            </div>
          ) : filtered.length === 0 ? (
            <div className={css.emptyPanel}>
              <p className={css.emptyBody}>{t('emptyFiltered')}</p>
            </div>
          ) : (
            filtered.map((ticket) => {
              const isSelected = selectedTicket?.workItemId === ticket.workItemId
              const projectLabel = projectNames.get(ticket.projectId) ?? ticket.workspaceSlug
              return (
                <button
                  key={ticket.workItemId}
                  type="button"
                  role="listitem"
                  className={isSelected ? css.ticketRowSelected : css.ticketRow}
                  onClick={() => { selectTicket(ticket) }}
                >
                  <div className={css.ticketRowHead}>
                    <span className={css.ticketKey}>{ticket.key}</span>
                    <span className={`${css.phasePill} ${phaseClassName(ticket.phase)}`}>
                      {t(`phase.${ticket.phase}`)}
                    </span>
                  </div>
                  <div className={css.ticketTitle}>{ticket.title}</div>
                  <div className={css.ticketMeta}>
                    <span className={css.ticketMetaText}>
                      {projectLabel}
                      {ticket.worktree !== null ? ` · ${ticket.worktree.branch}` : ''}
                    </span>
                    <span className={css.ticketTime}>{formatRelativeTime(ticket.updatedAt, now, t)}</span>
                  </div>
                </button>
              )
            })
          )}
        </div>
      </aside>

      <section className={css.detailColumn}>
        {selectedTicket === null ? (
          <div className={css.emptyPanel}>
            <p className={css.emptyBody}>{t('selectTicketPrompt')}</p>
          </div>
        ) : (
          <>
            <header className={css.detailHeader}>
              <div className={css.detailTopRow}>
                <button
                  type="button"
                  className={css.backButton}
                  onClick={() => { setMobileShowDetail(false) }}
                >
                  {t('backToList')}
                </button>
                <span className={css.ticketKey}>{selectedTicket.key}</span>
                <span className={`${css.phasePill} ${phaseClassName(selectedTicket.phase)}`}>
                  {t(`phase.${selectedTicket.phase}`)}
                </span>
                <h2 className={css.detailTitle}>{selectedTicket.title}</h2>
                <div className={css.detailActions}>
                  {selectedTicket.phase === 'failed' && (
                    <button
                      type="button"
                      className={css.primaryButton}
                      disabled={busyAction !== null}
                      onClick={() => { void handleRetry(selectedTicket.workItemId) }}
                    >
                      {busyAction === 'retry' ? t('retrying') : t('retry')}
                    </button>
                  )}
                  {selectedTicket.worktree !== null
                    && selectedTicket.phase !== 'analyzing'
                    && selectedTicket.phase !== 'developing' && (
                    <button
                      type="button"
                      className={css.secondaryButton}
                      disabled={busyAction !== null}
                      onClick={() => { void handleCleanup(selectedTicket.workItemId) }}
                    >
                      {busyAction === 'cleanup' ? t('cleaningWorktree') : t('cleanupWorktree')}
                    </button>
                  )}
                  <button
                    type="button"
                    className={drawerOpen ? css.primaryButton : css.secondaryButton}
                    aria-expanded={drawerOpen}
                    onClick={() => { setDrawerOpen(open => !open) }}
                  >
                    {t('ticketDetails')}
                  </button>
                  <a
                    className={css.secondaryButton}
                    href={selectedTicket.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {t('openInPlane')}
                  </a>
                </div>
              </div>

              {selectedTicket.worktree !== null && (
                <div className={css.worktreeMeta}>
                  <code className={css.codePill}>{selectedTicket.worktree.branch}</code>
                  <span className={css.worktreePath}>{selectedTicket.worktree.path}</span>
                </div>
              )}

              {selectedTicket.failure !== null && (
                <div className={css.errorNotice} role="alert">
                  <code>{selectedTicket.failure.code}</code> — {selectedTicket.failure.message}
                </div>
              )}

              <div className={css.sessionTabsBar}>
                <div className={css.sessionTabs} role="tablist">
                  {(
                    [
                      ['analyst', t('tabAnalyst'), selectedTicket.analystSessionId !== null],
                      ['developer', t('tabDeveloper'), selectedTicket.developerSessionId !== null],
                      ['root', t('tabRoot'), true],
                    ] as const
                  ).map(([tabKey, label, available]) => (
                    <button
                      key={tabKey}
                      type="button"
                      role="tab"
                      aria-selected={focusedSubagent === null && activeTab === tabKey}
                      className={focusedSubagent === null && activeTab === tabKey ? css.sessionTabActive : css.sessionTab}
                      disabled={!available}
                      onClick={() => {
                        setActiveTab(tabKey)
                        setFocusedSubagentId(null)
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {ticketSubagents.length > 0 && (
                  <div className={css.subagentMenuAnchor} ref={subagentMenuRef}>
                    <button
                      type="button"
                      className={runningSubagents.length > 0 ? css.subagentPillRunning : css.subagentPill}
                      aria-haspopup="menu"
                      aria-expanded={subagentMenuOpen}
                      onClick={toggleSubagentMenu}
                    >
                      {runningSubagents.length > 0 && <span className={css.liveDot} aria-hidden="true" />}
                      <span>
                        {runningSubagents.length > 0
                          ? (runningSubagents.length === 1
                            ? t('subagentsRunningOne')
                            : t('subagentsRunningMany', { n: runningSubagents.length }))
                          : (ticketSubagents.length === 1
                            ? t('subagentsCountOne')
                            : t('subagentsCountMany', { n: ticketSubagents.length }))}
                      </span>
                    </button>

                    {subagentMenuOpen && (
                      <div className={css.subagentMenu} role="menu" aria-label={t('subagentMenuLabel')}>
                        {ticketSubagents.map((item) => {
                          const isCurrent = viewedSessionId === item.id
                          const interactive = item.target !== null
                          const statusLabel = item.running
                            ? t('subagentStatusRunning')
                            : item.completed ? t('subagentStatusDone') : t('subagentStatusInactive')
                          return (
                            <button
                              key={item.id}
                              type="button"
                              role="menuitem"
                              disabled={item.target === null}
                              className={isCurrent ? css.subagentRowCurrent : css.subagentRow}
                              style={{ paddingLeft: `${10 + item.depth * 14}px` }}
                              onClick={() => { openSubagentInPage(item) }}
                            >
                              <span
                                className={item.running
                                  ? css.liveDot
                                  : item.completed ? css.doneDot : css.idleDot}
                                aria-hidden="true"
                              />
                              <span className={css.subagentRowMain}>
                                <span className={css.subagentRowTitle}>{item.label}</span>
                                <span className={css.subagentRowMeta}>
                                  {statusLabel} · {interactive ? t('subagentModeContinuable') : t('subagentModeReadOnly')}
                                  {item.ancestors.length > 0 ? ` · ${item.ancestors.join(' / ')}` : ''}
                                </span>
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </header>

            {focusedSubagent !== null && (
              <div className={css.subagentBreadcrumb}>
                <button
                  type="button"
                  className={css.subagentBackButton}
                  onClick={() => { setFocusedSubagentId(null) }}
                >
                  ← {t('subagentBack')}
                </button>
                <span className={css.subagentCrumbPath}>
                  {focusedSubagent.ancestors.length > 0 ? `${focusedSubagent.ancestors.join(' / ')} / ` : ''}
                  <strong>{focusedSubagent.label}</strong>
                </span>
                <span className={css.subagentCrumbBadge}>
                  {focusedSubagent.running
                    ? t('subagentStatusRunning')
                    : focusedSubagent.completed ? t('subagentStatusDone') : t('subagentStatusInactive')}
                  {' · '}
                  {focusedSubagent.target !== null
                    ? t('subagentModeContinuable')
                    : t('subagentModeReadOnly')}
                </span>
              </div>
            )}

            {runningDescendants.length > 0 && (() => {
              const singleRunning = runningDescendants.length === 1 ? runningDescendants[0] : undefined
              return (
                <div className={css.runningBanner} role="status">
                  <span className={css.liveDot} aria-hidden="true" />
                  <span className={css.runningBannerText}>
                    {singleRunning !== undefined
                      ? t('subagentBannerSingle', { label: singleRunning.label })
                      : t('subagentBannerMultiple', { n: runningDescendants.length })}
                  </span>
                  <button
                    type="button"
                    className={css.runningBannerAction}
                    onClick={() => {
                      if (singleRunning !== undefined) openSubagentInPage(singleRunning)
                      else setSubagentMenuOpen(true)
                    }}
                  >
                    {singleRunning !== undefined ? t('subagentBannerOpen') : t('subagentBannerList')} →
                  </button>
                </div>
              )
            })()}

            <div className={css.conversationBody}>
              {latestAgentComment !== null && (
                <AgentCommentCard
                  comment={latestAgentComment}
                  fallbackTimestamp={selectedTicket.lastCommentAt ?? selectedTicket.updatedAt}
                  drawerOpen={drawerOpen}
                  onOpenDetails={openDrawer}
                  t={t}
                />
              )}
              {sessionTarget === null ? (
                <div className={css.emptyPanel}>
                  <p className={css.emptyBody}>{t('sessionNotStarted')}</p>
                </div>
              ) : (
                renderFactorySlot('plane.autopilot.viewer', { target: sessionTarget })
              )}
            </div>
          </>
        )}
      </section>

      {drawerOpen && selectedTicket !== null && (
        <TicketDetailDrawer
          ticket={selectedTicket}
          projectName={projectNames.get(selectedTicket.projectId) ?? selectedTicket.workspaceSlug}
          comments={ticketComments}
          commentPrefix={commentPrefix}
          loading={commentsLoading}
          commentsError={commentsError}
          connected={status?.connected === true}
          onRefresh={handleRefreshSelectedTicket}
          onPostComment={handlePostComment}
          onClose={closeDrawer}
          t={t}
        />
      )}

      {settingsOpen && (
        <ProjectSettingsModal
          projects={projects}
          loadCatalog={loadCatalog}
          loadProjectMeta={loadProjectMeta}
          saveProjects={saveProjects}
          pickDirectory={pickDirectory}
          onSaved={applyResult}
          onClose={closeSettings}
          t={t}
        />
      )}
    </div>
  )
}
