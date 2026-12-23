/** Left-sidebar Plane Dashboard displaying Workspaces -> Projects -> Work Items & Statuses. */
import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type SubmitEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  PlaneDashboardResponse,
  PlanePriority,
  PlaneStateGroup,
  PlaneWorkItemSummary,
  PlaneWorkspaceSummary,
} from '../types.ts'
import css from './PlaneDashboardPage.module.css'

/** Host operations injected into the Cordis-free Plane Dashboard component. */
export interface PlaneDashboardInjected {
  /** Load the user's Plane Workspaces, Projects, and Work Items from the Host. */
  loadDashboard: (workspaceSlug?: string) => Promise<PlaneDashboardResponse>
  /** Open a new DeepSeek session prefilled with the selected Plane work item. */
  startWorkItemSession: (prompt: string) => void
}

/** Composed props for {@link PlaneDashboardPage}. */
export type PlaneDashboardPageProps =
  PropsRuntime<'main'> & PropsLocale<'plane.dashboard'> & InjectFace<PlaneDashboardInjected>

type ScopeFilter = 'mine' | 'assigned' | 'all'
type GroupFilter = 'all' | 'started' | 'unstarted' | 'backlog' | 'completed' | 'cancelled'

const PRIORITY_KEYS: Record<PlanePriority, 'priorityUrgent' | 'priorityHigh' | 'priorityMedium' | 'priorityLow' | 'priorityNone'> = {
  urgent: 'priorityUrgent',
  high: 'priorityHigh',
  medium: 'priorityMedium',
  low: 'priorityLow',
  none: 'priorityNone',
}

function matchesScope(item: PlaneWorkItemSummary, scope: ScopeFilter): boolean {
  if (scope === 'all') return true
  if (scope === 'assigned') return item.assignedToMe
  return item.assignedToMe || item.createdByMe
}

function matchesGroup(group: PlaneStateGroup, filter: GroupFilter): boolean {
  if (filter === 'all') return true
  return group === filter
}

const LEGACY_STORAGE_SLUG_KEY = 'dsh.plane.workspaceSlug'

function clearLegacySavedSlug(): void {
  try {
    window.localStorage.removeItem(LEGACY_STORAGE_SLUG_KEY)
  } catch {
    // Ignore storage errors when browser storage is unavailable.
  }
}

/** Renders the user's Plane Workspaces, Projects, Work Items, and workflow States. */
export function PlaneDashboardPage({ t, loadDashboard, startWorkItemSession }: PlaneDashboardPageProps) {
  const [data, setData] = useState<Extract<PlaneDashboardResponse, { ok: true }> | null>(null)
  const [error, setError] = useState<{ readonly code: string; readonly message: string } | null>(null)
  const [loading, setLoading] = useState(true)
  const [selectedSlug, setSelectedSlug] = useState<string>('__all__')
  const [slugInput, setSlugInput] = useState('')
  const [activeSlugQuery, setActiveSlugQuery] = useState<string | undefined>(undefined)

  useEffect(() => {
    clearLegacySavedSlug()
  }, [])
  const [scope, setScope] = useState<ScopeFilter>('mine')
  const [groupFilter, setGroupFilter] = useState<GroupFilter>('all')

  const refresh = useCallback(async (slugOverride?: string) => {
    setLoading(true)
    setError(null)
    const response = await loadDashboard(slugOverride)
    if (response.ok) {
      setData(response)
      const onlyWorkspace = response.workspaces.length === 1 ? response.workspaces[0] : undefined
      if (onlyWorkspace !== undefined) {
        setSelectedSlug(onlyWorkspace.slug)
      }
    } else {
      setData(null)
      setError({ code: response.code, message: response.message })
    }
    setLoading(false)
  }, [loadDashboard])

  useEffect(() => {
    void refresh(activeSlugQuery)
  }, [activeSlugQuery, refresh])

  const handleRefresh = useCallback(() => {
    void refresh(activeSlugQuery)
  }, [activeSlugQuery, refresh])

  const handleSlugInputChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setSlugInput(event.target.value)
  }, [])

  const handleSlugSubmit = useCallback((event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    const next = slugInput.trim()
    if (next.length === 0) return
    setActiveSlugQuery(next)
  }, [slugInput])

  const setScopeMine = useCallback(() => { setScope('mine') }, [])
  const setScopeAssigned = useCallback(() => { setScope('assigned') }, [])
  const setScopeAll = useCallback(() => { setScope('all') }, [])
  const setGroupAll = useCallback(() => { setGroupFilter('all') }, [])
  const setGroupStarted = useCallback(() => { setGroupFilter('started') }, [])
  const setGroupUnstarted = useCallback(() => { setGroupFilter('unstarted') }, [])
  const setGroupBacklog = useCallback(() => { setGroupFilter('backlog') }, [])
  const setGroupCompleted = useCallback(() => { setGroupFilter('completed') }, [])
  const setGroupCancelled = useCallback(() => { setGroupFilter('cancelled') }, [])
  const selectAllWorkspaces = useCallback(() => { setSelectedSlug('__all__') }, [])

  const visibleWorkspaces: readonly PlaneWorkspaceSummary[] = useMemo(() => {
    if (data === null) return []
    if (selectedSlug === '__all__') return data.workspaces
    return data.workspaces.filter(ws => ws.slug === selectedSlug)
  }, [data, selectedSlug])

  const metrics = useMemo(() => {
    let projects = 0
    let started = 0
    let unstarted = 0
    let completed = 0
    for (const ws of visibleWorkspaces) {
      projects += ws.projects.length
      for (const project of ws.projects) {
        for (const item of project.workItems) {
          if (!matchesScope(item, scope)) continue
          if (item.state.group === 'started') started++
          else if (item.state.group === 'unstarted' || item.state.group === 'backlog') unstarted++
          else if (item.state.group === 'completed') completed++
        }
      }
    }
    return { workspaces: visibleWorkspaces.length, projects, started, unstarted, completed }
  }, [scope, visibleWorkspaces])

  const handleStartSession = useCallback((ws: PlaneWorkspaceSummary, projectName: string, item: PlaneWorkItemSummary) => {
    const lines = [
      t('sessionPromptPrefix'),
      `- Workspace: ${ws.name} (${ws.slug})`,
      `- Project: ${projectName}`,
      `- Work Item: [${item.key}] ${item.name}`,
      `- Status: ${item.state.name}`,
      `- URL: ${item.url}`,
    ]
    if (item.description.length > 0) {
      lines.push(`- Description: ${item.description}`)
    }
    startWorkItemSession(lines.join('\n'))
  }, [startWorkItemSession, t])

  return (
    <div className={css.page}>
      <div className={css.inner}>
        <header className={css.header}>
          <div className={css.titleGroup}>
            <h1 className={css.title}>{t('title')}</h1>
            <p className={css.subtitle}>{t('subtitle')}</p>
          </div>
          <div className={css.headerActions}>
            {data !== null && (
              <span className={css.userChip}>{data.user.displayName} ({data.user.email})</span>
            )}
            <Button variant="outline" size="sm" disabled={loading} onClick={handleRefresh}>
              {loading ? t('refreshing') : t('refresh')}
            </Button>
          </div>
        </header>

        {error !== null && error.code === 'plane/not-connected' && (
          <div className={css.projectCard}>
            <div className={css.emptyBox}>
              <strong>{t('notConnectedTitle')}</strong>
              <div>{t('notConnectedHint')}</div>
            </div>
          </div>
        )}

        {error !== null && error.code !== 'plane/not-connected' && (
          <div className={css.errorBanner} role="alert">{error.message}</div>
        )}

        {loading && data === null && (
          <div className={css.projectCard}>
            <div className={css.emptyBox}>{t('loading')}</div>
          </div>
        )}

        {data !== null && (
          <>
            <section className={css.metrics}>
              <div className={css.metricCard}>
                <span className={css.metricLabel}>{t('metricWorkspaces')}</span>
                <span className={css.metricValue}>{metrics.workspaces}</span>
              </div>
              <div className={css.metricCard}>
                <span className={css.metricLabel}>{t('metricProjects')}</span>
                <span className={css.metricValue}>{metrics.projects}</span>
              </div>
              <div className={css.metricCard}>
                <span className={css.metricLabel}>{t('metricStarted')}</span>
                <span className={css.metricValue}>{metrics.started}</span>
              </div>
              <div className={css.metricCard}>
                <span className={css.metricLabel}>{t('metricUnstarted')}</span>
                <span className={css.metricValue}>{metrics.unstarted}</span>
              </div>
              <div className={css.metricCard}>
                <span className={css.metricLabel}>{t('metricCompleted')}</span>
                <span className={css.metricValue}>{metrics.completed}</span>
              </div>
            </section>

            {data.needsWorkspaceSlug && (
              <form className={css.slugForm} onSubmit={handleSlugSubmit}>
                <span>{t('workspaceSlugPrompt')}</span>
                <input
                  className={css.slugInput}
                  type="text"
                  value={slugInput}
                  placeholder={t('workspaceSlugPlaceholder')}
                  onChange={handleSlugInputChange}
                />
                <Button type="submit" variant="primary" size="sm">{t('loadWorkspace')}</Button>
              </form>
            )}

            <div className={css.toolbar}>
              <div className={css.filterGroup}>
                <button
                  type="button"
                  className={`${css.filterButton} ${scope === 'mine' ? css.filterButtonActive : ''}`}
                  onClick={setScopeMine}
                >
                  {t('scopeMine')}
                </button>
                <button
                  type="button"
                  className={`${css.filterButton} ${scope === 'assigned' ? css.filterButtonActive : ''}`}
                  onClick={setScopeAssigned}
                >
                  {t('scopeAssigned')}
                </button>
                <button
                  type="button"
                  className={`${css.filterButton} ${scope === 'all' ? css.filterButtonActive : ''}`}
                  onClick={setScopeAll}
                >
                  {t('scopeAll')}
                </button>
              </div>

              <div className={css.filterGroup}>
                <button type="button" className={`${css.filterButton} ${groupFilter === 'all' ? css.filterButtonActive : ''}`} onClick={setGroupAll}>{t('groupAll')}</button>
                <button type="button" className={`${css.filterButton} ${groupFilter === 'started' ? css.filterButtonActive : ''}`} onClick={setGroupStarted}>{t('groupStarted')}</button>
                <button type="button" className={`${css.filterButton} ${groupFilter === 'unstarted' ? css.filterButtonActive : ''}`} onClick={setGroupUnstarted}>{t('groupUnstarted')}</button>
                <button type="button" className={`${css.filterButton} ${groupFilter === 'backlog' ? css.filterButtonActive : ''}`} onClick={setGroupBacklog}>{t('groupBacklog')}</button>
                <button type="button" className={`${css.filterButton} ${groupFilter === 'completed' ? css.filterButtonActive : ''}`} onClick={setGroupCompleted}>{t('groupCompleted')}</button>
                <button type="button" className={`${css.filterButton} ${groupFilter === 'cancelled' ? css.filterButtonActive : ''}`} onClick={setGroupCancelled}>{t('groupCancelled')}</button>
              </div>
            </div>

            {data.workspaces.length > 1 && (
              <div className={css.workspaceTabs}>
                <button
                  type="button"
                  className={`${css.workspaceTab} ${selectedSlug === '__all__' ? css.workspaceTabActive : ''}`}
                  onClick={selectAllWorkspaces}
                >
                  {t('metricWorkspaces')} ({data.workspaces.length})
                </button>
                {data.workspaces.map(ws => (
                  <WorkspaceTabButton
                    key={ws.slug}
                    workspace={ws}
                    active={selectedSlug === ws.slug}
                    onSelect={setSelectedSlug}
                  />
                ))}
              </div>
            )}

            {visibleWorkspaces.length === 0 && !data.needsWorkspaceSlug && (
              <div className={css.projectCard}>
                <div className={css.emptyBox}>{t('emptyWorkspaces')}</div>
              </div>
            )}

            {visibleWorkspaces.map(ws => (
              <section key={ws.slug} className={css.workspaceSection}>
                <div className={css.workspaceHeader}>
                  <h2 className={css.workspaceName}>{ws.name}</h2>
                  <span className={css.workspaceSlug}>/{ws.slug}</span>
                </div>

                {ws.projects.length === 0 && (
                  <div className={css.projectCard}>
                    <div className={css.emptyBox}>{t('emptyProjects')}</div>
                  </div>
                )}

                {ws.projects.map((project) => {
                  const filteredItems = project.workItems.filter(
                    item => matchesScope(item, scope) && matchesGroup(item.state.group, groupFilter),
                  )
                  return (
                    <div key={project.id} className={css.projectCard}>
                      <div className={css.projectHeader}>
                        <div className={css.projectTitleRow}>
                          {project.identifier.length > 0 && (
                            <span className={css.projectKey}>{project.identifier}</span>
                          )}
                          <span className={css.projectName}>{project.name}</span>
                        </div>
                        <span className={css.projectCount}>{filteredItems.length}</span>
                      </div>

                      {filteredItems.length === 0
                        ? <div className={css.emptyBox}>{t('emptyWorkItems')}</div>
                        : (
                          <div className={css.itemList}>
                            {filteredItems.map(item => (
                              <WorkItemRow
                                key={item.id}
                                workspace={ws}
                                projectName={project.name}
                                item={item}
                                t={t}
                                onStartSession={handleStartSession}
                              />
                            ))}
                          </div>
                        )}
                    </div>
                  )
                })}
              </section>
            ))}
          </>
        )}
      </div>
    </div>
  )
}

function WorkspaceTabButton({ workspace, active, onSelect }: {
  readonly workspace: PlaneWorkspaceSummary
  readonly active: boolean
  readonly onSelect: (slug: string) => void
}) {
  const handleClick = useCallback(() => { onSelect(workspace.slug) }, [onSelect, workspace.slug])
  return (
    <button
      type="button"
      className={`${css.workspaceTab} ${active ? css.workspaceTabActive : ''}`}
      onClick={handleClick}
    >
      {workspace.name}
    </button>
  )
}

function WorkItemRow({ workspace, projectName, item, t, onStartSession }: {
  readonly workspace: PlaneWorkspaceSummary
  readonly projectName: string
  readonly item: PlaneWorkItemSummary
  readonly t: PlaneDashboardPageProps['t']
  readonly onStartSession: (ws: PlaneWorkspaceSummary, projectName: string, item: PlaneWorkItemSummary) => void
}) {
  const dotStyle = useMemo(() => ({ backgroundColor: item.state.color }), [item.state.color])
  const handleStart = useCallback(() => {
    onStartSession(workspace, projectName, item)
  }, [item, onStartSession, projectName, workspace])

  return (
    <div className={css.itemRow}>
      <div className={css.itemMain}>
        <span className={css.itemKey}>{item.key}</span>
        <span className={css.itemName} title={item.name}>{item.name}</span>
      </div>
      <div className={css.itemMeta}>
        <span className={css.statePill}>
          <span className={css.stateDot} style={dotStyle} aria-hidden="true" />
          <span>{item.state.name}</span>
        </span>
        {item.priority !== 'none' && (
          <span className={css.tag}>{t(PRIORITY_KEYS[item.priority])}</span>
        )}
        {item.assignedToMe && (
          <span className={css.tag}>{t('assignedBadge')}</span>
        )}
        {!item.assignedToMe && item.createdByMe && (
          <span className={css.tag}>{t('createdBadge')}</span>
        )}
        <a className={css.itemLink} href={item.url} target="_blank" rel="noreferrer">
          {t('openInPlane')}
        </a>
        <Button variant="outline" size="sm" onClick={handleStart}>
          {t('startSession')}
        </Button>
      </div>
    </div>
  )
}
