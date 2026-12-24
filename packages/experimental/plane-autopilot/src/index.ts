/**
 * Host entry of Plane Autopilot: polls mapped Plane projects, analyzes work items that enter a trigger state in their
 * own root Session through an analyst subagent, posts blocking questions as Plane comments, continues on replies, and
 * develops clear work items in isolated Git worktrees before committing and pushing. Routes under
 * `/api/plane-autopilot/` read state, edit project mappings, trigger polls, retry failures, and clean up worktrees.
 */
import { stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-authentication-plane'
import type {} from '@deepseek-ai/dsh-storage-domain'
import { escapeHtml, isAgentComment } from './comments.ts'
import { AutopilotEngine, type ProjectMappingInput } from './engine.ts'
import { PlaneApiError, PlaneClient } from './plane-client.ts'
import { CordisTicketRuntime } from './runtime.ts'
import { domainStore, planeAutopilotDomain } from './store.ts'
import type {
  AutopilotErrorResponse, AutopilotRouteErrorCode, AutopilotStateResponse, PlaneStateId, PlaneWorkItemId,
  PostTicketCommentResponse, TicketCommentItem, TicketDetailResponse,
} from './types.ts'
import { WorktreeGovernor, WorktreeGovernorError } from './worktree.ts'

export type * from './types.ts'
export { PlaneApiError, PlaneClient, type PlaneComment, type PlaneProject, type PlaneState, type PlaneWorkItem } from './plane-client.ts'
export { DEV_RESULT_FENCE, parseAnalysisResult, parseDevelopmentResult, RESULT_FENCE } from './result.ts'
export {
  classifyPushFailure, copyWorktreeIncludes, formatCommitMessage, parseWorktreeInclude, renderBranchName,
  WorktreeGovernor, WorktreeGovernorError, worktreeDirName,
} from './worktree.ts'

/** Stable Cordis plugin name. */
export const name = 'plane-autopilot'

/** Required services. `sessionTitle` is optional and read with `ctx.get`. */
export const inject = [
  'connection', 'planeAuth', 'storageDomain', 'agents', 'subagents', 'agentPresets', 'agentDefaultModel',
  'permissionPresets', 'sessionPersistence',
]

/** Route prefix of the plugin. */
export const API_PREFIX = '/api/plane-autopilot'

/** Plugin configuration. */
export interface Config {
  /** Interval between work item polls in milliseconds. */
  pollIntervalMs: number
  /** Interval between comment polls of blocked work items in milliseconds. */
  commentPollIntervalMs: number
  /** Timeout of one Plane request in milliseconds. */
  requestTimeoutMs: number
  /** Maximum number of work items analyzed or developed at once. */
  maxActiveTickets: number
  /** Agent preset of work item Sessions; empty selects the registry default. */
  agentPreset: string
  /** Permission preset recorded on each work item Session. */
  permissionPreset: string
  /** Name of the continuable subagent provider that runs analysts and developers. */
  subagentProvider: string
  /** Text every comment the plugin posts starts with; comments starting with it are never treated as replies. */
  commentPrefix: string
  /** Timeout for one Git command (fetch, worktree add/remove, commit, push) in milliseconds. */
  gitTimeoutMs: number
  /** Timeout for a project's optional `setupCommand` in milliseconds. */
  setupTimeoutMs: number
  /** Whether to push the branch even when the developer reports incomplete work or failing tests. */
  pushOnTestFailure: boolean
  /** Git trailers appended to every commit message; supports `{key}` and `{url}`. */
  commitTrailers: string[]
}

/** Validate the plugin configuration. */
export const Config: Schema<Partial<Config>, Config> = Schema.object({
  pollIntervalMs: Schema.natural().min(10_000).default(60_000),
  commentPollIntervalMs: Schema.natural().min(5_000).default(30_000),
  requestTimeoutMs: Schema.natural().min(500).max(120_000).default(15_000),
  maxActiveTickets: Schema.natural().min(1).default(3),
  agentPreset: Schema.string().default(''),
  permissionPreset: Schema.string().default('danger-full-access'),
  subagentProvider: Schema.string().default('spawn'),
  commentPrefix: Schema.string().min(1).default('【Agent评论】：'),
  gitTimeoutMs: Schema.natural().min(5_000).max(600_000).default(60_000),
  setupTimeoutMs: Schema.natural().min(5_000).max(1_800_000).default(300_000),
  pushOnTestFailure: Schema.boolean().default(false),
  commitTrailers: Schema.array(Schema.string()).default([
    'Plane-Work-Item: {key}',
    'Generated-by: DSH Plane Autopilot',
  ]),
})

const optionalStateId = z.string().trim().min(1).nullable().default(null)
const writeBackInputSchema = z.object({
  analyzing: optionalStateId,
  blocked: optionalStateId,
  developing: optionalStateId,
  done: optionalStateId,
}).default({ analyzing: null, blocked: null, developing: null, done: null })

const mappingInputSchema = z.object({
  workspaceSlug: z.string().trim().min(1),
  projectId: z.string().trim().min(1),
  enabled: z.boolean(),
  repositoryPath: z.string().trim().min(1),
  triggerStateIds: z.array(z.string().trim().min(1)).min(1),
  writeBack: writeBackInputSchema,
  baseBranch: z.string().trim().min(1).default('main'),
  remote: z.string().trim().min(1).default('origin'),
  branchTemplate: z.string().trim().min(1).default('plane/{key}'),
  serialDevelopment: z.boolean().default(false),
  setupCommand: z.string().trim().min(1).nullable().default(null),
})
const projectsBodySchema = z.object({ projects: z.array(mappingInputSchema) })
const workItemBodySchema = z.object({ workItemId: z.string().trim().min(1) })
const postCommentBodySchema = z.object({
  workItemId: z.string().trim().min(1),
  text: z.string().trim().min(1),
})

class RouteError extends Error {
  constructor(readonly status: number, readonly code: AutopilotRouteErrorCode, message: string) {
    super(message)
  }
}

function json(
  status: number,
  body: AutopilotStateResponse | TicketDetailResponse | PostTicketCommentResponse | AutopilotErrorResponse | Record<string, unknown>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

async function readJson<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  let body: unknown
  try {
    body = await request.json()
  } catch (error) {
    throw new RouteError(400, 'planeAutopilot/invalid-request', `The request body is not JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new RouteError(400, 'planeAutopilot/invalid-request',
      `Invalid request${issue === undefined ? '' : ` at ${issue.path.join('.')}: ${issue.message}`}`)
  }
  return parsed.data
}

function planeFailure(error: unknown, subject: string): RouteError {
  if (error instanceof PlaneApiError) {
    return error.code === 'not-found'
      ? new RouteError(400, 'planeAutopilot/invalid-mapping', `${subject} was not found on Plane`)
      : new RouteError(502, 'planeAutopilot/plane-failed', `${subject}: ${error.message}`)
  }
  throw error
}

/**
 * Check that a path is an absolute Git repository root on this machine.
 * @param path - the configured repository path.
 * @throws RouteError naming the problem.
 */
async function assertRepository(path: string): Promise<void> {
  if (!isAbsolute(path)) throw new RouteError(400, 'planeAutopilot/invalid-mapping', `Repository path ${path} is not absolute`)
  try {
    if (!(await stat(path)).isDirectory()) throw new RouteError(400, 'planeAutopilot/invalid-mapping', `Repository path ${path} is not a directory`)
    await stat(join(path, '.git'))
  } catch (error) {
    if (error instanceof RouteError) throw error
    throw new RouteError(400, 'planeAutopilot/invalid-mapping', `Repository path ${path} is not a Git repository root`)
  }
}

/**
 * Open the storage domain, start the engine, mount the routes, and start polling.
 * @param ctx - Host plugin context.
 * @param config - validated {@link Config}.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const resolved = Config(config)
  const domain = await ctx.storageDomain.open(planeAutopilotDomain)
  ctx.effect(() => () => domain.close(), 'plane-autopilot: storage domain')

  const plane = (): PlaneClient | undefined => {
    const binding = ctx.planeAuth.getBinding()
    return binding === undefined
      ? undefined
      : new PlaneClient({ origin: binding.origin, pat: binding.pat, timeoutMs: resolved.requestTimeoutMs })
  }
  const hooks: { engine?: AutopilotEngine } = {}
  const runtime = new CordisTicketRuntime(ctx, {
    agentPreset: resolved.agentPreset.length > 0 ? resolved.agentPreset : undefined,
    permissionPreset: resolved.permissionPreset,
    subagentProvider: resolved.subagentProvider,
    roleOf: sessionId => hooks.engine?.roleOf(sessionId),
    onTurn: (turn) => { void hooks.engine?.handleSubagentTurn(turn) },
  })
  ctx.effect(() => () => runtime.dispose(), 'plane-autopilot: runtime')
  const worktrees = new WorktreeGovernor({
    gitTimeoutMs: resolved.gitTimeoutMs,
    setupTimeoutMs: resolved.setupTimeoutMs,
    commitTrailers: resolved.commitTrailers,
  })
  const current = new AutopilotEngine({
    store: domainStore(domain),
    runtime,
    worktrees,
    plane,
    now: Date.now,
    logger: ctx.logger,
  }, {
    maxActiveTickets: resolved.maxActiveTickets,
    commentPrefix: resolved.commentPrefix,
    pushOnTestFailure: resolved.pushOnTestFailure,
  })
  hooks.engine = current
  ctx.effect(() => () => { current.dispose() }, 'plane-autopilot: engine')
  await current.start()

  const route = (path: string, methods: ('GET' | 'POST')[], handle: (request: Request) => Promise<Response>): void => {
    ctx.effect(() => ctx.connection.fetch.register({
      path: `${API_PREFIX}${path}`,
      methods,
      requestBody: 'buffered',
      async fetch(request) {
        try {
          return await handle(request)
        } catch (error) {
          if (error instanceof RouteError) return json(error.status, { ok: false, code: error.code, message: error.message })
          if (error instanceof WorktreeGovernorError) {
            return json(500, { ok: false, code: 'planeAutopilot/git-failed', message: error.message })
          }
          throw error
        }
      },
    }), `plane-autopilot: ${path} route`)
  }
  const stateBody = (): AutopilotStateResponse => ({
    ok: true, status: current.status(), projects: current.listProjects(), tickets: current.listTickets(),
  })
  const client = (): PlaneClient => {
    const value = plane()
    if (value === undefined) throw new RouteError(400, 'planeAutopilot/not-connected', 'Plane is not connected on this Host.')
    return value
  }

  route('/state', ['GET'], () => Promise.resolve(json(200, stateBody())))

  route('/ticket-detail', ['GET'], async (request) => {
    const url = new URL(request.url, 'http://dsh.invalid')
    const rawId = url.searchParams.get('workItemId')?.trim() ?? ''
    if (rawId.length === 0) {
      throw new RouteError(400, 'planeAutopilot/invalid-request', 'workItemId is required')
    }
    const ticket = current.getTicket(brandString<PlaneWorkItemId>(rawId))
    if (ticket === undefined) {
      throw new RouteError(404, 'planeAutopilot/not-found', `Work item ${rawId} was not found`)
    }
    const activeClient = plane()
    if (activeClient === undefined) {
      const body: TicketDetailResponse = {
        ok: true,
        comments: [],
        commentsError: 'Plane is not connected on this Host.',
        commentPrefix: resolved.commentPrefix,
      }
      return json(200, body)
    }
    try {
      const postedIds = new Set(ticket.agentCommentIds)
      const rawComments = await activeClient.listComments(
        ticket.workspaceSlug, ticket.projectId, ticket.workItemId, request.signal,
      )
      const comments: TicketCommentItem[] = rawComments.map(comment => ({
        id: comment.id,
        text: comment.text,
        createdAt: comment.createdAt,
        author: comment.author,
        isAgent: isAgentComment(comment, resolved.commentPrefix, postedIds),
      }))
      const body: TicketDetailResponse = {
        ok: true,
        comments,
        commentsError: null,
        commentPrefix: resolved.commentPrefix,
      }
      return json(200, body)
    } catch (error) {
      const body: TicketDetailResponse = {
        ok: true,
        comments: [],
        commentsError: error instanceof Error ? error.message : String(error),
        commentPrefix: resolved.commentPrefix,
      }
      return json(200, body)
    }
  })

  route('/plane-catalog', ['GET'], async (request) => {
    const plane = client()
    const slugHint = ctx.planeAuth.getStatus().workspaceSlug ?? undefined
    try {
      const workspaces = await plane.listCatalog(slugHint, request.signal)
      return json(200, { ok: true, workspaces })
    } catch (error) {
      throw planeFailure(error, 'Plane project catalog')
    }
  })

  route('/plane-project', ['GET'], async (request) => {
    const url = new URL(request.url, 'http://dsh.invalid')
    const slug = url.searchParams.get('workspaceSlug')?.trim() ?? ''
    const projectId = url.searchParams.get('projectId')?.trim() ?? ''
    if (slug.length === 0 || projectId.length === 0) {
      throw new RouteError(400, 'planeAutopilot/invalid-request', 'workspaceSlug and projectId are required')
    }
    const plane = client()
    try {
      const project = await plane.getProject(slug, projectId, request.signal)
      const states = await plane.listStates(slug, project.id, request.signal)
      return json(200, { ok: true, project, states })
    } catch (error) {
      throw planeFailure(error, `Project ${projectId}`)
    }
  })

  route('/projects', ['POST'], async (request) => {
    const body = await readJson(request, projectsBodySchema)
    const seen = new Set<string>()
    const plane = client()
    const mappings: ProjectMappingInput[] = []
    for (const input of body.projects) {
      await assertRepository(input.repositoryPath)
      let project
      let states
      try {
        project = await plane.getProject(input.workspaceSlug, input.projectId, request.signal)
        states = await plane.listStates(input.workspaceSlug, project.id, request.signal)
      } catch (error) {
        throw planeFailure(error, `Project ${input.projectId}`)
      }
      if (seen.has(project.id)) throw new RouteError(400, 'planeAutopilot/invalid-mapping', `Project ${project.name} is listed twice`)
      seen.add(project.id)
      const known = new Set<string>(states.map(state => state.id))
      const writeBackIds = [
        input.writeBack.analyzing,
        input.writeBack.blocked,
        input.writeBack.developing,
        input.writeBack.done,
      ].filter((id): id is string => id !== null)
      const unknown = [...new Set([...input.triggerStateIds, ...writeBackIds])].filter(id => !known.has(id))
      if (unknown.length > 0) {
        throw new RouteError(400, 'planeAutopilot/invalid-mapping', `Project ${project.name} has no state ${unknown.join(', ')}`)
      }
      const brandState = (id: string | null): PlaneStateId | null => (id === null ? null : brandString<PlaneStateId>(id))
      mappings.push({
        projectId: project.id,
        workspaceSlug: input.workspaceSlug,
        identifier: project.identifier,
        name: project.name,
        enabled: input.enabled,
        repositoryPath: input.repositoryPath,
        triggerStateIds: [...new Set(input.triggerStateIds)].map(id => brandString<PlaneStateId>(id)),
        writeBack: {
          analyzing: brandState(input.writeBack.analyzing),
          blocked: brandState(input.writeBack.blocked),
          developing: brandState(input.writeBack.developing),
          done: brandState(input.writeBack.done),
        },
        baseBranch: input.baseBranch,
        remote: input.remote,
        branchTemplate: input.branchTemplate,
        serialDevelopment: input.serialDevelopment,
        setupCommand: input.setupCommand,
      })
    }
    await current.replaceProjects(mappings)
    return json(200, stateBody())
  })

  route('/poll', ['POST'], async () => {
    client()
    await current.pollWorkItems()
    await current.pollComments()
    return json(200, stateBody())
  })

  route('/retry', ['POST'], async (request) => {
    const body = await readJson(request, workItemBodySchema)
    const retried = await current.retry(brandString<PlaneWorkItemId>(body.workItemId))
    if (retried === undefined) throw new RouteError(409, 'planeAutopilot/conflict', `Work item ${body.workItemId} is not failed`)
    return json(200, stateBody())
  })

  route('/cleanup-worktree', ['POST'], async (request) => {
    const body = await readJson(request, workItemBodySchema)
    const cleaned = await current.cleanupWorktree(brandString<PlaneWorkItemId>(body.workItemId))
    if (cleaned === undefined) {
      throw new RouteError(409, 'planeAutopilot/conflict', `Work item ${body.workItemId} has no removable worktree or is active`)
    }
    return json(200, stateBody())
  })

  route('/comment', ['POST'], async (request) => {
    const body = await readJson(request, postCommentBodySchema)
    const ticket = current.getTicket(brandString<PlaneWorkItemId>(body.workItemId))
    if (ticket === undefined) {
      throw new RouteError(404, 'planeAutopilot/not-found', `Work item ${body.workItemId} was not found`)
    }
    const activeClient = client()
    const paragraphs = body.text
      .split(/\r?\n/)
      .map(line => `<p>${escapeHtml(line)}</p>`)
      .join('')
    try {
      const created = await activeClient.postComment(
        ticket.workspaceSlug, ticket.projectId, ticket.workItemId, paragraphs, request.signal,
      )
      if (ticket.phase === 'blocked') {
        void current.pollComments().catch((error: unknown) => {
          ctx.logger.warn('plane-autopilot: comment poll after human reply failed: %s', error instanceof Error ? error.message : String(error))
        })
      }
      const responseBody: PostTicketCommentResponse = {
        ok: true,
        comment: {
          id: created.id,
          text: created.text,
          createdAt: created.createdAt,
          author: created.author,
          isAgent: false,
        },
      }
      return json(200, responseBody)
    } catch (error) {
      throw planeFailure(error, `Comment on ${ticket.key}`)
    }
  })

  const every = (intervalMs: number, run: () => Promise<void>, label: string): void => {
    ctx.effect(() => {
      const tick = (): void => {
        run().catch((error: unknown) => {
          ctx.logger.warn('plane-autopilot: %s failed: %s', label, error instanceof Error ? error.message : String(error))
        })
      }
      const timer = setInterval(tick, intervalMs)
      tick()
      return () => { clearInterval(timer) }
    }, `plane-autopilot: ${label} timer`)
  }
  every(resolved.pollIntervalMs, () => current.pollWorkItems(), 'work item poll')
  every(resolved.commentPollIntervalMs, () => current.pollComments(), 'comment poll')
}
