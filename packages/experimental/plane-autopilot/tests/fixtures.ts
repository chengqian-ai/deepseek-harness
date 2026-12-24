/** In-memory Plane server, store, worktree manager, and Session runtime shared by the Plane Autopilot specs. */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { AutopilotEngine, type SubagentTurn, type TicketRuntime } from '../src/engine.ts'
import { PlaneClient } from '../src/plane-client.ts'
import type { AutopilotStore } from '../src/store.ts'
import type {
  AutopilotFailureCode, PlaneProjectId, PlaneStateId, ProjectMapping, TicketRecord, TicketWorktree,
} from '../src/types.ts'
import { WorktreeGovernorError, type DeliveryOutcome, type WorktreeManager } from '../src/worktree.ts'

export const ORIGIN = 'https://plane.test'
export const SLUG = 'acme'
export const PROJECT = brandString<PlaneProjectId>('proj-1')
export const TODO = brandString<PlaneStateId>('st-todo')
export const BACKLOG = brandString<PlaneStateId>('st-backlog')
export const IN_PROGRESS = brandString<PlaneStateId>('st-in-progress')
export const BLOCKED_STATE = brandString<PlaneStateId>('st-blocked')
export const DONE_STATE = brandString<PlaneStateId>('st-done')
export const PREFIX = '【Agent评论】：'

interface FakeItem {
  id: string
  sequence_id: number
  name: string
  description_stripped: string
  priority: string
  state: string
}

interface FakeComment {
  id: string
  comment_html: string
  created_at: string
  actor_detail: { display_name: string }
}

/** A Plane server holding one project's work items and comments. */
export class FakePlane {
  readonly items: FakeItem[] = []
  readonly comments = new Map<string, FakeComment[]>()
  readonly posted: { workItemId: string; html: string }[] = []
  readonly stateUpdates: { workItemId: string; stateId: string }[] = []
  failPosts = false
  failStateUpdates = false
  private clock = Date.parse('2026-12-23T00:00:00Z')
  private nextComment = 1

  /** Fetch implementation routing the autopilot's requests. */
  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const method = init?.method ?? 'GET'
    const projectBase = `/api/v1/workspaces/${SLUG}/projects/${PROJECT}`
    if (url.pathname === `${projectBase}/` && method === 'GET') {
      return Response.json({ id: PROJECT, name: 'Engineering', identifier: 'ENG' })
    }
    if (url.pathname === `${projectBase}/states/` && method === 'GET') {
      return Response.json({
        results: [
          { id: BACKLOG, name: 'Backlog', group: 'backlog' },
          { id: TODO, name: 'Todo', group: 'unstarted' },
          { id: IN_PROGRESS, name: 'In Progress', group: 'started' },
          { id: BLOCKED_STATE, name: 'Blocked', group: 'started' },
          { id: DONE_STATE, name: 'Done', group: 'completed' },
        ],
      })
    }
    const base = `${projectBase}/work-items/`
    if (!url.pathname.startsWith(base)) return new Response('not found', { status: 404 })
    const rest = url.pathname.slice(base.length)
    if (rest === '' && method === 'GET') {
      return Response.json({ results: this.items, next_page_results: false })
    }
    const itemMatch = /^([^/]+)\/$/.exec(rest)
    if (itemMatch !== null && method === 'PATCH') {
      if (this.failStateUpdates) return new Response('unavailable', { status: 503 })
      const workItemId = decodeURIComponent(itemMatch[1] ?? '')
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as { state: string }
      this.move(workItemId, body.state)
      this.stateUpdates.push({ workItemId, stateId: body.state })
      return Response.json({ id: workItemId, state: body.state })
    }
    const match = /^([^/]+)\/comments\/$/.exec(rest)
    if (match === null) return new Response('not found', { status: 404 })
    const workItemId = decodeURIComponent(match[1] ?? '')
    if (method === 'GET') return Response.json({ results: this.comments.get(workItemId) ?? [] })
    if (this.failPosts) return new Response('unavailable', { status: 503 })
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as { comment_html: string }
    this.posted.push({ workItemId, html: body.comment_html })
    return Response.json(this.addComment(workItemId, body.comment_html, 'Me'))
  }

  /**
   * Add a work item.
   * @param id - work item id.
   * @param state - its state id.
   * @param sequence - its sequence number.
   */
  addItem(id: string, state: string, sequence: number): void {
    this.items.push({ id, sequence_id: sequence, name: `Item ${sequence}`, description_stripped: `Describe ${sequence}`, priority: 'medium', state })
  }

  /**
   * Move a work item to another state.
   * @param id - work item id.
   * @param state - new state id.
   */
  move(id: string, state: string): void {
    const item = this.items.find(entry => entry.id === id)
    if (item !== undefined) item.state = state
  }

  /**
   * Add a comment as some author.
   * @param workItemId - work item id.
   * @param html - comment HTML.
   * @param author - author display name.
   * @returns the stored comment.
   */
  addComment(workItemId: string, html: string, author: string): FakeComment {
    this.clock += 60_000
    const comment = {
      id: `c-${this.nextComment++}`,
      comment_html: html,
      created_at: new Date(this.clock).toISOString(),
      actor_detail: { display_name: author },
    }
    this.comments.set(workItemId, [...(this.comments.get(workItemId) ?? []), comment])
    return comment
  }

  /** @returns a client bound to this server. */
  client(): PlaneClient {
    return new PlaneClient({ origin: ORIGIN, pat: 'pat', timeoutMs: 1_000, fetchImpl: this.fetch })
  }
}

/** A store keeping records in maps. */
export class MemoryStore implements AutopilotStore {
  readonly projectMap = new Map<string, ProjectMapping>()
  readonly ticketMap = new Map<string, TicketRecord>()
  projects(): ProjectMapping[] { return [...this.projectMap.values()] }
  tickets(): TicketRecord[] { return [...this.ticketMap.values()] }
  putProject(mapping: ProjectMapping): Promise<void> {
    this.projectMap.set(mapping.projectId, mapping)
    return Promise.resolve()
  }

  deleteProject(id: PlaneProjectId): Promise<void> {
    this.projectMap.delete(id)
    return Promise.resolve()
  }

  putTicket(ticket: TicketRecord): Promise<void> {
    this.ticketMap.set(ticket.workItemId, ticket)
    return Promise.resolve()
  }
}

/** A runtime recording the Session operations the engine requests. */
export class RecordingRuntime implements TicketRuntime {
  readonly started: { key: string; analyst: SessionId; task: string }[] = []
  readonly continued: { key: string; text: string }[] = []
  readonly devStarted: { key: string; developer: SessionId; worktreePath: string; task: string }[] = []
  readonly devContinued: { key: string; text: string }[] = []
  readonly released: SessionId[] = []
  failStart = false
  failDevStart = false

  startAnalyst(ticket: TicketRecord, _mapping: ProjectMapping, analyst: SessionId, task: string): Promise<void> {
    if (this.failStart) return Promise.reject(new Error('no model configured'))
    this.started.push({ key: ticket.key, analyst, task })
    return Promise.resolve()
  }

  continueAnalyst(ticket: TicketRecord, _mapping: ProjectMapping, text: string): Promise<void> {
    this.continued.push({ key: ticket.key, text })
    return Promise.resolve()
  }

  startDeveloper(
    ticket: TicketRecord,
    _mapping: ProjectMapping,
    developer: SessionId,
    worktreePath: string,
    task: string,
  ): Promise<void> {
    if (this.failDevStart) return Promise.reject(new Error('dev start failed'))
    this.devStarted.push({ key: ticket.key, developer, worktreePath, task })
    return Promise.resolve()
  }

  continueDeveloper(ticket: TicketRecord, _mapping: ProjectMapping, text: string): Promise<void> {
    this.devContinued.push({ key: ticket.key, text })
    return Promise.resolve()
  }

  release(rootSessionId: SessionId): Promise<void> {
    this.released.push(rootSessionId)
    return Promise.resolve()
  }
}

/** In-memory worktree manager recording prepare, commit/push, commit-only, and remove calls. */
export class RecordingWorktreeManager implements WorktreeManager {
  readonly prepared: { key: string; slot: number; worktree: TicketWorktree }[] = []
  readonly pushed: { key: string; branch: string; commitMessage: string }[] = []
  readonly committedOnly: { key: string; branch: string; commitMessage: string }[] = []
  readonly removed: TicketWorktree[] = []
  failPrepare: AutopilotFailureCode | null = null
  failPush: AutopilotFailureCode | null = null

  prepare(mapping: ProjectMapping, ticket: TicketRecord, slot: number): Promise<TicketWorktree> {
    if (this.failPrepare !== null) {
      return Promise.reject(new WorktreeGovernorError(this.failPrepare, `prepare failed (${this.failPrepare})`))
    }
    const branch = `plane/${ticket.key.toLowerCase()}`
    const worktree: TicketWorktree = {
      path: `${mapping.repositoryPath}/.agents/worktrees/plane-${ticket.key.toLowerCase()}`,
      branch,
      baseCommit: '1111111111111111111111111111111111111111',
    }
    this.prepared.push({ key: ticket.key, slot, worktree })
    return Promise.resolve(worktree)
  }

  commitAndPush(mapping: ProjectMapping, ticket: TicketRecord, worktree: TicketWorktree, commitMessage: string): Promise<DeliveryOutcome> {
    if (this.failPush !== null) {
      return Promise.reject(new WorktreeGovernorError(this.failPush, `push failed (${this.failPush})`))
    }
    this.pushed.push({ key: ticket.key, branch: worktree.branch, commitMessage })
    return Promise.resolve({
      commit: '2222222222222222222222222222222222222222',
      pushedRef: `${mapping.remote}/${worktree.branch}`,
    })
  }

  commitOnly(_mapping: ProjectMapping, ticket: TicketRecord, worktree: TicketWorktree, commitMessage: string): Promise<string> {
    this.committedOnly.push({ key: ticket.key, branch: worktree.branch, commitMessage })
    return Promise.resolve('3333333333333333333333333333333333333333')
  }

  remove(_mapping: ProjectMapping, worktree: TicketWorktree): Promise<void> {
    this.removed.push(worktree)
    return Promise.resolve()
  }
}

/** One engine wired to the fakes. */
export interface Harness {
  readonly plane: FakePlane
  readonly store: MemoryStore
  readonly runtime: RecordingRuntime
  readonly worktrees: RecordingWorktreeManager
  readonly engine: AutopilotEngine
  /**
   * Report an analyst turn of a work item.
   * @param workItemId - the work item.
   * @param text - the analyst's final message.
   * @param completed - whether the turn ended normally.
   */
  turn(workItemId: string, text: string, completed?: boolean): Promise<void>
  /**
   * Report a developer turn of a work item.
   * @param workItemId - the work item.
   * @param text - the developer's final message.
   * @param completed - whether the turn ended normally.
   */
  devTurn(workItemId: string, text: string, completed?: boolean): Promise<void>
  /**
   * Read a work item's record.
   * @param workItemId - the work item.
   * @returns the record.
   */
  ticket(workItemId: string): TicketRecord
}

/** Build default project mapping fields for tests. */
export function defaultMapping(overrides: Partial<ProjectMapping> = {}): ProjectMapping {
  return {
    projectId: PROJECT,
    workspaceSlug: SLUG,
    identifier: 'ENG',
    name: 'Engineering',
    enabled: true,
    repositoryPath: '/repo',
    triggerStateIds: [TODO],
    writeBack: { analyzing: null, blocked: null, developing: null, done: null },
    baseBranch: 'main',
    remote: 'origin',
    branchTemplate: 'plane/{key}',
    serialDevelopment: false,
    setupCommand: null,
    baselineTaken: true,
    baselineWorkItemIds: [],
    ...overrides,
  }
}

/**
 * Build an engine with one enabled project mapping over a fake Plane server.
 * @param options - slot count, push policy, serial development flag, and optional prepared store.
 * @returns the harness.
 */
export async function harness(options: {
  maxActiveTickets?: number
  pushOnTestFailure?: boolean
  serialDevelopment?: boolean
  writeBack?: ProjectMapping['writeBack']
  store?: MemoryStore
} = {}): Promise<Harness> {
  const plane = new FakePlane()
  const store = options.store ?? new MemoryStore()
  if (options.store === undefined) {
    await store.putProject(defaultMapping({
      serialDevelopment: options.serialDevelopment ?? false,
      ...(options.writeBack === undefined ? {} : { writeBack: options.writeBack }),
    }))
  }
  const runtime = new RecordingRuntime()
  const worktrees = new RecordingWorktreeManager()
  let now = 1_000
  const engine = new AutopilotEngine({
    store, runtime, worktrees, plane: () => plane.client(), now: () => (now += 1),
    logger: { info: () => {}, warn: () => {} },
  }, {
    maxActiveTickets: options.maxActiveTickets ?? 3,
    commentPrefix: PREFIX,
    pushOnTestFailure: options.pushOnTestFailure ?? false,
  })
  await engine.start()
  const ticket = (workItemId: string): TicketRecord => {
    const record = engine.listTickets().find(entry => entry.workItemId === workItemId)
    if (record === undefined) throw new Error(`no record for ${workItemId}`)
    return record
  }
  return {
    plane, store, runtime, worktrees, engine, ticket,
    turn: (workItemId, text, completed = true) => {
      const analyst = ticket(workItemId).analystSessionId
      if (analyst === null) throw new Error(`${workItemId} has no analyst`)
      const turn: SubagentTurn = { role: 'analyst', sessionId: analyst, text, completed, reason: completed ? 'completed' : 'error' }
      return engine.handleSubagentTurn(turn)
    },
    devTurn: (workItemId, text, completed = true) => {
      const developer = ticket(workItemId).developerSessionId
      if (developer === null) throw new Error(`${workItemId} has no developer`)
      const turn: SubagentTurn = { role: 'developer', sessionId: developer, text, completed, reason: completed ? 'completed' : 'error' }
      return engine.handleSubagentTurn(turn)
    },
  }
}

/**
 * Wrap an analyst verdict object in the `autopilot-result` block.
 * @param value - the verdict object.
 * @returns an analyst message ending with the block.
 */
export function verdict(value: object): string {
  return `Analysis done.\n\n\`\`\`autopilot-result\n${JSON.stringify(value)}\n\`\`\``
}

/**
 * Wrap a developer result object in the `autopilot-dev-result` block.
 * @param value - the development result object.
 * @returns a developer message ending with the block.
 */
export function devVerdict(value: object): string {
  return `Development done.\n\n\`\`\`autopilot-dev-result\n${JSON.stringify(value)}\n\`\`\``
}

/** Let fire-and-forget engine work settle. */
export async function settle(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await new Promise(resolve => setImmediate(resolve))
}
