/**
 * Cordis implementation of {@link TicketRuntime}: one root Session per work item, created or resumed through
 * `ctx.agents` with `origin: 'side'` and attached to no Workspace, and its analyst and developer subagents as
 * continuable in-process children through `ctx.subagents`. Turns are observed on `session/event` and reported with
 * the text of their last assistant message.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-session-title'
import type {} from '@deepseek-ai/dsh-subagent'
import type { SubagentRole, SubagentTurn, TicketRuntime } from './engine.ts'
import type { ProjectMapping, TicketRecord } from './types.ts'

/** Composition choices for the Sessions the runtime opens. */
export interface RuntimeOptions {
  /** Agent preset of root Sessions, which subagents join; undefined selects the registry default. */
  readonly agentPreset: string | undefined
  /** Permission preset recorded on each new root Session; subagents inherit it. */
  readonly permissionPreset: string
  /** Name of the continuable subagent provider that runs analysts and developers. */
  readonly subagentProvider: string
  /** Identify whether a Session is a managed analyst or developer child. */
  readonly roleOf: (sessionId: SessionId) => SubagentRole | undefined
  /** Receives every finished analyst or developer turn. */
  readonly onTurn: (turn: SubagentTurn) => void
}

interface RootEntry {
  readonly handle: AgentHandle
  /** False when another client opened the root Session first; the runtime then never closes it. */
  readonly owned: boolean
}

function textOf(content: readonly ContentBlock[]): string {
  const parts: string[] = []
  for (const block of content) if (block.type === 'text') parts.push(block.text)
  return parts.join('\n')
}

/**
 * Derive a sibling-unique subagent name (`<role>-<suffix>`) from the reserved child Session id.
 * Each retry allocates a fresh Session id, so giving each attempt its own name avoids `DUPLICATE_AGENT_NAME`.
 */
function childNameOf(role: SubagentRole, childSessionId: SessionId): string {
  const pattern = new RegExp(`-${role}-([a-z0-9]{1,18})$`, 'i')
  const match = pattern.exec(childSessionId)
  const suffix = (match?.[1] ?? childSessionId.replace(/[^a-z0-9]/gi, '').slice(-8)).toLowerCase()
  return suffix.length > 0 ? `${role}-${suffix}` : role
}

/** Opens root Sessions and analyst/developer subagents for the engine. */
export class CordisTicketRuntime implements TicketRuntime {
  private readonly roots = new Map<SessionId, RootEntry>()
  /** Per-root-Session serialization of open and release so a retry waits for a draining root to finish closing. */
  private readonly chains = new Map<SessionId, Promise<unknown>>()
  /** Text of the latest assistant message of each managed child's current turn. */
  private readonly lastText = new Map<SessionId, string>()
  private readonly lifetime = new AbortController()

  /**
   * @param ctx - plugin context owning the root Sessions and the `session/event` listener.
   * @param options - composition choices and the engine callbacks.
   */
  constructor(private readonly ctx: Context, private readonly options: RuntimeOptions) {
    ctx.on('session/event', (session, event) => {
      const role = this.options.roleOf(session.id)
      if (role === undefined) return
      switch (event.type) {
        case 'turn/start':
          this.lastText.delete(session.id)
          return
        case 'assistant/message': {
          const text = textOf(event.data.message.content)
          if (text.length > 0) this.lastText.set(session.id, text)
          return
        }
        case 'turn/end': {
          const text = this.lastText.get(session.id) ?? ''
          this.lastText.delete(session.id)
          const reason = event.data.reason.kind
          this.options.onTurn({ role, sessionId: session.id, text, completed: reason === 'completed', reason })
          return
        }
        default:
          // Other events carry nothing the engine reads.
          return
      }
    })
    ctx.on('agent/disposed', ({ agent }) => {
      if (this.roots.get(agent.session.id)?.handle.agent === agent) this.roots.delete(agent.session.id)
    })
  }

  async startAnalyst(ticket: TicketRecord, mapping: ProjectMapping, analystSessionId: SessionId, task: string): Promise<void> {
    await this.startChild('analyst', ticket, mapping, analystSessionId, mapping.repositoryPath, `${ticket.key} analysis`, task)
  }

  async continueAnalyst(ticket: TicketRecord, mapping: ProjectMapping, text: string): Promise<void> {
    const analyst = ticket.analystSessionId
    if (analyst === null) throw new Error(`plane-autopilot: ${ticket.key} has no analyst to continue`)
    const root = await this.ensureRoot(ticket, mapping)
    await this.ctx.subagents.sendMessage(root, analyst, [{ type: 'text', text }], { signal: this.lifetime.signal })
  }

  async startDeveloper(
    ticket: TicketRecord,
    mapping: ProjectMapping,
    developerSessionId: SessionId,
    worktreePath: string,
    task: string,
  ): Promise<void> {
    await this.startChild('developer', ticket, mapping, developerSessionId, worktreePath, `${ticket.key} development`, task)
  }

  async continueDeveloper(ticket: TicketRecord, mapping: ProjectMapping, text: string): Promise<void> {
    const developer = ticket.developerSessionId
    if (developer === null) throw new Error(`plane-autopilot: ${ticket.key} has no developer to continue`)
    const root = await this.ensureRoot(ticket, mapping)
    await this.ctx.subagents.sendMessage(root, developer, [{ type: 'text', text }], { signal: this.lifetime.signal })
  }

  release(rootSessionId: SessionId): Promise<void> {
    return this.serial(rootSessionId, async () => {
      const entry = this.roots.get(rootSessionId)
      if (entry === undefined) return
      this.roots.delete(rootSessionId)
      if (!entry.owned) return
      await this.ctx.subagents.drainDescendants([entry.handle.agent])
      await entry.handle.dispose()
    })
  }

  /**
   * Close every root Session this runtime opened, after stopping their subagents.
   * @returns once every close settled; failures are logged.
   */
  async dispose(): Promise<void> {
    this.lifetime.abort(new Error('plane-autopilot: runtime disposed'))
    const results = await Promise.allSettled([...this.roots.keys()].map(id => this.release(id)))
    for (const result of results) {
      if (result.status === 'rejected') this.ctx.logger.warn('plane-autopilot: closing a root Session failed: %s', result.reason)
    }
  }

  private async startChild(
    role: SubagentRole,
    ticket: TicketRecord,
    mapping: ProjectMapping,
    childSessionId: SessionId,
    cwd: string,
    label: string,
    task: string,
  ): Promise<void> {
    const root = await this.ensureRoot(ticket, mapping)
    const activation = await this.ctx.subagents.startActivation({
      provider: this.options.subagentProvider,
      childId: childSessionId,
      name: childNameOf(role, childSessionId),
      label,
      prompt: [{ type: 'text', text: task }],
      parent: root,
      signal: this.lifetime.signal,
      delivery: 'caller',
      cwd,
    })
    // Turns report verdicts; the activation result only reports a stop that no turn end recorded.
    activation.result.then((result) => {
      if (result.stopReason !== 'completed') {
        this.options.onTurn({ role, sessionId: childSessionId, text: '', completed: false, reason: result.stopReason })
      }
    }, (error: unknown) => {
      this.options.onTurn({
        role, sessionId: childSessionId, text: '', completed: false,
        reason: `error: ${error instanceof Error ? error.message : String(error)}`,
      })
    })
  }

  private serial<T>(sessionId: SessionId, operation: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(sessionId) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(operation)
    this.chains.set(sessionId, next)
    void next.finally(() => {
      if (this.chains.get(sessionId) === next) this.chains.delete(sessionId)
    })
    return next
  }

  private ensureRoot(ticket: TicketRecord, mapping: ProjectMapping): Promise<Agent> {
    return this.serial(ticket.rootSessionId, () => this.ctx.agents.withoutInitiator(() => this.openRoot(ticket, mapping)))
  }

  private async openRoot(ticket: TicketRecord, mapping: ProjectMapping): Promise<Agent> {
    const id = ticket.rootSessionId
    const entry = this.roots.get(id)
    if (entry !== undefined && this.ctx.agents.get(id) === entry.handle.agent) return entry.handle.agent
    const live = this.ctx.agents.get(id)
    if (live !== undefined) {
      this.roots.set(id, { handle: { agent: live, dispose: () => Promise.resolve() }, owned: false })
      return live
    }
    const preset = await this.ctx.agentPresets.resolve(this.options.agentPreset)
    const options = {
      agentOptions: { ...this.ctx.agentDefaultModel.currentSelection() },
      signal: this.lifetime.signal,
      setup: async (agentCtx: Context) => {
        await this.ctx.agentPresets.mount(agentCtx, preset.id)
        // Suppress subagent-to-parent notices and messages on the root container so subagents cannot
        // wake up the root Session and trigger stray LLM turns, while keeping direct user messages working.
        const SUPPRESSED_SOURCES = new Set(['subagent-settled', 'agent-message'])
        agentCtx.on('agent/pre-step', async ({ messages }, next) => {
          const decision = await next()
          if (decision.kind === 'reject') return decision
          const filtered = decision.messages.filter(message => !SUPPRESSED_SOURCES.has(message.source.kind))
          if (filtered.length === 0 && messages.length > 0 && messages.every(message => SUPPRESSED_SOURCES.has(message.source.kind))) {
            return { kind: 'reject' }
          }
          return { ...decision, messages: filtered }
        })
      },
    }
    const stored = await this.ctx.sessionPersistence.stat(id) !== undefined
    const handle = stored
      ? await this.ctx.agents.resume({ ...options, resumeSessionId: id })
      : await this.ctx.agents.create({
        ...options,
        sessionId: id,
        meta: { cwd: mapping.repositoryPath, agentPreset: preset.id, origin: 'side' },
      })
    this.roots.set(id, { handle, owned: true })
    if (!stored) {
      this.ctx.permissionPresets.set(handle.agent.session, this.options.permissionPreset)
      this.ctx.get('sessionTitle')?.rename(handle.agent.session, `${ticket.key} ${ticket.title}`)
    }
    return handle.agent
  }
}
