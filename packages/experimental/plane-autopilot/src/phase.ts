/** Allowed phase transitions of a work item; every phase change in the engine goes through {@link assertTransition}. */
import type { AutopilotPhase } from './types.ts'

const TRANSITIONS: Readonly<Record<AutopilotPhase, readonly AutopilotPhase[]>> = {
  queued: ['analyzing', 'cancelled'],
  analyzing: ['blocked', 'ready', 'failed', 'cancelled', 'queued'],
  blocked: ['queued', 'blocked', 'ready', 'cancelled'],
  ready: ['developing', 'cancelled'],
  developing: ['done', 'failed', 'cancelled', 'ready'],
  done: [],
  failed: ['queued', 'ready', 'developing', 'cancelled'],
  cancelled: ['queued'],
}

/**
 * Whether a phase change is allowed.
 * @param from - current phase.
 * @param to - requested phase.
 * @returns true for an allowed transition.
 */
export function canTransition(from: AutopilotPhase, to: AutopilotPhase): boolean {
  return TRANSITIONS[from].includes(to)
}

/**
 * Reject a phase change the state machine does not allow.
 * @param from - current phase.
 * @param to - requested phase.
 * @throws Error naming both phases when the transition is not allowed.
 */
export function assertTransition(from: AutopilotPhase, to: AutopilotPhase): void {
  if (!canTransition(from, to)) throw new Error(`plane-autopilot: work item cannot move from ${from} to ${to}`)
}

/** Phases that hold an active concurrency slot. */
export const ACTIVE_PHASES: ReadonlySet<AutopilotPhase> = new Set(['analyzing', 'developing'])

/** Queue order of Plane priorities, most urgent first. */
export const PRIORITY_RANK = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 } as const
