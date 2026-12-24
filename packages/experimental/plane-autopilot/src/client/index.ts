/** Client entry for Plane Autopilot: mounts the sidebar entry, ticket-sorted session workspace, and embedded conversation viewer. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-status/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  cleanupAutopilotWorktree, fetchAutopilotState, fetchPlaneCatalog, fetchPlaneProjectMeta, fetchTicketDetail,
  pollAutopilotNow, postTicketComment, retryAutopilotTicket, saveAutopilotProjects,
} from './api.ts'
import { AutopilotConversation, AutopilotViewer } from './AutopilotConversation.tsx'
import { AutopilotIcon } from './AutopilotIcon.tsx'
import { AnalysisResultFenceLayer, DevResultFenceLayer } from './AutopilotResultFence.tsx'
import { PlaneAutopilotPage, type PlaneAutopilotInjected } from './PlaneAutopilotPage.tsx'
import { DEV_RESULT_FENCE, RESULT_FENCE } from '../result.ts'
import { de, en, es, fr, ja, pt, ru, zh } from './locales.ts'
import type { AutopilotViewerInjected } from './slots.ts'
import type { SubagentRegistrySnapshot } from './subagents.ts'

export type { PlaneAutopilotInjected, PlaneAutopilotPageProps } from './PlaneAutopilotPage.tsx'
export type { PhaseFilterGroup, TicketFilterCriteria, TicketSessionTab } from './filters.ts'
export { defaultTabForTicket, filterTickets, resolveSessionTarget } from './filters.ts'
export type { AutopilotSubagentItem, SubagentRegistrySnapshot } from './subagents.ts'
export { collectTicketSubagents, descendantsOfSession } from './subagents.ts'
export type { LatestAgentComment } from './TicketDetailDrawer.tsx'
export { resolveLatestAgentComment, stripCommentPrefix } from './TicketDetailDrawer.tsx'
export type { PlaneAutopilotKey } from './locales.ts'

const NS = 'plane.autopilot'
const PANEL_ID = 'plane-autopilot' as MainPanelId

/** Required browser services for the sidebar entry, main panel, directory picker, subagent status, and embedded sessions. */
export const inject = ['slots', 'locale', 'sessions', 'uiWorkspace', 'uiSession', 'uiSession.sessionStatus']

/**
 * Register the Plane Autopilot dictionaries, embedded conversation factory, `main` panel, and `sidebar.panellist` entry.
 * @param ctx - browser plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'plane-autopilot: dictionaries')
  const t = ctx.locale.bind(NS)

  const viewerInjected: AutopilotViewerInjected = {
    retain: target => ctx.sessions.retain(target, { source: 'planeAutopilot', facets: { conversation: true } }),
  }
  let cachedList: ReturnType<typeof ctx.sessions.list.getSnapshot> | undefined
  let cachedStatus: ReturnType<typeof ctx.uiSession.sessionStatus.getSnapshot> | undefined
  let cachedRegistry: SubagentRegistrySnapshot = {
    projections: ctx.sessions.list.getSnapshot().projectionsBySession,
    summaries: ctx.sessions.list.getSnapshot().byId,
    statuses: ctx.uiSession.sessionStatus.getSnapshot(),
  }

  const readSubagentRegistry = (): SubagentRegistrySnapshot => {
    const list = ctx.sessions.list.getSnapshot()
    const statuses = ctx.uiSession.sessionStatus.getSnapshot()
    if (list !== cachedList || statuses !== cachedStatus) {
      cachedList = list
      cachedStatus = statuses
      cachedRegistry = { projections: list.projectionsBySession, summaries: list.byId, statuses }
    }
    return cachedRegistry
  }

  const subscribeSubagentRegistry = (listener: () => void): (() => void) => {
    const offList = ctx.sessions.list.subscribe(listener)
    const offStatus = ctx.uiSession.sessionStatus.subscribe(listener)
    return () => {
      offList()
      offStatus()
    }
  }

  const prepareSubagents = async (seedSessionIds: readonly SessionId[]): Promise<void> => {
    const seen = new Set<SessionId>()
    const refreshOne = async (sessionId: SessionId, depth: number): Promise<void> => {
      if (seen.has(sessionId) || depth > 2) return
      seen.add(sessionId)
      const before = ctx.sessions.list.getSnapshot()
      if (before.byId[sessionId]?.formatStatus === 'migration-required'
        || before.projectionsBySession[sessionId]?.state === 'migration-required') return
      await ctx.sessions.refreshProjections(sessionId)
      const after = ctx.sessions.list.getSnapshot().projectionsBySession[sessionId]
      if (after?.state !== 'ready') return
      for (const entry of after.values.subagentCatalog ?? []) {
        if (entry.mode === 'external') continue
        await refreshOne(entry.id, depth + 1)
      }
    }
    for (const id of seedSessionIds) {
      await refreshOne(id, 0)
    }
  }

  const pageInjected: PlaneAutopilotInjected = {
    loadState: fetchAutopilotState,
    pollNow: pollAutopilotNow,
    retryTicket: retryAutopilotTicket,
    cleanupWorktree: cleanupAutopilotWorktree,
    loadCatalog: fetchPlaneCatalog,
    loadProjectMeta: fetchPlaneProjectMeta,
    saveProjects: saveAutopilotProjects,
    loadTicketDetail: fetchTicketDetail,
    postTicketComment,
    pickDirectory: () => ctx.uiWorkspace.pickDirectory(),
    readSubagentRegistry,
    subscribeSubagentRegistry,
    prepareSubagents,
  }

  ctx.effect(() => ctx.slots.registerFactory({
    name: 'plane.autopilot.viewer',
    scope: 'root',
    locale: NS,
    inject: () => viewerInjected,
    children: { 'plane.autopilot.conversation': { kind: 'single', scope: 'session' } },
  }, AutopilotViewer), 'plane-autopilot: viewer factory')

  ctx.slots.inject('plane.autopilot.conversation', () => ctx.slots.register({
    name: 'plane.autopilot.conversation',
    locale: NS,
  }, AutopilotConversation))

  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: () => pageInjected,
  }, PlaneAutopilotPage))

  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 6,
    locale: NS,
    label: () => t('panel'),
  }, AutopilotIcon))

  ctx.slots.inject('conversation.chat.markdown.fence', () => ctx.slots.register({
    name: 'conversation.chat.markdown.fence',
    key: RESULT_FENCE,
    id: '@deepseek-ai/dsh-plane-autopilot/fence/analysis',
    locale: NS,
  }, AnalysisResultFenceLayer))

  ctx.slots.inject('conversation.chat.markdown.fence', () => ctx.slots.register({
    name: 'conversation.chat.markdown.fence',
    key: DEV_RESULT_FENCE,
    id: '@deepseek-ai/dsh-plane-autopilot/fence/dev',
    locale: NS,
  }, DevResultFenceLayer))
}
