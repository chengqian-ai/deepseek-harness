/**
 * Plane Autopilot engine: turns polled Plane work items into queued records, runs at most `maxActiveTickets` analyses
 * and developments at once, reads each verdict, posts questions and delivery summaries as Plane comments, resumes
 * blocked analyses on Plane replies, prepares isolated Git worktrees, and commits/pushes completed work.
 *
 * Every record change goes through {@link AutopilotEngine.update}, which validates the phase transition, publishes the
 * record in memory synchronously, and then persists it. Side effects (Session work, worktree ops, Plane writes) run
 * after the record that authorizes them is published.
 */
import { randomUUID } from 'node:crypto'
import { SessionId } from '@deepseek-ai/dsh-session'
import { clearComment, deliveryComment, formatReplies, isAgentComment, newReplies, questionsComment } from './comments.ts'
import { ACTIVE_PHASES, assertTransition, PRIORITY_RANK } from './phase.ts'
import type { PlaneClient, PlaneComment, PlaneWorkItem } from './plane-client.ts'
import {
  analystTask, correctionMessage, devCorrectionMessage, DEV_RESTART_MESSAGE, DEV_RETRY_MESSAGE, developerTask,
  repliesMessage, requeuedMessage, RESTART_MESSAGE, RETRY_MESSAGE,
} from './prompts.ts'
import { parseAnalysisResult, parseDevelopmentResult } from './result.ts'
import type { AutopilotStore } from './store.ts'
import type {
  AutopilotFailureCode, AutopilotStatus, DevelopmentResult, PlaneProjectId, PlaneStateId, PlaneWorkItemId,
  ProjectMapping, ProjectWriteBackStates, TicketRecord,
} from './types.ts'
import { WorktreeGovernorError, type WorktreeManager } from './worktree.ts'

/** Role of a managed subagent child under a work item's root Session. */
export type SubagentRole = 'analyst' | 'developer'

/** One finished turn of an analyst or developer Session. */
export interface SubagentTurn {
  /** Which subagent produced this turn. */
  readonly role: SubagentRole
  /** The subagent Session. */
  readonly sessionId: SessionId
  /** Text of the turn's last assistant message, or an empty string. */
  readonly text: string
  /** Whether the turn ended normally. */
  readonly completed: boolean
  /** Turn end reason kind, used in failure messages. */
  readonly reason: string
}

/** Session operations the engine needs; the Cordis runtime implements them over `ctx.agents` and `ctx.subagents`. */
export interface TicketRuntime {
  /**
   * Open the work item's root Session if needed and start its analyst under the reserved Session id.
   * @param ticket - the work item.
   * @param mapping - its project mapping, which names the repository.
   * @param analystSessionId - reserved analyst Session id.
   * @param task - the analyst's initial task.
   */
  startAnalyst(ticket: TicketRecord, mapping: ProjectMapping, analystSessionId: SessionId, task: string): Promise<void>
  /**
   * Open the work item's root Session if needed and send the analyst a message, which starts its next turn.
   * @param ticket - the work item, whose `analystSessionId` is set.
   * @param mapping - its project mapping.
   * @param text - the message.
   */
  continueAnalyst(ticket: TicketRecord, mapping: ProjectMapping, text: string): Promise<void>
  /**
   * Open the work item's root Session if needed and start its developer inside the prepared worktree.
   * @param ticket - the work item.
   * @param mapping - its project mapping.
   * @param developerSessionId - reserved developer Session id.
   * @param worktreePath - isolated worktree checkout directory.
   * @param task - the developer's initial task.
   */
  startDeveloper(
    ticket: TicketRecord,
    mapping: ProjectMapping,
    developerSessionId: SessionId,
    worktreePath: string,
    task: string,
  ): Promise<void>
  /**
   * Open the work item's root Session if needed and send the developer a message.
   * @param ticket - the work item, whose `developerSessionId` is set.
   * @param mapping - its project mapping.
   * @param text - the message.
   */
  continueDeveloper(ticket: TicketRecord, mapping: ProjectMapping, text: string): Promise<void>
  /**
   * Close the work item's root Session when this runtime opened it; a Session it did not open is left alone.
   * @param rootSessionId - the root Session.
   */
  release(rootSessionId: SessionId): Promise<void>
}

/** Engine collaborators. */
export interface EngineDeps {
  readonly store: AutopilotStore
  readonly runtime: TicketRuntime
  readonly worktrees: WorktreeManager
  /** Plane client for the Host's current binding, or undefined when Plane is not connected. */
  readonly plane: () => PlaneClient | undefined
  readonly now: () => number
  readonly logger: {
    info(format: string, ...args: unknown[]): void
    warn(format: string, ...args: unknown[]): void
  }
}

/** Engine settings taken from the plugin configuration. */
export interface EngineConfig {
  /** Maximum number of work items analyzed or developed at once. */
  readonly maxActiveTickets: number
  /** Text every engine comment starts with. */
  readonly commentPrefix: string
  /** Whether to push the work item branch even when the developer reports incomplete work or failing tests. */
  readonly pushOnTestFailure: boolean
}

/** Fields a client supplies for one project mapping; the engine owns the baseline fields. */
export type ProjectMappingInput = Omit<ProjectMapping, 'baselineTaken' | 'baselineWorkItemIds'>

const PUSH_RETRY_CODES: ReadonlySet<AutopilotFailureCode> = new Set(['push-auth-failed', 'push-rejected', 'git-failed'])

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function laterOf(a: string | null, b: string): string {
  return a !== null && Date.parse(a) >= Date.parse(b) ? a : b
}

function sameSet<T>(a: readonly T[], b: readonly T[]): boolean {
  const set = new Set(a)
  return a.length === b.length && b.every(value => set.has(value))
}

function matchesWriteBackState(ticket: TicketRecord, mapping: ProjectMapping, stateId: PlaneStateId): boolean {
  const wb = mapping.writeBack
  switch (ticket.phase) {
    case 'queued':
      return stateId === wb.analyzing || stateId === wb.blocked
    case 'analyzing':
      return stateId === wb.analyzing || stateId === wb.blocked
    case 'blocked':
      return stateId === wb.blocked || stateId === wb.analyzing
    case 'ready':
      return stateId === wb.analyzing || stateId === wb.blocked || stateId === wb.developing
    case 'developing':
      return stateId === wb.developing || stateId === wb.analyzing || stateId === wb.blocked
    case 'failed':
      return stateId === wb.analyzing || stateId === wb.blocked || stateId === wb.developing
    case 'done':
    case 'cancelled':
      return false
  }
}

/** Orchestrates polling, concurrency slots, analysis, development worktrees, commit/push, and Plane comments. */
export class AutopilotEngine {
  private readonly tickets = new Map<PlaneWorkItemId, TicketRecord>()
  private readonly projects = new Map<PlaneProjectId, ProjectMapping>()
  /** Slot number (`1..maxActiveTickets`) currently held by each active work item. */
  private readonly slots = new Map<PlaneWorkItemId, number>()
  /** In-flight child Session ids reserved before `startActivation` finishes, so turns are recognized without exposing uncreated ids. */
  private readonly startingChildren = new Map<SessionId, { readonly role: SubagentRole; readonly workItemId: PlaneWorkItemId }>()
  /** Work items whose pending comment is being posted. */
  private readonly posting = new Set<PlaneWorkItemId>()
  /** Per-work-item order of turn handling. */
  private readonly chains = new Map<PlaneWorkItemId, Promise<void>>()
  private readonly lifetime = new AbortController()
  private workItemPoll: Promise<void> | undefined
  private commentPoll: Promise<void> | undefined
  private lastPollAt: number | null = null
  private lastError: string | null = null

  /**
   * @param deps - store, Session runtime, worktree manager, Plane client source, clock, and logger.
   * @param config - slot count, comment prefix, and push policy.
   */
  constructor(private readonly deps: EngineDeps, private readonly config: EngineConfig) {}

  /**
   * Load stored records and requeue analyses or developments an earlier process left running. Call once before polling.
   * @returns once the requeued records are persisted.
   */
  async start(): Promise<void> {
    for (const project of this.deps.store.projects()) this.projects.set(project.projectId, project)
    for (const ticket of this.deps.store.tickets()) this.tickets.set(ticket.workItemId, ticket)
    for (const ticket of [...this.tickets.values()]) {
      if (ticket.phase === 'analyzing') {
        await this.update(ticket.workItemId, current => ({
          ...current,
          phase: 'queued',
          pendingInput: current.analystSessionId === null ? current.pendingInput : [...current.pendingInput, RESTART_MESSAGE],
        }))
      } else if (ticket.phase === 'developing') {
        await this.update(ticket.workItemId, current => ({
          ...current,
          phase: 'ready',
          pendingInput: current.developerSessionId === null ? current.pendingInput : [...current.pendingInput, DEV_RESTART_MESSAGE],
        }))
      }
    }
    this.pump()
  }

  /** Stop scheduling and Plane writes; pending operations observe the aborted lifetime. */
  dispose(): void {
    this.lifetime.abort(new Error('plane-autopilot: engine disposed'))
  }

  /**
   * Identify whether a Session is a managed analyst or developer child of any work item.
   * @param sessionId - any Session id.
   * @returns `'analyst'`, `'developer'`, or undefined.
   */
  roleOf(sessionId: SessionId): SubagentRole | undefined {
    const starting = this.startingChildren.get(sessionId)
    if (starting !== undefined) return starting.role
    for (const ticket of this.tickets.values()) {
      if (ticket.analystSessionId === sessionId) return 'analyst'
      if (ticket.developerSessionId === sessionId) return 'developer'
    }
    return undefined
  }

  /**
   * Read the current engine status for the state route.
   * @returns engine status for the state route.
   */
  status(): AutopilotStatus {
    return {
      connected: this.deps.plane() !== undefined,
      lastPollAt: this.lastPollAt,
      lastError: this.lastError,
      maxActiveTickets: this.config.maxActiveTickets,
    }
  }

  /**
   * List every configured project mapping, ordered by name.
   * @returns project mappings ordered by name.
   */
  listProjects(): ProjectMapping[] {
    return [...this.projects.values()].sort((a, b) => a.name.localeCompare(b.name))
  }

  /**
   * List every taken-over work item, most recently updated first.
   * @returns work items, most recently updated first.
   */
  listTickets(): TicketRecord[] {
    return [...this.tickets.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /**
   * Look up one taken-over work item by id.
   * @param id - Plane work item id.
   * @returns the work item record, or undefined if unknown.
   */
  getTicket(id: PlaneWorkItemId): TicketRecord | undefined {
    return this.tickets.get(id)
  }

  /**
   * Replace every project mapping. A mapping keeps its baseline while it stays enabled with the same trigger states;
   * otherwise the next poll records a new baseline. Work items of removed mappings stay but are not scheduled.
   * @param inputs - validated mappings.
   */
  async replaceProjects(inputs: readonly ProjectMappingInput[]): Promise<void> {
    const kept = new Set(inputs.map(input => input.projectId))
    for (const id of [...this.projects.keys()]) {
      if (kept.has(id)) continue
      this.projects.delete(id)
      await this.deps.store.deleteProject(id)
    }
    for (const input of inputs) {
      const existing = this.projects.get(input.projectId)
      const keepBaseline = existing !== undefined && existing.enabled && input.enabled
        && sameSet(existing.triggerStateIds, input.triggerStateIds)
      const mapping: ProjectMapping = {
        ...input,
        baselineTaken: keepBaseline && existing.baselineTaken,
        baselineWorkItemIds: keepBaseline ? existing.baselineWorkItemIds : [],
      }
      this.projects.set(mapping.projectId, mapping)
      await this.deps.store.putProject(mapping)
    }
    this.pump()
  }

  /**
   * Retry a failed work item from the stage that failed:
   * - Push failure after completed development retries commit/push directly without re-running the developer.
   * - Other failures after a clear analysis return to `ready` for development.
   * - Analysis failures return to `queued`.
   * @param id - the work item.
   * @returns the updated record, or undefined when no failed work item has this id.
   */
  async retry(id: PlaneWorkItemId): Promise<TicketRecord | undefined> {
    const current = this.tickets.get(id)
    if (current?.phase !== 'failed') return undefined
    const pushOnly = current.failure !== null
      && PUSH_RETRY_CODES.has(current.failure.code)
      && current.worktree !== null
      && current.development !== null
      && current.development.status === 'completed'
      && current.development.testsPassed
    if (pushOnly) {
      const development = current.development
      const updated = await this.update(id, ticket => ({ ...ticket, phase: 'developing', failure: null }))
      if (updated === undefined) return undefined
      await this.writeBackState(updated, 'developing')
      await this.deliver(id, development)
      return this.tickets.get(id)
    }
    if (current.analysis?.verdict === 'clear') {
      const next = await this.update(id, ticket => ({
        ...ticket,
        phase: 'ready',
        queuedAt: this.deps.now(),
        failure: null,
        pendingInput: ticket.developerSessionId === null ? ticket.pendingInput : [...ticket.pendingInput, DEV_RETRY_MESSAGE],
      }))
      this.pump()
      return next
    }
    const next = await this.update(id, ticket => ({
      ...ticket,
      phase: 'queued',
      queuedAt: this.deps.now(),
      failure: null,
      pendingInput: ticket.analystSessionId === null ? ticket.pendingInput : [...ticket.pendingInput, RETRY_MESSAGE],
    }))
    this.pump()
    return next
  }

  /**
   * Remove a clean worktree checkout for a non-active work item (`done`, `failed`, or `cancelled`) while retaining
   * its Git branch and commits.
   * @param id - the work item.
   * @returns the updated record, or undefined when the work item does not exist, is active, or has no worktree.
   */
  async cleanupWorktree(id: PlaneWorkItemId): Promise<TicketRecord | undefined> {
    const current = this.tickets.get(id)
    if (current === undefined || current.worktree === null || ACTIVE_PHASES.has(current.phase)) return undefined
    const mapping = this.projects.get(current.projectId)
    if (mapping === undefined) return undefined
    await this.deps.worktrees.remove(mapping, current.worktree, this.lifetime.signal)
    return this.update(id, ticket => ({ ...ticket, worktree: null }))
  }

  /**
   * Poll every enabled project's work items; concurrent calls share one poll.
   * @returns once the poll and the resulting record changes finish.
   */
  pollWorkItems(): Promise<void> {
    this.workItemPoll ??= this.runWorkItemPoll().finally(() => { this.workItemPoll = undefined })
    return this.workItemPoll
  }

  /**
   * Post pending comments and read replies to blocked work items; concurrent calls share one poll.
   * @returns once the poll and the resulting record changes finish.
   */
  pollComments(): Promise<void> {
    this.commentPoll ??= this.runCommentPoll().finally(() => { this.commentPoll = undefined })
    return this.commentPoll
  }

  /**
   * Handle a finished analyst or developer turn.
   * @param turn - the finished turn.
   * @returns once the verdict or delivery is recorded and any Plane comment attempted.
   */
  handleSubagentTurn(turn: SubagentTurn): Promise<void> {
    const ticket = this.ticketOfChild(turn.role, turn.sessionId)
    if (ticket === undefined) return Promise.resolve()
    const id = ticket.workItemId
    const previous = this.chains.get(id) ?? Promise.resolve()
    const next = previous
      .then(() => (turn.role === 'analyst' ? this.applyAnalystTurn(id, turn) : this.applyDeveloperTurn(id, turn)))
      .catch((error: unknown) => {
        this.deps.logger.warn('plane-autopilot: handling the %s turn of %s failed: %s', turn.role, ticket.key, errorMessage(error))
      })
    this.chains.set(id, next)
    void next.finally(() => { if (this.chains.get(id) === next) this.chains.delete(id) })
    return next
  }

  private ticketOfChild(role: SubagentRole, sessionId: SessionId): TicketRecord | undefined {
    const starting = this.startingChildren.get(sessionId)
    if (starting !== undefined && starting.role === role) return this.tickets.get(starting.workItemId)
    for (const ticket of this.tickets.values()) {
      if (role === 'analyst' && ticket.analystSessionId === sessionId) return ticket
      if (role === 'developer' && ticket.developerSessionId === sessionId) return ticket
    }
    return undefined
  }

  /** Whether the engine was disposed; read after awaits, where the lifetime may have ended meanwhile. */
  private stopped(): boolean {
    return this.lifetime.signal.aborted
  }

  private allocateSlot(id: PlaneWorkItemId): number {
    const existing = this.slots.get(id)
    if (existing !== undefined) return existing
    const used = new Set(this.slots.values())
    for (let slot = 1; slot <= this.config.maxActiveTickets; slot += 1) {
      if (!used.has(slot)) {
        this.slots.set(id, slot)
        return slot
      }
    }
    const fallback = this.slots.size + 1
    this.slots.set(id, fallback)
    return fallback
  }

  private releaseSlot(id: PlaneWorkItemId): void {
    this.slots.delete(id)
  }

  private async applyAnalystTurn(id: PlaneWorkItemId, turn: SubagentTurn): Promise<void> {
    const ticket = this.tickets.get(id)
    const matches = ticket !== undefined
      && (ticket.analystSessionId === turn.sessionId || this.startingChildren.get(turn.sessionId)?.workItemId === id)
    if (!matches || (ticket.phase !== 'analyzing' && ticket.phase !== 'blocked')) return
    const analyzing = ticket.phase === 'analyzing'
    if (!turn.completed) {
      if (analyzing) await this.fail(id, 'analyst-stopped', `The analyst turn ended with ${turn.reason}`)
      return
    }
    if (analyzing && ticket.cancelRequested) {
      await this.update(id, current => ({ ...current, phase: 'cancelled', cancelRequested: false }))
      this.releaseSlot(id)
      await this.release(ticket)
      this.pump()
      return
    }
    const parsed = parseAnalysisResult(turn.text)
    if (parsed.kind !== 'ok') {
      // A blocked analyst answering a user in its own conversation may chat without a verdict.
      if (!analyzing) return
      const problem = parsed.kind === 'missing' ? 'the message has no result block' : parsed.reason
      if (ticket.correctionSent) {
        await this.fail(id, 'invalid-result', `The analyst did not produce a valid result: ${problem}`)
        return
      }
      const corrected = await this.update(id, current => ({ ...current, correctionSent: true }))
      const mapping = this.projects.get(ticket.projectId)
      if (corrected === undefined || mapping === undefined) return
      try {
        await this.deps.runtime.continueAnalyst(corrected, mapping, correctionMessage(problem))
      } catch (error) {
        await this.fail(id, 'session-failed', `Asking the analyst for its result failed: ${errorMessage(error)}`)
      }
      return
    }
    const result = parsed.result
    let blocked: TicketRecord | undefined
    if (result.verdict === 'clear') {
      await this.update(id, current => ({
        ...current,
        phase: 'ready',
        analysis: result,
        correctionSent: false,
        queuedAt: this.deps.now(),
        pendingComment: clearComment(this.config.commentPrefix, result.summary, result.plan),
      }))
    } else {
      // Deduplicate identical blocked verdicts so a repeated summary turn never posts the same questions twice.
      if (ticket.phase === 'blocked' && JSON.stringify(ticket.analysis) === JSON.stringify(result)) {
        return
      }
      blocked = await this.update(id, current => ({
        ...current,
        phase: 'blocked',
        analysis: result,
        correctionSent: false,
        questionRound: current.questionRound + 1,
        pendingComment: questionsComment(this.config.commentPrefix, result.summary, result.questions),
      }))
    }
    this.releaseSlot(id)
    this.pump()
    if (blocked !== undefined) await this.writeBackState(blocked, 'blocked')
    await this.postPendingComment(id)
  }

  private async applyDeveloperTurn(id: PlaneWorkItemId, turn: SubagentTurn): Promise<void> {
    const ticket = this.tickets.get(id)
    const matches = ticket !== undefined
      && (ticket.developerSessionId === turn.sessionId || this.startingChildren.get(turn.sessionId)?.workItemId === id)
    if (!matches || ticket.phase !== 'developing') return
    if (!turn.completed) {
      await this.fail(id, 'developer-stopped', `The developer turn ended with ${turn.reason}`)
      return
    }
    if (ticket.cancelRequested) {
      await this.update(id, current => ({ ...current, phase: 'cancelled', cancelRequested: false }))
      this.releaseSlot(id)
      await this.release(ticket)
      this.pump()
      return
    }
    const parsed = parseDevelopmentResult(turn.text)
    if (parsed.kind !== 'ok') {
      const problem = parsed.kind === 'missing' ? 'the message has no result block' : parsed.reason
      if (ticket.correctionSent) {
        await this.fail(id, 'invalid-result', `The developer did not produce a valid result: ${problem}`)
        return
      }
      const corrected = await this.update(id, current => ({ ...current, correctionSent: true }))
      const mapping = this.projects.get(ticket.projectId)
      if (corrected === undefined || mapping === undefined) return
      try {
        await this.deps.runtime.continueDeveloper(corrected, mapping, devCorrectionMessage(problem))
      } catch (error) {
        await this.fail(id, 'session-failed', `Asking the developer for its result failed: ${errorMessage(error)}`)
      }
      return
    }
    const result = parsed.result
    await this.update(id, current => ({ ...current, development: result, correctionSent: false }))
    if (result.status === 'incomplete' || !result.testsPassed) {
      await this.handleIncompleteDevelopment(id, result)
      return
    }
    await this.deliver(id, result)
  }

  private async handleIncompleteDevelopment(id: PlaneWorkItemId, result: DevelopmentResult): Promise<void> {
    const ticket = this.tickets.get(id)
    const mapping = ticket === undefined ? undefined : this.projects.get(ticket.projectId)
    if (ticket !== undefined && mapping !== undefined && ticket.worktree !== null) {
      try {
        if (this.config.pushOnTestFailure) {
          const outcome = await this.deps.worktrees.commitAndPush(
            mapping, ticket, ticket.worktree, result.commitMessage, this.lifetime.signal,
          )
          await this.update(id, current => ({
            ...current,
            delivery: { commit: outcome.commit, pushedRef: outcome.pushedRef, summary: result.summary },
          }))
        } else {
          await this.deps.worktrees.commitOnly(mapping, ticket, ticket.worktree, result.commitMessage, this.lifetime.signal)
        }
      } catch (error) {
        this.deps.logger.warn('plane-autopilot: preserving changes of %s after failed checks failed: %s', ticket.key, errorMessage(error))
      }
    }
    const reason = result.status === 'incomplete'
      ? `Development finished incomplete: ${result.summary}`
      : `Development tests did not pass: ${result.summary}`
    await this.fail(id, 'tests-failed', reason)
  }

  private async deliver(id: PlaneWorkItemId, result: DevelopmentResult): Promise<void> {
    const ticket = this.tickets.get(id)
    const mapping = ticket === undefined ? undefined : this.projects.get(ticket.projectId)
    if (ticket === undefined || mapping === undefined || ticket.worktree === null) {
      await this.fail(id, 'git-failed', 'Worktree metadata is missing for commit and push')
      return
    }
    try {
      const outcome = await this.deps.worktrees.commitAndPush(
        mapping, ticket, ticket.worktree, result.commitMessage, this.lifetime.signal,
      )
      const done = await this.update(id, current => ({
        ...current,
        phase: 'done',
        delivery: { commit: outcome.commit, pushedRef: outcome.pushedRef, summary: result.summary },
        failure: null,
        pendingComment: deliveryComment(
          this.config.commentPrefix, result.summary, outcome.pushedRef, outcome.commit, result.testsRun, result.testsPassed,
        ),
      }))
      this.releaseSlot(id)
      if (done !== undefined) {
        await this.writeBackState(done, 'done')
        await this.release(done)
      }
      this.pump()
      await this.postPendingComment(id)
    } catch (error) {
      const code: AutopilotFailureCode = error instanceof WorktreeGovernorError ? error.code : 'git-failed'
      await this.fail(id, code, errorMessage(error))
    }
  }

  private async runWorkItemPoll(): Promise<void> {
    const client = this.deps.plane()
    if (client === undefined) {
      this.lastError = 'Plane is not connected on this Host.'
      return
    }
    const errors: string[] = []
    for (const mapping of [...this.projects.values()]) {
      if (!mapping.enabled || this.lifetime.signal.aborted) continue
      let items: PlaneWorkItem[]
      try {
        items = await client.listWorkItems(mapping.workspaceSlug, mapping.projectId, this.lifetime.signal)
      } catch (error) {
        if (this.stopped()) return
        errors.push(`${mapping.name || mapping.projectId}: ${errorMessage(error)}`)
        continue
      }
      await this.applyWorkItems(mapping.projectId, items, client.origin)
    }
    this.lastPollAt = this.deps.now()
    this.lastError = errors.length === 0 ? null : errors.join('; ')
    this.pump()
  }

  private async applyWorkItems(projectId: PlaneProjectId, items: readonly PlaneWorkItem[], origin: string): Promise<void> {
    const mapping = this.projects.get(projectId)
    if (mapping === undefined || !mapping.enabled) return
    const triggers = new Set(mapping.triggerStateIds)
    const triggered = new Set(items.filter(item => triggers.has(item.stateId)).map(item => item.id))
    if (!mapping.baselineTaken) {
      const next = { ...mapping, baselineTaken: true, baselineWorkItemIds: [...triggered] }
      this.projects.set(projectId, next)
      await this.deps.store.putProject(next)
      this.deps.logger.info('plane-autopilot: %s baseline recorded; %d work items already in a trigger state are skipped',
        mapping.name || projectId, triggered.size)
      return
    }
    const baseline = mapping.baselineWorkItemIds.filter(id => triggered.has(id))
    if (baseline.length !== mapping.baselineWorkItemIds.length) {
      const next = { ...mapping, baselineWorkItemIds: baseline }
      this.projects.set(projectId, next)
      await this.deps.store.putProject(next)
    }
    const skipped = new Set(baseline)
    for (const item of items) {
      const existing = this.tickets.get(item.id)
      const inTrigger = triggered.has(item.id)
      if (existing === undefined) {
        if (inTrigger && !skipped.has(item.id)) await this.createTicket(mapping, item, origin)
        continue
      }
      const before = existing.phase
      const after = await this.update(item.id, ticket => this.refreshed(ticket, mapping, item, inTrigger))
      if (after !== undefined && after.phase !== before && after.phase === 'cancelled') await this.release(after)
    }
  }

  private refreshed(ticket: TicketRecord, mapping: ProjectMapping, item: PlaneWorkItem, inTrigger: boolean): TicketRecord {
    const next: TicketRecord = {
      ...ticket,
      key: this.keyOf(mapping, item),
      title: item.name,
      description: item.description,
      priority: item.priority,
      stateId: item.stateId,
    }
    const retained = inTrigger || matchesWriteBackState(ticket, mapping, item.stateId)
    if (!retained) {
      switch (ticket.phase) {
        case 'analyzing':
        case 'developing':
          return { ...next, cancelRequested: true }
        case 'queued':
        case 'blocked':
        case 'ready':
        case 'failed':
          return { ...next, phase: 'cancelled', cancelRequested: false }
        case 'done':
        case 'cancelled':
          return next
      }
    }
    if (ticket.phase === 'cancelled') {
      if (!inTrigger) return next
      return {
        ...next,
        phase: 'queued',
        queuedAt: this.deps.now(),
        pendingInput: ticket.analystSessionId === null ? ticket.pendingInput : [...ticket.pendingInput, requeuedMessage(next)],
      }
    }
    return ACTIVE_PHASES.has(ticket.phase) && ticket.cancelRequested ? { ...next, cancelRequested: false } : next
  }

  private keyOf(mapping: ProjectMapping, item: PlaneWorkItem): string {
    if (item.sequenceId === null) return item.id.slice(0, 8)
    return mapping.identifier.length > 0 ? `${mapping.identifier}-${item.sequenceId}` : `#${item.sequenceId}`
  }

  private async createTicket(mapping: ProjectMapping, item: PlaneWorkItem, origin: string): Promise<void> {
    const now = this.deps.now()
    const ticket: TicketRecord = {
      workItemId: item.id,
      projectId: mapping.projectId,
      workspaceSlug: mapping.workspaceSlug,
      key: this.keyOf(mapping, item),
      title: item.name,
      description: item.description,
      priority: item.priority,
      stateId: item.stateId,
      url: `${origin}/${encodeURIComponent(mapping.workspaceSlug)}/projects/${encodeURIComponent(mapping.projectId)}/issues/${encodeURIComponent(item.id)}`,
      phase: 'queued',
      rootSessionId: SessionId(`plane-${item.id}`),
      analystSessionId: null,
      developerSessionId: null,
      worktree: null,
      pendingInput: [],
      correctionSent: false,
      cancelRequested: false,
      analysis: null,
      development: null,
      delivery: null,
      questionRound: 0,
      pendingComment: null,
      agentCommentIds: [],
      lastCommentAt: null,
      failure: null,
      queuedAt: now,
      createdAt: now,
      updatedAt: now,
    }
    this.tickets.set(ticket.workItemId, ticket)
    await this.deps.store.putTicket(ticket)
    this.deps.logger.info('plane-autopilot: queued %s %s', ticket.key, ticket.title)
  }

  /** Start analyses or developments while slots are free, respecting priority, queue time, and per-repo serial dev. */
  private pump(): void {
    if (this.lifetime.signal.aborted) return
    let active = [...this.tickets.values()].filter(ticket => ACTIVE_PHASES.has(ticket.phase)).length
    const developingRepos = new Set<string>()
    for (const ticket of this.tickets.values()) {
      if (ticket.phase !== 'developing') continue
      const repo = this.projects.get(ticket.projectId)?.repositoryPath
      if (repo !== undefined) developingRepos.add(repo)
    }
    const candidates = [...this.tickets.values()]
      .filter(ticket => (ticket.phase === 'ready' || ticket.phase === 'queued') && this.projects.get(ticket.projectId)?.enabled === true)
      .sort((a, b) =>
        PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
        || (a.phase === b.phase ? 0 : a.phase === 'ready' ? -1 : 1)
        || a.queuedAt - b.queuedAt)
    for (const ticket of candidates) {
      if (active >= this.config.maxActiveTickets) return
      const mapping = this.projects.get(ticket.projectId)
      if (mapping === undefined) continue
      if (ticket.phase === 'ready') {
        if (mapping.serialDevelopment && developingRepos.has(mapping.repositoryPath)) continue
        developingRepos.add(mapping.repositoryPath)
        active += 1
        const slot = this.allocateSlot(ticket.workItemId)
        void this.startDevelopment(ticket.workItemId, slot)
      } else {
        active += 1
        this.allocateSlot(ticket.workItemId)
        void this.startAnalysis(ticket.workItemId)
      }
    }
  }

  private async startAnalysis(id: PlaneWorkItemId): Promise<void> {
    const queued = this.tickets.get(id)
    const mapping = queued === undefined ? undefined : this.projects.get(queued.projectId)
    if (queued?.phase !== 'queued' || mapping === undefined) {
      this.releaseSlot(id)
      return
    }
    const input = queued.pendingInput
    const fresh = queued.analystSessionId === null
    const analystSessionId = queued.analystSessionId ?? SessionId(`${queued.rootSessionId}-analyst-${randomUUID().slice(0, 8)}`)
    // Publish `analyzing` synchronously for slot accounting, but wait until `startAnalyst` creates the child
    // before exposing a brand-new `analystSessionId` to clients (avoids transient `subagent is unavailable` errors).
    const started = await this.update(id, ticket => ({
      ...ticket,
      phase: 'analyzing',
      pendingInput: [],
      correctionSent: false,
      failure: null,
    }))
    if (started === undefined) {
      this.releaseSlot(id)
      return
    }
    await this.writeBackState(started, 'analyzing')
    if (fresh) this.startingChildren.set(analystSessionId, { role: 'analyst', workItemId: id })
    try {
      if (fresh) {
        const comments = await this.humanComments(started)
        const newest = comments.at(-1)
        const current = newest === undefined
          ? started
          : await this.update(id, ticket => ({ ...ticket, lastCommentAt: laterOf(ticket.lastCommentAt, newest.createdAt) }))
        await this.deps.runtime.startAnalyst(current ?? started, mapping, analystSessionId, analystTask(started, comments))
        await this.update(id, ticket => ({ ...ticket, analystSessionId }))
      } else {
        await this.deps.runtime.continueAnalyst(started, mapping, input.length > 0 ? input.join('\n\n') : RETRY_MESSAGE)
      }
    } catch (error) {
      await this.fail(id, 'session-failed', `Starting the analyst failed: ${errorMessage(error)}`, 'analyst')
    } finally {
      this.startingChildren.delete(analystSessionId)
    }
  }

  private async startDevelopment(id: PlaneWorkItemId, slot: number): Promise<void> {
    const ready = this.tickets.get(id)
    const mapping = ready === undefined ? undefined : this.projects.get(ready.projectId)
    if (ready?.phase !== 'ready' || mapping === undefined || ready.analysis?.verdict !== 'clear') {
      this.releaseSlot(id)
      return
    }
    const analysis = ready.analysis
    const input = ready.pendingInput
    const fresh = ready.developerSessionId === null
    const developerSessionId = ready.developerSessionId ?? SessionId(`${ready.rootSessionId}-developer-${randomUUID().slice(0, 8)}`)
    const started = await this.update(id, ticket => ({
      ...ticket,
      phase: 'developing',
      pendingInput: [],
      correctionSent: false,
      failure: null,
    }))
    if (started === undefined) {
      this.releaseSlot(id)
      return
    }
    await this.writeBackState(started, 'developing')
    if (fresh) this.startingChildren.set(developerSessionId, { role: 'developer', workItemId: id })
    let worktree = started.worktree
    try {
      worktree = await this.deps.worktrees.prepare(mapping, started, slot, this.lifetime.signal)
      const withWorktree = await this.update(id, ticket => ({ ...ticket, worktree })) ?? started
      if (fresh) {
        await this.deps.runtime.startDeveloper(
          withWorktree, mapping, developerSessionId, worktree.path, developerTask(withWorktree, analysis, worktree, slot),
        )
        await this.update(id, ticket => ({ ...ticket, developerSessionId }))
      } else {
        await this.deps.runtime.continueDeveloper(
          withWorktree, mapping, input.length > 0 ? input.join('\n\n') : DEV_RETRY_MESSAGE,
        )
      }
    } catch (error) {
      const code: AutopilotFailureCode = error instanceof WorktreeGovernorError ? error.code : 'session-failed'
      await this.fail(id, code, `Starting development failed: ${errorMessage(error)}`, 'developer')
    } finally {
      this.startingChildren.delete(developerSessionId)
    }
  }

  private async humanComments(ticket: TicketRecord): Promise<PlaneComment[]> {
    const client = this.deps.plane()
    if (client === undefined) return []
    try {
      const comments = await client.listComments(ticket.workspaceSlug, ticket.projectId, ticket.workItemId, this.lifetime.signal)
      const posted = new Set(ticket.agentCommentIds)
      return comments.filter(comment => !isAgentComment(comment, this.config.commentPrefix, posted) && comment.text.length > 0)
    } catch (error) {
      this.deps.logger.warn('plane-autopilot: reading the comments of %s failed: %s', ticket.key, errorMessage(error))
      return []
    }
  }

  private async runCommentPoll(): Promise<void> {
    const client = this.deps.plane()
    if (client === undefined) return
    for (const ticket of [...this.tickets.values()]) {
      if (ticket.pendingComment !== null) await this.postPendingComment(ticket.workItemId)
    }
    for (const ticket of [...this.tickets.values()]) {
      if (this.lifetime.signal.aborted) return
      if (ticket.phase !== 'blocked' || ticket.pendingComment !== null) continue
      let comments: PlaneComment[]
      try {
        comments = await client.listComments(ticket.workspaceSlug, ticket.projectId, ticket.workItemId, this.lifetime.signal)
      } catch (error) {
        if (this.stopped()) return
        this.deps.logger.warn('plane-autopilot: reading the comments of %s failed: %s', ticket.key, errorMessage(error))
        continue
      }
      const replies = newReplies(comments, ticket.lastCommentAt, this.config.commentPrefix, new Set(ticket.agentCommentIds))
      const newest = replies.at(-1)
      if (newest === undefined) continue
      await this.update(ticket.workItemId, (current) => {
        // Only a blocked work item whose questions are posted resumes on a reply.
        if (current.phase !== 'blocked' || current.pendingComment !== null) return current
        return {
          ...current,
          phase: 'queued',
          queuedAt: this.deps.now(),
          lastCommentAt: laterOf(current.lastCommentAt, newest.createdAt),
          pendingInput: [...current.pendingInput, repliesMessage(formatReplies(replies))],
        }
      })
      this.deps.logger.info('plane-autopilot: %s received %d replies on Plane', ticket.key, replies.length)
    }
    this.pump()
  }

  private async postPendingComment(id: PlaneWorkItemId): Promise<void> {
    const ticket = this.tickets.get(id)
    const client = this.deps.plane()
    const body = ticket?.pendingComment
    if (ticket === undefined || client === undefined || body === null || body === undefined || this.posting.has(id)) return
    if (this.lifetime.signal.aborted) return
    this.posting.add(id)
    try {
      const comment = await client.postComment(ticket.workspaceSlug, ticket.projectId, ticket.workItemId, body, this.lifetime.signal)
      await this.update(id, current => ({
        ...current,
        pendingComment: current.pendingComment === body ? null : current.pendingComment,
        agentCommentIds: [...current.agentCommentIds, comment.id],
        lastCommentAt: laterOf(current.lastCommentAt, comment.createdAt),
      }))
    } catch (error) {
      this.deps.logger.warn('plane-autopilot: posting a comment on %s failed; it is retried on the next comment poll: %s',
        ticket.key, errorMessage(error))
    } finally {
      this.posting.delete(id)
    }
  }

  private async fail(
    id: PlaneWorkItemId,
    code: AutopilotFailureCode,
    message: string,
    discard?: SubagentRole,
  ): Promise<void> {
    const failed = await this.update(id, ticket => !ACTIVE_PHASES.has(ticket.phase) ? ticket : {
      ...ticket,
      phase: 'failed',
      failure: { code, message },
      cancelRequested: false,
      // A start or continuation that failed may have left no usable child; a retry starts a fresh one.
      analystSessionId: discard === 'analyst' ? null : ticket.analystSessionId,
      developerSessionId: discard === 'developer' ? null : ticket.developerSessionId,
    })
    this.releaseSlot(id)
    if (failed?.phase === 'failed') {
      this.deps.logger.warn('plane-autopilot: %s failed: %s', failed.key, message)
      await this.release(failed)
    }
    this.pump()
  }

  private async writeBackState(ticket: TicketRecord, phase: keyof ProjectWriteBackStates): Promise<void> {
    const mapping = this.projects.get(ticket.projectId)
    const targetState = mapping?.writeBack[phase]
    const client = this.deps.plane()
    if (targetState === null || targetState === undefined || client === undefined || this.stopped()) return
    if (ticket.stateId === targetState) return
    try {
      await client.updateWorkItemState(ticket.workspaceSlug, ticket.projectId, ticket.workItemId, targetState, this.lifetime.signal)
      await this.update(ticket.workItemId, current => (current.stateId === targetState ? current : { ...current, stateId: targetState }))
    } catch (error) {
      if (this.stopped()) return
      this.deps.logger.warn('plane-autopilot: writing back %s state for %s failed: %s', phase, ticket.key, errorMessage(error))
    }
  }

  private async release(ticket: TicketRecord): Promise<void> {
    try {
      await this.deps.runtime.release(ticket.rootSessionId)
    } catch (error) {
      this.deps.logger.warn('plane-autopilot: closing the Session of %s failed: %s', ticket.key, errorMessage(error))
    }
  }

  /**
   * Apply one record change: validate its phase transition, publish it in memory synchronously, then persist it.
   * @param id - the work item.
   * @param change - returns the next record; returning the current record changes nothing.
   * @returns the published record, or undefined when the work item does not exist.
   */
  private async update(id: PlaneWorkItemId, change: (current: TicketRecord) => TicketRecord): Promise<TicketRecord | undefined> {
    const current = this.tickets.get(id)
    if (current === undefined) return undefined
    const next = change(current)
    if (next === current || JSON.stringify(next) === JSON.stringify(current)) return current
    if (next.phase !== current.phase) assertTransition(current.phase, next.phase)
    const stamped: TicketRecord = { ...next, updatedAt: this.deps.now() }
    this.tickets.set(id, stamped)
    await this.deps.store.putTicket(stamped)
    return stamped
  }
}
