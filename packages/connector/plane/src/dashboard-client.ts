/** Host-side Plane API client fetching Workspaces -> Projects -> States & Work Items. */
import type { PlaneUserProfile } from '@deepseek-ai/dsh-host-authentication-plane/types'
import type {
  PlaneDashboardResponse,
  PlanePriority,
  PlaneProjectSummary,
  PlaneStateGroup,
  PlaneWorkItemState,
  PlaneWorkItemSummary,
  PlaneWorkspaceSummary,
} from './types.ts'

/** Options for fetching a user's Plane dashboard hierarchy. */
export interface FetchPlaneDashboardOptions {
  /** Canonical Plane origin URL (e.g. `https://plane-dev.idadt-tech.com`). */
  readonly origin: string
  /** Host-stored Plane Personal Access Token. */
  readonly pat: string
  /** Verified Plane profile of the signed-in user. */
  readonly user: PlaneUserProfile
  /** Optional workspace slug fallback/filter when workspace auto-discovery is unavailable or scoped. */
  readonly workspaceSlug?: string | undefined
  /** Per-request timeout in milliseconds. */
  readonly timeoutMs: number
  /** Optional cancellation signal. */
  readonly signal?: AbortSignal | undefined
  /** Injectable fetch implementation for unit tests. */
  readonly fetchImpl?: typeof fetch | undefined
}

const VALID_GROUPS: ReadonlySet<string> = new Set(['backlog', 'unstarted', 'started', 'completed', 'cancelled'])
const VALID_PRIORITIES: ReadonlySet<string> = new Set(['urgent', 'high', 'medium', 'low', 'none'])
const DEFAULT_STATE_COLOR = '#94a3b8'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function asNullableString(value: unknown): string | null {
  const s = asString(value)
  return s.length > 0 ? s : null
}

function extractItems(body: unknown): readonly Record<string, unknown>[] {
  if (Array.isArray(body)) return body.filter(isRecord)
  if (isRecord(body) && Array.isArray(body.results)) return body.results.filter(isRecord)
  return []
}

function normalizeGroup(value: unknown): PlaneStateGroup {
  const raw = asString(value).toLowerCase()
  return VALID_GROUPS.has(raw) ? raw as PlaneStateGroup : 'unknown'
}

function normalizePriority(value: unknown): PlanePriority {
  const raw = asString(value).toLowerCase()
  return VALID_PRIORITIES.has(raw) ? raw as PlanePriority : 'none'
}

function parseState(raw: Record<string, unknown>): PlaneWorkItemState | undefined {
  const id = asString(raw.id)
  const name = asString(raw.name)
  if (id.length === 0 || name.length === 0) return undefined
  return {
    id,
    name,
    color: asNullableString(raw.color) ?? DEFAULT_STATE_COLOR,
    group: normalizeGroup(raw.group),
  }
}

function extractUserIds(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return []
  const ids: string[] = []
  for (const entry of value) {
    if (typeof entry === 'string' && entry.trim().length > 0) {
      ids.push(entry.trim())
    } else if (isRecord(entry)) {
      const id = asString(entry.id)
      if (id.length > 0) ids.push(id)
    }
  }
  return ids
}

function extractUserId(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim()
  if (isRecord(value)) {
    const id = asString(value.id)
    return id.length > 0 ? id : undefined
  }
  return undefined
}

async function fetchJson(
  url: string,
  pat: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  fetchFn: typeof fetch,
): Promise<{ readonly status: number; readonly body: unknown }> {
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort(new Error('Plane API request timed out')) }, timeoutMs)
  const onAbort = (): void => { controller.abort(signal?.reason) }
  if (signal !== undefined) {
    if (signal.aborted) {
      clearTimeout(timer)
      controller.abort(signal.reason)
    } else {
      signal.addEventListener('abort', onAbort, { once: true })
    }
  }
  try {
    const response = await fetchFn(url, {
      method: 'GET',
      headers: {
        'X-API-Key': pat,
        Accept: 'application/json',
      },
      redirect: 'error',
      signal: controller.signal,
    })
    if (!response.ok) return { status: response.status, body: undefined }
    try {
      return { status: response.status, body: await response.json() }
    } catch {
      // Malformed upstream JSON treated as an empty body for fallback handling.
      return { status: response.status, body: undefined }
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

async function listWorkspaces(
  options: FetchPlaneDashboardOptions,
  fetchFn: typeof fetch,
): Promise<{
  readonly unauthorized: boolean
  readonly discoverySupported: boolean
  readonly workspaces: readonly { id: string; slug: string; name: string }[]
}> {
  const explicitSlugs = (options.workspaceSlug ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(s => s.length > 0)

  // Verify PAT validity against the canonical `X-API-Key` endpoint first.
  const meCheck = await fetchJson(`${options.origin}/api/v1/users/me/`, options.pat, options.timeoutMs, options.signal, fetchFn)
  if (meCheck.status === 401 || meCheck.status === 403) {
    return { unauthorized: true, discoverySupported: true, workspaces: [] }
  }

  // Query the Plane workspace listing endpoint (`/api/v1/workspace/`, with `/api/v1/workspaces/` fallback).
  const endpoints = [
    `${options.origin}/api/v1/workspace/`,
    `${options.origin}/api/v1/workspaces/`,
  ]
  for (const endpoint of endpoints) {
    const res = await fetchJson(endpoint, options.pat, options.timeoutMs, options.signal, fetchFn)
    if (res.status === 401 || res.status === 403) {
      return { unauthorized: true, discoverySupported: true, workspaces: [] }
    }
    if (res.status >= 200 && res.status < 300) {
      const items = extractItems(res.body)
      const parsed: { id: string; slug: string; name: string }[] = []
      for (const item of items) {
        const slug = asString(item.slug)
        if (slug.length === 0) continue
        if (explicitSlugs.length > 0 && !explicitSlugs.includes(slug)) continue
        parsed.push({
          id: asString(item.id) || slug,
          slug,
          name: asString(item.name) || slug,
        })
      }
      return { unauthorized: false, discoverySupported: true, workspaces: parsed }
    }
  }

  if (explicitSlugs.length > 0) {
    return {
      unauthorized: false,
      discoverySupported: false,
      workspaces: explicitSlugs.map(slug => ({ id: slug, slug, name: slug })),
    }
  }

  return { unauthorized: false, discoverySupported: false, workspaces: [] }
}

async function fetchProjectStates(
  origin: string,
  slug: string,
  projectId: string,
  options: FetchPlaneDashboardOptions,
  fetchFn: typeof fetch,
): Promise<Map<string, PlaneWorkItemState>> {
  const states = new Map<string, PlaneWorkItemState>()
  const encodedSlug = encodeURIComponent(slug)
  const encodedProject = encodeURIComponent(projectId)
  const endpoints = [
    `${origin}/api/v1/workspaces/${encodedSlug}/projects/${encodedProject}/states/`,
    `${origin}/api/v2/workspaces/${encodedSlug}/projects/${encodedProject}/states/`,
  ]
  for (const url of endpoints) {
    const res = await fetchJson(url, options.pat, options.timeoutMs, options.signal, fetchFn)
    if (res.status >= 200 && res.status < 300) {
      for (const item of extractItems(res.body)) {
        const parsed = parseState(item)
        if (parsed !== undefined) states.set(parsed.id, parsed)
      }
      return states
    }
  }
  return states
}

async function fetchProjectWorkItems(
  origin: string,
  slug: string,
  projectId: string,
  projectIdentifier: string,
  states: Map<string, PlaneWorkItemState>,
  options: FetchPlaneDashboardOptions,
  fetchFn: typeof fetch,
): Promise<readonly PlaneWorkItemSummary[]> {
  const encodedSlug = encodeURIComponent(slug)
  const encodedProject = encodeURIComponent(projectId)
  const endpoints = [
    `${origin}/api/v1/workspaces/${encodedSlug}/projects/${encodedProject}/work-items/?expand=state`,
    `${origin}/api/v1/workspaces/${encodedSlug}/projects/${encodedProject}/issues/?expand=state`,
  ]
  let rawItems: readonly Record<string, unknown>[] = []
  for (const url of endpoints) {
    const res = await fetchJson(url, options.pat, options.timeoutMs, options.signal, fetchFn)
    if (res.status >= 200 && res.status < 300) {
      rawItems = extractItems(res.body)
      break
    }
  }

  const meId = options.user.id
  const items: PlaneWorkItemSummary[] = []
  for (const raw of rawItems) {
    const id = asString(raw.id)
    const name = asString(raw.name)
    if (id.length === 0 || name.length === 0) continue
    const sequenceId = typeof raw.sequence_id === 'number' ? raw.sequence_id : null
    const key = sequenceId !== null
      ? (projectIdentifier.length > 0 ? `${projectIdentifier}-${sequenceId}` : `#${sequenceId}`)
      : id.slice(0, 8)
    let state: PlaneWorkItemState | undefined
    if (isRecord(raw.state_detail)) {
      state = parseState(raw.state_detail)
    } else if (isRecord(raw.state)) {
      state = parseState(raw.state)
    } else if (typeof raw.state === 'string') {
      state = states.get(raw.state)
    }
    const resolvedState: PlaneWorkItemState = state ?? {
      id: typeof raw.state === 'string' ? raw.state : 'unknown',
      name: 'Unknown',
      color: DEFAULT_STATE_COLOR,
      group: 'unknown',
    }
    const assignees = extractUserIds(raw.assignees)
    const createdBy = extractUserId(raw.created_by)
    const description = asString(raw.description_stripped) || asString(raw.description)
    const url = `${origin}/${encodedSlug}/projects/${encodedProject}/issues/${encodeURIComponent(id)}`
    items.push({
      id,
      key,
      sequenceId,
      name,
      description: description.slice(0, 240),
      priority: normalizePriority(raw.priority),
      state: resolvedState,
      assignedToMe: assignees.includes(meId),
      createdByMe: createdBy === meId,
      updatedAt: asNullableString(raw.updated_at),
      url,
    })
  }
  return items
}

async function fetchWorkspaceProjects(
  workspace: { readonly id: string; readonly slug: string; readonly name: string },
  options: FetchPlaneDashboardOptions,
  fetchFn: typeof fetch,
): Promise<PlaneWorkspaceSummary> {
  const encodedSlug = encodeURIComponent(workspace.slug)
  const res = await fetchJson(
    `${options.origin}/api/v1/workspaces/${encodedSlug}/projects/`,
    options.pat,
    options.timeoutMs,
    options.signal,
    fetchFn,
  )
  if (res.status < 200 || res.status >= 300) {
    return { ...workspace, projects: [] }
  }
  const rawProjects = extractItems(res.body)
  const projects: PlaneProjectSummary[] = await Promise.all(
    rawProjects.map(async (raw): Promise<PlaneProjectSummary | undefined> => {
      const id = asString(raw.id)
      const name = asString(raw.name)
      if (id.length === 0 || name.length === 0) return undefined
      const identifier = asString(raw.identifier)
      const states = await fetchProjectStates(options.origin, workspace.slug, id, options, fetchFn)
      const workItems = await fetchProjectWorkItems(options.origin, workspace.slug, id, identifier, states, options, fetchFn)
      return {
        id,
        name,
        identifier,
        description: asString(raw.description),
        workItems,
      }
    }),
  ).then(list => list.filter((item): item is PlaneProjectSummary => item !== undefined))

  return { ...workspace, projects }
}

/**
 * Fetch the authenticated user's Plane Workspaces, Projects, Work Items, and resolved workflow States.
 * @param options - Plane origin, PAT, user profile, optional workspace slug, timeout, and fetch override.
 * @returns complete dashboard payload or a typed error response.
 */
export async function fetchPlaneDashboard(options: FetchPlaneDashboardOptions): Promise<PlaneDashboardResponse> {
  const fetchFn = options.fetchImpl ?? fetch
  try {
    const discovered = await listWorkspaces(options, fetchFn)
    if (discovered.unauthorized) {
      return {
        ok: false,
        code: 'plane/pat-invalid',
        message: 'Plane Personal Access Token was rejected (401). Please update it in Settings.',
      }
    }
    if (discovered.workspaces.length === 0) {
      return {
        ok: true,
        origin: options.origin,
        user: options.user,
        workspaces: [],
        needsWorkspaceSlug: !discovered.discoverySupported && !options.workspaceSlug?.trim(),
        fetchedAt: Date.now(),
      }
    }
    const workspaces = await Promise.all(
      discovered.workspaces.map(ws => fetchWorkspaceProjects(ws, options, fetchFn)),
    )
    return {
      ok: true,
      origin: options.origin,
      user: options.user,
      workspaces,
      needsWorkspaceSlug: false,
      fetchedAt: Date.now(),
    }
  } catch (error) {
    return {
      ok: false,
      code: 'plane/network-error',
      message: error instanceof Error ? error.message : String(error),
    }
  }
}
