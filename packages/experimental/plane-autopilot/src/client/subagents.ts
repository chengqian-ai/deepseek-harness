/** Pure subagent tree projection and live-activity helpers for the Plane Autopilot client page. */
import type { SessionListState, SessionProjectionMap, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SubagentAddress } from '@deepseek-ai/dsh-subagent/client'
import type { TicketRecord } from '../types.ts'

/** Subagent mode carried by one `subagentCatalog` projection entry. */
export type AutopilotSubagentMode = SessionProjectionMap['subagentCatalog'][number]['mode']

/** Snapshot of one subagent inside a work item's Session tree. */
export interface AutopilotSubagentItem {
  /** Subagent Session id. */
  readonly id: SessionId
  /** Immediate parent Session id used to address and retain this subagent. */
  readonly parentSessionId: SessionId
  /** Subagent lifecycle mode (`continuable`, `one-shot`, `external`, or `unknown`). */
  readonly mode: AutopilotSubagentMode
  /** Display label shown in the switcher and waiting banner. */
  readonly label: string
  /** Optional sibling-unique subagent name when distinct from {@link label}. */
  readonly name: string | undefined
  /** Whether the subagent is currently executing a turn. */
  readonly running: boolean
  /** Whether the subagent is inactive after a completed turn. */
  readonly completed: boolean
  /** Nesting depth beneath the ticket root Session (`0` for analyst/developer, `1+` for nested children). */
  readonly depth: number
  /** Parent labels leading to this subagent (empty for direct children of the root Session). */
  readonly ancestors: readonly string[]
  /** Target passed to `sessions.retain` for in-page viewing, or null for non-openable external tasks. */
  readonly target: SubagentAddress | null
  /** Epoch timestamp when the current active turn started, if running. */
  readonly activeSince: number | undefined
}

/** Reactive slice of Session projections and live running statuses observed by the page. */
export interface SubagentRegistrySnapshot {
  /** Session projections keyed by parent Session id. */
  readonly projections: SessionListState['projectionsBySession']
  /** Session summaries keyed by Session id. */
  readonly summaries: SessionListState['byId']
  /** Live per-Session running status map. */
  readonly statuses: SessionStatusSnapshot
}

function isSessionRunning(
  summaries: SessionListState['byId'],
  statuses: SessionStatusSnapshot,
  id: SessionId,
): boolean {
  return (statuses.get(id)?.running ?? summaries[id]?.running) === true
}

function isLastTurnCompleted(summary: SessionSummary | undefined): boolean {
  return summary?.projectionValues?.subagentTiming?.lastTurnCompleted === true
}

function displayLabel(
  label: string | undefined,
  name: string | undefined,
  summary: SessionSummary | undefined,
  fallbackId: SessionId,
): string {
  const trimmedLabel = label?.trim() ?? ''
  if (trimmedLabel.length > 0) return trimmedLabel
  const trimmedName = name?.trim() ?? ''
  if (trimmedName.length > 0) return trimmedName
  const summaryTitle = summary?.title?.trim() ?? ''
  if (summaryTitle.length > 0) return summaryTitle
  return fallbackId
}

/**
 * Collect every reachable subagent in a work item's Session tree in pre-order.
 * Falls back to the ticket's known `analystSessionId` / `developerSessionId` when the root projection
 * has not finished loading yet so active analysis/development and their nested children appear immediately.
 * @param ticket - work item whose Session tree is inspected.
 * @param snapshot - live Session projections, summaries, and running statuses.
 * @returns flat pre-order list of subagent items with parent lineage and live running state.
 */
export function collectTicketSubagents(
  ticket: TicketRecord,
  snapshot: SubagentRegistrySnapshot,
): AutopilotSubagentItem[] {
  const { projections, summaries, statuses } = snapshot
  const items: AutopilotSubagentItem[] = []
  const visited = new Set<SessionId>([ticket.rootSessionId])

  const visit = (parentSessionId: SessionId, depth: number, ancestors: readonly string[]): void => {
    const entries = projections[parentSessionId]?.values.subagentCatalog ?? []
    for (const entry of entries) {
      if (visited.has(entry.id)) continue
      visited.add(entry.id)
      const external = entry.mode === 'external'
      const summary = summaries[entry.id]
      const running = !external && isSessionRunning(summaries, statuses, entry.id)
      const completed = !external && !running && isLastTurnCompleted(summary)
      const entryName = entry.mode === 'continuable' || entry.mode === 'external' ? entry.name : undefined
      const label = displayLabel(entry.label, entryName, summary, entry.id)
      const name = entryName !== undefined && entryName !== label ? entryName : undefined
      const timing = external ? undefined : summary?.projectionValues?.subagentTiming
      items.push({
        id: entry.id,
        parentSessionId,
        mode: entry.mode,
        label,
        name,
        running,
        completed,
        depth,
        ancestors,
        target: external ? null : { parentSessionId, childSessionId: entry.id, mode: entry.mode },
        activeSince: running ? (timing?.active?.since ?? entry.createdAt) : undefined,
      })
      if (!external) {
        visit(entry.id, depth + 1, [...ancestors, label])
      }
    }
  }

  visit(ticket.rootSessionId, 0, [])

  // Include known ticket-owned analyst/developer subagents even before the root catalog projection resolves.
  const knownDirect: readonly { readonly id: SessionId | null; readonly label: string }[] = [
    { id: ticket.analystSessionId, label: `${ticket.key} analysis` },
    { id: ticket.developerSessionId, label: `${ticket.key} development` },
  ]
  for (const direct of knownDirect) {
    if (direct.id === null || visited.has(direct.id)) continue
    visited.add(direct.id)
    const summary = summaries[direct.id]
    const running = isSessionRunning(summaries, statuses, direct.id)
    const completed = !running && isLastTurnCompleted(summary)
    const label = displayLabel(summary?.title, undefined, summary, direct.id)
    const resolvedLabel = label === direct.id ? direct.label : label
    const timing = summary?.projectionValues?.subagentTiming
    items.push({
      id: direct.id,
      parentSessionId: ticket.rootSessionId,
      mode: 'continuable',
      label: resolvedLabel,
      name: undefined,
      running,
      completed,
      depth: 0,
      ancestors: [],
      target: { parentSessionId: ticket.rootSessionId, childSessionId: direct.id, mode: 'continuable' },
      activeSince: running ? timing?.active?.since : undefined,
    })
    visit(direct.id, 1, [resolvedLabel])
  }

  return items
}

/**
 * Return every descendant subagent beneath a given Session id in the collected tree.
 * @param items - flat pre-order tree returned by {@link collectTicketSubagents}.
 * @param sessionId - ancestor Session id to search under.
 * @returns descendant subagents (excluding {@link sessionId} itself).
 */
export function descendantsOfSession(
  items: readonly AutopilotSubagentItem[],
  sessionId: SessionId,
): AutopilotSubagentItem[] {
  const byParent = new Map<SessionId, AutopilotSubagentItem[]>()
  for (const item of items) {
    const bucket = byParent.get(item.parentSessionId)
    if (bucket === undefined) byParent.set(item.parentSessionId, [item])
    else bucket.push(item)
  }
  const result: AutopilotSubagentItem[] = []
  const queue: SessionId[] = [sessionId]
  const seen = new Set<SessionId>([sessionId])
  while (queue.length > 0) {
    const current = queue.shift()
    if (current === undefined) break
    for (const child of byParent.get(current) ?? []) {
      if (seen.has(child.id)) continue
      seen.add(child.id)
      result.push(child)
      queue.push(child.id)
    }
  }
  return result
}
