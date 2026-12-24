/** Pure ticket filtering and session-tab selection helpers for the Plane Autopilot client page. */
import type { SessionTarget } from '@deepseek-ai/dsh-api-session-controller/client'
import type { AutopilotPhase, PlanePriority, TicketRecord } from '../types.ts'

/** Quick phase filter group in the ticket list. */
export type PhaseFilterGroup = 'all' | 'blocked' | 'active' | 'done' | 'failed'

/** Which Session inside a work item's tree is displayed in the embedded conversation pane. */
export type TicketSessionTab = 'analyst' | 'developer' | 'root'

/** Filter criteria applied to the ticket list. */
export interface TicketFilterCriteria {
  /** Quick phase group. */
  readonly group: PhaseFilterGroup
  /** Selected project id, or `'all'`. */
  readonly projectId: string
  /** Selected priority, or `'all'`. */
  readonly priority: PlanePriority | 'all'
  /** Free-text search over ticket key, title, and branch name. */
  readonly query: string
}

/** Phases grouped under the "Active" quick filter tab. */
export const ACTIVE_FILTER_PHASES: ReadonlySet<AutopilotPhase> = new Set(['queued', 'analyzing', 'ready', 'developing'])

/**
 * Filter work items by phase group, project, priority, and search text.
 * @param tickets - all work items.
 * @param criteria - active filter state.
 * @returns matching work items in their original order.
 */
export function filterTickets(tickets: readonly TicketRecord[], criteria: TicketFilterCriteria): TicketRecord[] {
  const normalizedQuery = criteria.query.trim().toLowerCase()
  return tickets.filter((ticket) => {
    if (criteria.group === 'blocked' && ticket.phase !== 'blocked') return false
    if (criteria.group === 'active' && !ACTIVE_FILTER_PHASES.has(ticket.phase)) return false
    if (criteria.group === 'done' && ticket.phase !== 'done') return false
    if (criteria.group === 'failed' && ticket.phase !== 'failed') return false
    if (criteria.projectId !== 'all' && ticket.projectId !== criteria.projectId) return false
    if (criteria.priority !== 'all' && ticket.priority !== criteria.priority) return false
    if (normalizedQuery.length > 0) {
      const haystack = `${ticket.key} ${ticket.title} ${ticket.worktree?.branch ?? ''}`.toLowerCase()
      if (!haystack.includes(normalizedQuery)) return false
    }
    return true
  })
}

/**
 * Choose the most relevant session tab when opening a work item.
 * Blocked and analyzing tickets open directly on the analyst conversation; developing and done tickets open on the developer.
 * @param ticket - selected work item.
 * @returns preferred tab.
 */
export function defaultTabForTicket(ticket: TicketRecord): TicketSessionTab {
  if ((ticket.phase === 'developing' || ticket.phase === 'done') && ticket.developerSessionId !== null) {
    return 'developer'
  }
  if (ticket.analystSessionId !== null) return 'analyst'
  if (ticket.developerSessionId !== null) return 'developer'
  return 'root'
}

/**
 * Resolve the `SessionTarget` to retain for a ticket and tab.
 * @param ticket - selected work item.
 * @param tab - selected session tab.
 * @returns root Session id, subagent address, or null if that subagent has not started yet.
 */
export function resolveSessionTarget(ticket: TicketRecord, tab: TicketSessionTab): SessionTarget | null {
  if (tab === 'root') return ticket.rootSessionId
  if (tab === 'analyst') {
    return ticket.analystSessionId === null
      ? null
      : { parentSessionId: ticket.rootSessionId, childSessionId: ticket.analystSessionId, mode: 'continuable' }
  }
  return ticket.developerSessionId === null
    ? null
    : { parentSessionId: ticket.rootSessionId, childSessionId: ticket.developerSessionId, mode: 'continuable' }
}
