/**
 * Plane REST client for the autopilot: project and state lookup, paginated work item listing, and comment reads and
 * writes. Every request authenticates with the Host-stored Personal Access Token through `X-API-Key`. Endpoints try the
 * `work-items` path first and fall back to the older `issues` path when Plane answers 404.
 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { PlaneCommentId, PlanePriority, PlaneProjectId, PlaneStateId, PlaneWorkItemId } from './types.ts'

/** Why a Plane request failed. */
export type PlaneApiErrorCode = 'unauthorized' | 'not-found' | 'upstream' | 'network'

/** A failed Plane request; `status` is the HTTP status when Plane answered. */
export class PlaneApiError extends Error {
  override readonly name = 'PlaneApiError'

  /**
   * @param code - failure class.
   * @param message - description naming the request.
   * @param status - HTTP status when Plane answered.
   */
  constructor(readonly code: PlaneApiErrorCode, message: string, readonly status?: number) {
    super(message)
  }
}

/** Connection settings of one client. */
export interface PlaneClientOptions {
  /** Canonical Plane origin without a trailing slash. */
  readonly origin: string
  /** Personal Access Token. */
  readonly pat: string
  /** Per-request timeout in milliseconds. */
  readonly timeoutMs: number
  /** Fetch implementation; tests inject one. */
  readonly fetchImpl?: typeof fetch
}

/** Project fields the autopilot uses. */
export interface PlaneProject {
  readonly id: PlaneProjectId
  readonly name: string
  readonly identifier: string
}

/** One workflow state. */
export interface PlaneState {
  readonly id: PlaneStateId
  readonly name: string
  readonly group: string
}

/** Work item fields the autopilot uses. */
export interface PlaneWorkItem {
  readonly id: PlaneWorkItemId
  readonly sequenceId: number | null
  readonly name: string
  /** Plain-text description. */
  readonly description: string
  readonly priority: PlanePriority
  readonly stateId: PlaneStateId
}

/** One comment on a work item. */
export interface PlaneComment {
  readonly id: PlaneCommentId
  /** Comment HTML as stored by Plane. */
  readonly html: string
  /** Plain text: Plane's stripped text, or the HTML with tags removed. */
  readonly text: string
  /** Creation time, ISO-8601. */
  readonly createdAt: string
  /** Author display name, or an empty string when Plane omits it. */
  readonly author: string
}

/** Upper bound on pages read from one paginated listing. */
const MAX_PAGES = 50
const PAGE_SIZE = 100
const PRIORITIES: ReadonlySet<string> = new Set(['urgent', 'high', 'medium', 'low', 'none'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function idOf(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (isRecord(value)) return text(value.id)
  return ''
}

function items(body: unknown): readonly Record<string, unknown>[] {
  if (Array.isArray(body)) return body.filter(isRecord)
  if (isRecord(body) && Array.isArray(body.results)) return body.results.filter(isRecord)
  return []
}

/**
 * Remove HTML tags and decode the five predefined entities.
 * @param html - comment or description HTML.
 * @returns plain text with block boundaries as newlines and surrounding whitespace removed.
 */
export function htmlToText(html: string): string {
  return html
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|li|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, '\'')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** One Plane workspace and its projects, returned for the settings picker. */
export interface PlaneCatalogWorkspace {
  readonly slug: string
  readonly name: string
  readonly projects: readonly PlaneProject[]
}

/** Plane REST client bound to one origin and token. */
export class PlaneClient {
  private readonly fetchFn: typeof fetch

  /** @param options - origin, token, timeout, and optional fetch implementation. */
  constructor(private readonly options: PlaneClientOptions) {
    this.fetchFn = options.fetchImpl ?? fetch
  }

  /** Canonical Plane origin this client calls; work item browser URLs start with it. */
  get origin(): string {
    return this.options.origin
  }

  /**
   * List workspaces and their projects visible to the configured token.
   * @param workspaceSlugHint - optional comma-separated workspace slugs when the server hides workspace discovery.
   * @param signal - cancellation.
   * @returns workspaces with their projects.
   * @throws {@link PlaneApiError} when Plane refuses or cannot be reached.
   */
  async listCatalog(workspaceSlugHint?: string, signal?: AbortSignal): Promise<PlaneCatalogWorkspace[]> {
    const explicitSlugs = (workspaceSlugHint ?? '')
      .split(',')
      .map(part => part.trim())
      .filter(part => part.length > 0)
    let workspaces: { readonly slug: string; readonly name: string }[] = []
    for (const path of ['/api/v1/workspace/', '/api/v1/workspaces/']) {
      try {
        const body = await this.request('GET', path, undefined, signal)
        workspaces = items(body)
          .map(raw => ({ slug: text(raw.slug), name: text(raw.name) || text(raw.slug) }))
          .filter(ws => ws.slug.length > 0 && (explicitSlugs.length === 0 || explicitSlugs.includes(ws.slug)))
        break
      } catch (error) {
        if (error instanceof PlaneApiError && error.code === 'not-found') continue
        if (error instanceof PlaneApiError && error.code === 'unauthorized') throw error
      }
    }
    if (workspaces.length === 0 && explicitSlugs.length > 0) {
      workspaces = explicitSlugs.map(slug => ({ slug, name: slug }))
    }
    return Promise.all(workspaces.map(async (ws): Promise<PlaneCatalogWorkspace> => {
      try {
        const body = await this.request('GET', `/api/v1/workspaces/${encodeURIComponent(ws.slug)}/projects/`, undefined, signal)
        const projects: PlaneProject[] = []
        for (const raw of items(body)) {
          const id = text(raw.id)
          const name = text(raw.name)
          if (id.length === 0 || name.length === 0) continue
          projects.push({ id: brandString<PlaneProjectId>(id), name, identifier: text(raw.identifier) })
        }
        return { slug: ws.slug, name: ws.name, projects }
      } catch {
        // Projects for one inaccessible workspace stay empty rather than failing other workspaces.
        return { slug: ws.slug, name: ws.name, projects: [] }
      }
    }))
  }

  /**
   * Read one project by UUID, falling back to matching `identifier` (what Plane's UI labels "Project ID", e.g. `RYBAPP`)
   * or `name` in the workspace's project list when the direct UUID lookup returns 404.
   * @param slug - workspace slug.
   * @param projectIdOrIdentifier - project UUID or Plane UI identifier.
   * @param signal - cancellation.
   * @returns the resolved project with its canonical UUID.
   * @throws {@link PlaneApiError} when Plane refuses, cannot be reached, or no matching project exists.
   */
  async getProject(slug: string, projectIdOrIdentifier: string, signal?: AbortSignal): Promise<PlaneProject> {
    try {
      const body = await this.request('GET', `${this.projectPath(slug, projectIdOrIdentifier)}/`, undefined, signal)
      if (!isRecord(body)) throw new PlaneApiError('upstream', `Plane returned no project for ${projectIdOrIdentifier}`)
      return {
        id: brandString<PlaneProjectId>(text(body.id) || projectIdOrIdentifier),
        name: text(body.name),
        identifier: text(body.identifier),
      }
    } catch (error) {
      if (!(error instanceof PlaneApiError) || error.code !== 'not-found') throw error
      const listBody = await this.request('GET', `/api/v1/workspaces/${encodeURIComponent(slug)}/projects/`, undefined, signal)
      const needle = projectIdOrIdentifier.trim().toLowerCase()
      for (const raw of items(listBody)) {
        const id = text(raw.id)
        const name = text(raw.name)
        const identifier = text(raw.identifier)
        if (id.length === 0) continue
        if (id.toLowerCase() === needle || identifier.toLowerCase() === needle || name.toLowerCase() === needle) {
          return { id: brandString<PlaneProjectId>(id), name, identifier }
        }
      }
      throw error
    }
  }

  /**
   * List a project's workflow states.
   * @param slug - workspace slug.
   * @param projectId - project UUID.
   * @param signal - cancellation.
   * @returns states in Plane's order.
   * @throws {@link PlaneApiError} when Plane refuses or cannot be reached.
   */
  async listStates(slug: string, projectId: string, signal?: AbortSignal): Promise<PlaneState[]> {
    const body = await this.request('GET', `${this.projectPath(slug, projectId)}/states/`, undefined, signal)
    const states: PlaneState[] = []
    for (const raw of items(body)) {
      const id = text(raw.id)
      if (id.length === 0) continue
      states.push({ id: brandString<PlaneStateId>(id), name: text(raw.name), group: text(raw.group) })
    }
    return states
  }

  /**
   * List every work item of a project, following cursor pagination.
   * @param slug - workspace slug.
   * @param projectId - project UUID.
   * @param signal - cancellation.
   * @returns work items with an id, a name, and a state.
   * @throws {@link PlaneApiError} when Plane refuses, cannot be reached, or paginates past the page limit.
   */
  async listWorkItems(slug: string, projectId: string, signal?: AbortSignal): Promise<PlaneWorkItem[]> {
    const result: PlaneWorkItem[] = []
    let cursor: string | undefined
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const query = new URLSearchParams({ per_page: String(PAGE_SIZE) })
      if (cursor !== undefined) query.set('cursor', cursor)
      const body = await this.requestWorkItems('GET', slug, projectId, `/?${query.toString()}`, undefined, signal)
      for (const raw of items(body)) {
        const item = parseWorkItem(raw)
        if (item !== undefined) result.push(item)
      }
      if (!isRecord(body) || body.next_page_results !== true) return result
      const next = text(body.next_cursor)
      if (next.length === 0 || next === cursor) return result
      cursor = next
    }
    throw new PlaneApiError('upstream', `Plane work item listing of project ${projectId} exceeded ${MAX_PAGES} pages`)
  }

  /**
   * List a work item's comments, oldest first.
   * @param slug - workspace slug.
   * @param projectId - project UUID.
   * @param workItemId - work item UUID.
   * @param signal - cancellation.
   * @returns comments sorted by creation time.
   * @throws {@link PlaneApiError} when Plane refuses or cannot be reached.
   */
  async listComments(slug: string, projectId: string, workItemId: string, signal?: AbortSignal): Promise<PlaneComment[]> {
    const path = `/${encodeURIComponent(workItemId)}/comments/`
    const body = await this.requestWorkItems('GET', slug, projectId, path, undefined, signal)
    const comments: PlaneComment[] = []
    for (const raw of items(body)) {
      const comment = parseComment(raw)
      if (comment !== undefined) comments.push(comment)
    }
    return comments.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  }

  /**
   * Post a comment on a work item.
   * @param slug - workspace slug.
   * @param projectId - project UUID.
   * @param workItemId - work item UUID.
   * @param html - comment HTML.
   * @param signal - cancellation.
   * @returns the created comment.
   * @throws {@link PlaneApiError} when Plane refuses, cannot be reached, or returns no comment.
   */
  async postComment(
    slug: string, projectId: string, workItemId: string, html: string, signal?: AbortSignal,
  ): Promise<PlaneComment> {
    const path = `/${encodeURIComponent(workItemId)}/comments/`
    const body = await this.requestWorkItems('POST', slug, projectId, path, { comment_html: html }, signal)
    const comment = isRecord(body) ? parseComment(body) : undefined
    if (comment === undefined) throw new PlaneApiError('upstream', `Plane returned no comment for work item ${workItemId}`)
    return comment
  }

  /**
   * Update a work item's workflow state.
   * @param slug - workspace slug.
   * @param projectId - project UUID.
   * @param workItemId - work item UUID.
   * @param stateId - target Plane workflow state UUID.
   * @param signal - cancellation.
   * @throws {@link PlaneApiError} when Plane refuses or cannot be reached.
   */
  async updateWorkItemState(
    slug: string, projectId: string, workItemId: string, stateId: string, signal?: AbortSignal,
  ): Promise<void> {
    const path = `/${encodeURIComponent(workItemId)}/`
    await this.requestWorkItems('PATCH', slug, projectId, path, { state: stateId }, signal)
  }

  private projectPath(slug: string, projectId: string): string {
    return `/api/v1/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}`
  }

  private async requestWorkItems(
    method: 'GET' | 'POST' | 'PATCH', slug: string, projectId: string, suffix: string, body: unknown, signal?: AbortSignal,
  ): Promise<unknown> {
    const base = this.projectPath(slug, projectId)
    try {
      return await this.request(method, `${base}/work-items${suffix}`, body, signal)
    } catch (error) {
      if (!(error instanceof PlaneApiError) || error.code !== 'not-found') throw error
      return this.request(method, `${base}/issues${suffix}`, body, signal)
    }
  }

  private async request(
    method: 'GET' | 'POST' | 'PATCH', path: string, body: unknown, signal?: AbortSignal,
  ): Promise<unknown> {
    const label = `${method} ${path}`
    const timeout = AbortSignal.timeout(this.options.timeoutMs)
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    let response: Response
    try {
      response = await this.fetchFn(`${this.options.origin}${path}`, {
        method,
        headers: {
          'X-API-Key': this.options.pat,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: combined,
      })
    } catch (error) {
      if (signal?.aborted === true) throw error
      throw new PlaneApiError('network', `${label} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (response.status === 401 || response.status === 403) {
      throw new PlaneApiError('unauthorized', `${label} was rejected with ${response.status}`, response.status)
    }
    if (response.status === 404) throw new PlaneApiError('not-found', `${label} returned 404`, 404)
    if (!response.ok) throw new PlaneApiError('upstream', `${label} returned ${response.status}`, response.status)
    if (response.status === 204) return undefined
    try {
      return await response.json()
    } catch (error) {
      throw new PlaneApiError(
        'upstream', `${label} returned malformed JSON: ${error instanceof Error ? error.message : String(error)}`,
        response.status,
      )
    }
  }
}

function parseWorkItem(raw: Record<string, unknown>): PlaneWorkItem | undefined {
  const id = text(raw.id)
  const name = text(raw.name)
  const stateId = idOf(raw.state)
  if (id.length === 0 || name.length === 0 || stateId.length === 0) return undefined
  const priority = text(raw.priority).toLowerCase()
  const html = text(raw.description_html)
  return {
    id: brandString<PlaneWorkItemId>(id),
    sequenceId: typeof raw.sequence_id === 'number' ? raw.sequence_id : null,
    name,
    description: text(raw.description_stripped) || (html.length > 0 ? htmlToText(html) : text(raw.description)),
    priority: PRIORITIES.has(priority) ? priority as PlanePriority : 'none',
    stateId: brandString<PlaneStateId>(stateId),
  }
}

function parseComment(raw: Record<string, unknown>): PlaneComment | undefined {
  const id = text(raw.id)
  const createdAt = text(raw.created_at)
  if (id.length === 0 || createdAt.length === 0 || Number.isNaN(Date.parse(createdAt))) return undefined
  const html = typeof raw.comment_html === 'string' ? raw.comment_html : ''
  const stripped = text(raw.comment_stripped)
  const actor = isRecord(raw.actor_detail) ? raw.actor_detail : undefined
  return {
    id: brandString<PlaneCommentId>(id),
    html,
    text: stripped.length > 0 ? stripped : htmlToText(html),
    createdAt,
    author: actor === undefined ? '' : text(actor.display_name) || text(actor.first_name),
  }
}
