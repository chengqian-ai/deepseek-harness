/**
 * Real Cordis + real Git integration tests for Plane Autopilot:
 * 1. Authenticated `/api/plane-autopilot/*` routes with real validation and error codes.
 * 2. Full end-to-end flow over real `AgentLoop`, `SubagentService` (`spawn`), JSONL persistence, `DomainFacility`,
 *    and real `WorktreeGovernor` against a real local bare Git remote:
 *    blocked -> Plane comment -> Plane reply -> clear -> worktree creation + `.worktreeinclude` + `setupCommand`
 *    -> developer subagent edits worktree -> Host commit (with developer identity & trailers) + push -> cleanup.
 * 3. Session isolation: autopilot root Sessions (`origin: 'side'`) and analyst/developer subagents (`origin: 'subagent'`)
 *    stay out of `ApiSessionList.search()` and `ui-workspace` sidebar/ungrouped/flat trees.
 * 4. Sibling-unique child naming on retry (regression test for `DUPLICATE_AGENT_NAME`).
 */
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LlmRuntime, { createUserMessage, LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { SessionQueryEngine, type SessionSearchRequest } from '@deepseek-ai/dsh-session-query'
import SessionStore from '@deepseek-ai/dsh-session-store'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import SubagentService from '@deepseek-ai/dsh-subagent'
import * as SubagentSpawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import WorkingDirectoryService from '@deepseek-ai/dsh-working-directory'
import { ApiSessionList } from '../../../api/session-controller/src/list.ts'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import * as PlaneAutopilot from '../src/index.ts'
import type { AutopilotErrorResponse, AutopilotStateResponse } from '../src/types.ts'
import {
  BACKLOG, BLOCKED_STATE, devVerdict, DONE_STATE, FakePlane, IN_PROGRESS, ORIGIN, PREFIX, PROJECT, SLUG, TODO,
  verdict,
} from './fixtures.ts'

const execFileAsync = promisify(execFile)

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout.trim()
}

/** Scripted LLM adapter serving a queue of responses (with optional side-effect hooks before yielding). */
class ScriptedModel extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  private readonly steps: { text: string; onRun?: () => Promise<void> }[] = []

  enqueue(...items: (string | { text: string; onRun?: () => Promise<void> })[]): void {
    for (const item of items) {
      this.steps.push(typeof item === 'string' ? { text: item } : item)
    }
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const step = this.steps.shift() ?? { text: 'no scripted reply' }
    if (step.onRun !== undefined) await step.onRun()
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: step.text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: step.text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/** Minimal `SessionQueryEngine` backend that returns a canned hit for every stored session. */
class TestSessionQuery extends SessionQueryEngine {
  override async searchSessions(request: SessionSearchRequest, exec?: { signal?: AbortSignal }) {
    const records = await this.listSessions(exec?.signal)
    return {
      items: records.map(record => ({
        ...record,
        bestMatch: {
          sessionId: record.header.id,
          seq: SessionSeq(0),
          type: 'user/message' as const,
          surface: 'current' as const,
          snippet: request.query,
          time: record.header.createdAt,
        },
        score: 1,
      })),
    }
  }

  override searchEvents(): Promise<never> {
    return Promise.reject(new Error('event search unused'))
  }
}

interface BootedPlugin {
  readonly ctx: Context
  readonly plane: FakePlane
  readonly model: ScriptedModel
  readonly repoDir: string
  readonly bareDir: string
  readonly setConnected: (connected: boolean) => void
  request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; body: unknown }>
  close(): Promise<void>
}

const tempRoots: string[] = []
const openContexts: BootedPlugin[] = []

afterEach(async () => {
  vi.unstubAllGlobals()
  for (const entry of openContexts.splice(0)) await entry.close()
})

afterAll(async () => {
  await Promise.all(tempRoots.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function waitFor<T>(check: () => Promise<T | undefined> | T | undefined, timeoutMs = 8_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await check()
    if (value !== undefined) return value
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  throw new Error('timed out waiting for condition')
}

async function initGitRepoPair(root: string): Promise<{ repoDir: string; bareDir: string }> {
  const bareDir = join(root, 'remote.git')
  const repoDir = join(root, 'repo')
  await mkdir(bareDir, { recursive: true })
  await mkdir(repoDir, { recursive: true })
  await git(bareDir, 'init', '--bare', '-b', 'main')
  await git(repoDir, 'init', '-b', 'main')
  await git(repoDir, 'config', 'user.name', 'Dev User')
  await git(repoDir, 'config', 'user.email', 'dev@example.com')
  await git(repoDir, 'config', 'commit.gpgsign', 'false')
  await writeFile(join(repoDir, 'README.md'), '# Demo\n', 'utf8')
  await writeFile(join(repoDir, '.gitignore'), '.env.local\nsetup-slot.txt\n', 'utf8')
  await writeFile(join(repoDir, '.worktreeinclude'), '.env.local\n', 'utf8')
  await writeFile(join(repoDir, '.env.local'), 'API_URL=http://localhost:4000\n', 'utf8')
  await git(repoDir, 'add', 'README.md', '.gitignore', '.worktreeinclude')
  await git(repoDir, 'commit', '-m', 'chore: init')
  await git(repoDir, 'remote', 'add', 'origin', bareDir)
  await git(repoDir, 'push', '-u', 'origin', 'main')
  return { repoDir, bareDir }
}

async function bootPlugin(): Promise<BootedPlugin> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-plane-autopilot-'))
  tempRoots.push(root)
  const { repoDir, bareDir } = await initGitRepoPair(root)

  const plane = new FakePlane()
  vi.stubGlobal('fetch', plane.fetch)

  const ctx = new Context()
  ctx.baseUrl = `${pathToFileURL(root).href}/`
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(LocalFileSystem)
  await ctx.plugin(WorkingDirectoryService)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(JsonlSessionPersistence, { root: join(root, 'sessions'), compression: 'none' })
  await ctx.plugin(AgentLoop, {})
  const permissionPresets = new Map<SessionId, string>()
  ctx.provide('permissionPresets', {
    set: (session: { id: SessionId }, preset: string) => { permissionPresets.set(session.id, preset) },
    current: (session: { id: SessionId }) => permissionPresets.get(session.id),
  } as never)
  await ctx.plugin(TestSessionQuery)
  await ctx.plugin(SubagentService)
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)

  const model = new ScriptedModel()
  ctx.llm.registerAdapter(['mock'], model)
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'mock', model: 'mock' }),
  } as never)
  ctx.provide('agentPresets', {
    resolve: () => Promise.resolve({ id: 'default' }),
    mount: () => Promise.resolve({ id: 'default' }),
    composedPreset: () => undefined,
    composeFrom: () => Promise.resolve(),
  } as never)
  const titles = new Map<SessionId, string>()
  ctx.provide('sessionTitle', {
    rename: (session: { id: SessionId }, title: string) => { titles.set(session.id, title) },
  } as never)

  let connected = true
  ctx.provide('planeAuth', {
    getBinding: () => (connected
      ? { version: 1, origin: ORIGIN, pat: 'test-pat', profile: { id: 'u-1', email: 'me@test', displayName: 'Me', avatarUrl: null }, updatedAt: 1 }
      : undefined),
  } as never)

  const routes = new Map<string, ConnectionFetchRoute>()
  ctx.provide('connection', {
    fetch: {
      register: (route: ConnectionFetchRoute) => {
        routes.set(route.path, route)
        return () => { routes.delete(route.path) }
      },
    },
  } as never)

  await ctx.plugin(PlaneAutopilot, {
    pollIntervalMs: 600_000,
    commentPollIntervalMs: 600_000,
    requestTimeoutMs: 5_000,
    maxActiveTickets: 2,
    agentPreset: '',
    permissionPreset: 'danger-full-access',
    subagentProvider: 'spawn',
    commentPrefix: PREFIX,
    gitTimeoutMs: 30_000,
    setupTimeoutMs: 30_000,
    pushOnTestFailure: false,
    commitTrailers: ['Plane-Work-Item: {key}', 'Generated-by: DSH Plane Autopilot'],
  })

  const booted: BootedPlugin = {
    ctx,
    plane,
    model,
    repoDir,
    bareDir,
    setConnected(next: boolean) { connected = next },
    async request(method, path, body) {
      const url = new URL(path, 'http://dsh.invalid')
      const route = routes.get(url.pathname)
      if (route === undefined) throw new Error(`route not registered: ${url.pathname}`)
      const init: RequestInit = body === undefined
        ? { method }
        : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      const response = await route.fetch(new Request(url.toString(), init))
      return { status: response.status, body: await response.json() }
    },
    async close() {
      await ctx.fiber.dispose()
    },
  }
  openContexts.push(booted)
  return booted
}

describe('plane-autopilot real Cordis + Git integration', () => {
  it('validates project mappings and route inputs with stable error codes', async () => {
    const app = await bootPlugin()

    const initial = await app.request('GET', '/api/plane-autopilot/state')
    expect(initial.status).toBe(200)
    expect((initial.body as AutopilotStateResponse).status.connected).toBe(true)

    const missingParams = await app.request('GET', '/api/plane-autopilot/plane-project?workspaceSlug=acme')
    expect(missingParams.status).toBe(400)
    expect((missingParams.body as AutopilotErrorResponse).code).toBe('planeAutopilot/invalid-request')

    const projectMeta = await app.request('GET', `/api/plane-autopilot/plane-project?workspaceSlug=${SLUG}&projectId=${PROJECT}`)
    expect(projectMeta.status).toBe(200)
    expect((projectMeta.body as { states: { id: string }[] }).states.map(s => s.id))
      .toEqual([BACKLOG, TODO, IN_PROGRESS, BLOCKED_STATE, DONE_STATE])

    const relativeRepo = await app.request('POST', '/api/plane-autopilot/projects', {
      projects: [{ workspaceSlug: SLUG, projectId: PROJECT, enabled: true, repositoryPath: 'relative/repo', triggerStateIds: [TODO] }],
    })
    expect(relativeRepo.status).toBe(400)
    expect((relativeRepo.body as AutopilotErrorResponse).code).toBe('planeAutopilot/invalid-mapping')

    const unknownState = await app.request('POST', '/api/plane-autopilot/projects', {
      projects: [{ workspaceSlug: SLUG, projectId: PROJECT, enabled: true, repositoryPath: app.repoDir, triggerStateIds: ['st-nope'] }],
    })
    expect(unknownState.status).toBe(400)
    expect((unknownState.body as AutopilotErrorResponse).code).toBe('planeAutopilot/invalid-mapping')

    const unknownWriteBack = await app.request('POST', '/api/plane-autopilot/projects', {
      projects: [{
        workspaceSlug: SLUG,
        projectId: PROJECT,
        enabled: true,
        repositoryPath: app.repoDir,
        triggerStateIds: [TODO],
        writeBack: { analyzing: null, blocked: 'st-nope', developing: null, done: null },
      }],
    })
    expect(unknownWriteBack.status).toBe(400)
    expect((unknownWriteBack.body as AutopilotErrorResponse).code).toBe('planeAutopilot/invalid-mapping')

    const retryConflict = await app.request('POST', '/api/plane-autopilot/retry', { workItemId: 'missing' })
    expect(retryConflict.status).toBe(409)
    expect((retryConflict.body as AutopilotErrorResponse).code).toBe('planeAutopilot/conflict')

    const cleanupConflict = await app.request('POST', '/api/plane-autopilot/cleanup-worktree', { workItemId: 'missing' })
    expect(cleanupConflict.status).toBe(409)
    expect((cleanupConflict.body as AutopilotErrorResponse).code).toBe('planeAutopilot/conflict')

    app.setConnected(false)
    const disconnected = await app.request('POST', '/api/plane-autopilot/poll')
    expect(disconnected.status).toBe(400)
    expect((disconnected.body as AutopilotErrorResponse).code).toBe('planeAutopilot/not-connected')
  })

  it('runs blocked -> Plane reply -> clear -> worktree dev -> commit/push -> cleanup and keeps Sessions isolated', async () => {
    const app = await bootPlugin()
    app.ctx.provide('attachments', {
      imageLimits: {
        maxImageBytes: 1024, maxImagesPerMessage: 1, maxMessageImageBytes: 1024,
        maxImagePixels: 1024, maxImageDimension: 64, mediaTypes: ['image/png'],
      },
    } as never)
    const apiList = new ApiSessionList(app.ctx, 16)
    await apiList.initialize()

    // Create a normal workspace Session alongside the autopilot Sessions to contrast visibility.
    const normalId = SessionId('normal-workspace-session')
    const normalHandle = await app.ctx.agents.create({
      sessionId: normalId,
      meta: { cwd: app.repoDir },
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    normalHandle.agent.session.append('turn/start', { turn: 1 })
    normalHandle.agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'needle' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })

    // Save mapping with writeBack states and setupCommand that records DSH_WORKTREE_SLOT and PLANE_WORK_ITEM_KEY.
    const saved = await app.request('POST', '/api/plane-autopilot/projects', {
      projects: [{
        workspaceSlug: SLUG,
        projectId: PROJECT,
        enabled: true,
        repositoryPath: app.repoDir,
        triggerStateIds: [TODO],
        writeBack: { analyzing: IN_PROGRESS, blocked: BLOCKED_STATE, developing: IN_PROGRESS, done: DONE_STATE },
        setupCommand: 'printf "%s:%s" "$DSH_WORKTREE_SLOT" "$PLANE_WORK_ITEM_KEY" > setup-slot.txt',
      }],
    })
    expect(saved.status).toBe(200)
    await app.request('POST', '/api/plane-autopilot/poll')

    const expectedWorktreePath = join(app.repoDir, '.agents', 'worktrees', 'plane-eng-42')
    app.model.enqueue(
      verdict({
        verdict: 'blocked',
        summary: 'Need format choice',
        questions: [{ question: 'CSV or JSON?', reason: 'Determines serializer' }],
      }),
      verdict({
        verdict: 'clear',
        summary: 'Implement CSV export',
        plan: ['Add CSV serializer'],
        acceptance: ['Exports valid CSV'],
      }),
      {
        text: devVerdict({
          status: 'completed',
          summary: 'Added csv.ts serializer',
          testsRun: ['pnpm test'],
          testsPassed: true,
          commitMessage: 'feat(export): add CSV serializer',
        }),
        onRun: async () => {
          // Verify `.worktreeinclude` copied `.env.local` and `setupCommand` received slot + key.
          expect(await readFile(join(expectedWorktreePath, '.env.local'), 'utf8')).toBe('API_URL=http://localhost:4000\n')
          expect(await readFile(join(expectedWorktreePath, 'setup-slot.txt'), 'utf8')).toBe('1:ENG-42')
          await writeFile(join(expectedWorktreePath, 'csv.ts'), 'export const format = "csv"\n', 'utf8')
        },
      },
    )
    app.plane.addItem('wi-real', TODO, 42)
    await app.request('POST', '/api/plane-autopilot/poll')

    const blocked = await waitFor(async () => {
      const state = (await app.request('GET', '/api/plane-autopilot/state')).body as AutopilotStateResponse
      const ticket = state.tickets.find(t => t.workItemId === 'wi-real')
      return ticket?.phase === 'blocked' && ticket.pendingComment === null ? ticket : undefined
    })
    expect(blocked.key).toBe('ENG-42')
    expect(blocked.analystSessionId).not.toBeNull()
    expect(app.plane.posted).toHaveLength(1)
    expect(app.plane.posted[0]?.html).toContain(`${PREFIX}Need format choice`)
    expect(app.plane.stateUpdates).toEqual([
      { workItemId: 'wi-real', stateId: IN_PROGRESS },
      { workItemId: 'wi-real', stateId: BLOCKED_STATE },
    ])

    // Polling while Plane holds the non-trigger BLOCKED_STATE must not cancel the work item.
    await app.request('POST', '/api/plane-autopilot/poll')
    const afterBlockedPoll = ((await app.request('GET', '/api/plane-autopilot/state')).body as AutopilotStateResponse)
      .tickets.find(t => t.workItemId === 'wi-real')
    expect(afterBlockedPoll?.phase).toBe('blocked')

    // Verify isolation of both root Session and analyst subagent in global search and workspace sidebar trees.
    const rootSession = app.ctx.sessions.get(blocked.rootSessionId)
    expect(rootSession?.header.origin).toBe('side')
    const analystId = blocked.analystSessionId!
    expect(app.ctx.sessions.get(analystId)?.header.origin).toBe('subagent')

    const searchResult = await apiList.search('needle', new AbortController().signal)
    expect(searchResult.items.map(item => item.sessionId)).toEqual([normalId])

    const summaries = await apiList.list()
    expect(summaries.map(s => s.sessionId)).toEqual([normalId])

    // Human replies on Plane -> analyst clears -> developer runs in worktree -> Host commits & pushes -> done.
    app.plane.addComment('wi-real', '<p>CSV please</p>', 'Lin')
    await app.request('POST', '/api/plane-autopilot/poll')

    const done = await waitFor(async () => {
      const state = (await app.request('GET', '/api/plane-autopilot/state')).body as AutopilotStateResponse
      const ticket = state.tickets.find(t => t.workItemId === 'wi-real')
      return ticket?.phase === 'done' && ticket.pendingComment === null ? ticket : undefined
    })
    expect(done.analystSessionId).toBe(analystId)
    expect(done.developerSessionId).not.toBeNull()
    expect(done.delivery?.pushedRef).toBe('origin/plane/eng-42')
    expect(app.plane.posted.at(-1)?.html).toContain('origin/plane/eng-42')
    expect(app.plane.stateUpdates.at(-1)).toEqual({ workItemId: 'wi-real', stateId: DONE_STATE })

    // Verify commit author, trailers, and file exist on the real bare remote.
    const commitLog = await git(app.bareDir, 'log', '-1', '--format=%an <%ae>%n%B', 'plane/eng-42')
    expect(commitLog).toContain('Dev User <dev@example.com>')
    expect(commitLog).toContain('feat(export): add CSV serializer')
    expect(commitLog).toContain('Plane-Work-Item: ENG-42')
    expect(commitLog).toContain('Generated-by: DSH Plane Autopilot')
    const pushedFile = await git(app.bareDir, 'show', 'plane/eng-42:csv.ts')
    expect(pushedFile).toBe('export const format = "csv"')

    // Cleanup worktree via route: checkout dir is removed while branch stays.
    const cleaned = await app.request('POST', '/api/plane-autopilot/cleanup-worktree', { workItemId: 'wi-real' })
    expect(cleaned.status).toBe(200)
    await expect(stat(expectedWorktreePath)).rejects.toThrow()
    expect(await git(app.repoDir, 'branch', '--list', 'plane/eng-42')).toContain('plane/eng-42')

    await normalHandle.dispose()
  })

  it('uses a fresh sibling-unique analyst name when a work item retries with a new analyst', async () => {
    const app = await bootPlugin()
    await app.request('POST', '/api/plane-autopilot/projects', {
      projects: [{ workspaceSlug: SLUG, projectId: PROJECT, enabled: true, repositoryPath: app.repoDir, triggerStateIds: [TODO] }],
    })
    await app.request('POST', '/api/plane-autopilot/poll')

    // Two invalid replies fail the first attempt; retry continues and completes analysis + development.
    app.model.enqueue(
      'no verdict block here',
      'still missing verdict block',
      verdict({ verdict: 'clear', summary: 'Recovered', plan: ['Do it'], acceptance: ['Done'] }),
      devVerdict({ status: 'completed', summary: 'Shipped', testsRun: [], testsPassed: true, commitMessage: 'chore: ship' }),
    )
    app.plane.addItem('wi-retry', TODO, 99)
    await app.request('POST', '/api/plane-autopilot/poll')

    const failed = await waitFor(async () => {
      const state = (await app.request('GET', '/api/plane-autopilot/state')).body as AutopilotStateResponse
      const ticket = state.tickets.find(t => t.workItemId === 'wi-retry')
      return ticket?.phase === 'failed' ? ticket : undefined
    })
    expect(failed.failure?.code).toBe('invalid-result')

    const retried = await app.request('POST', '/api/plane-autopilot/retry', { workItemId: 'wi-retry' })
    expect(retried.status).toBe(200)
    const done = await waitFor(async () => {
      const state = (await app.request('GET', '/api/plane-autopilot/state')).body as AutopilotStateResponse
      const ticket = state.tickets.find(t => t.workItemId === 'wi-retry')
      return ticket?.phase === 'done' || ticket?.phase === 'failed' ? ticket : undefined
    })
    expect(done.failure).toBeNull()
    expect(done.phase).toBe('done')
    // Wait for deliver()'s release(done) to finish disposing the root Session before testing a second runtime instance.
    await waitFor(() => (app.ctx.agents.get(failed.rootSessionId) === undefined ? true : undefined))

    // Starting a second fresh analyst on the same root Session through CordisTicketRuntime must not hit DUPLICATE_AGENT_NAME.
    const { CordisTicketRuntime } = await import('../src/runtime.ts')
    const runtime = new CordisTicketRuntime(app.ctx, {
      agentPreset: undefined,
      permissionPreset: 'danger-full-access',
      subagentProvider: 'spawn',
      roleOf: () => undefined,
      onTurn: () => {},
    })
    app.model.enqueue('second analyst ok')
    const secondAnalystId = SessionId(`${failed.rootSessionId}-analyst-deadbeef`)
    const mapping = ((await app.request('GET', '/api/plane-autopilot/state')).body as AutopilotStateResponse).projects[0]!
    await runtime.startAnalyst(done, mapping, secondAnalystId, 'second check')
    const descendants = await app.ctx.subagents.listDescendants(failed.rootSessionId)
    expect(descendants.map(d => d.path)).toContain('analyst-deadbeef')
    expect(new Set(descendants.map(d => d.path)).size).toBe(descendants.length)
    await runtime.dispose()
  })
})
