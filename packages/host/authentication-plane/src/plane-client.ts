/** Plane HTTP API verification for Personal Access Tokens (`X-API-Key`). */
import type { PlaneUserProfile, PlaneVerifyResult } from './types.ts'

/** Options controlling one Plane PAT verification request. */
export interface VerifyPlanePatOptions {
  /** Optional Plane workspace slug; when set, membership in this workspace is verified. */
  readonly workspaceSlug?: string | undefined
  /** Per-request timeout in milliseconds. */
  readonly timeoutMs: number
  /** Optional caller abort signal. */
  readonly signal?: AbortSignal | undefined
  /** Injectable fetch implementation for unit tests; defaults to global `fetch`. */
  readonly fetchImpl?: typeof fetch | undefined
}

/**
 * Validate and normalize a Plane origin URL (HTTP or HTTPS, no path/query/fragment/credentials).
 * @param raw - raw origin string from configuration or Settings input.
 * @returns canonical origin string without trailing slash, or `undefined` when invalid.
 */
export function normalizePlaneOrigin(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    // Malformed URL rejected cleanly so callers can surface a validation code.
    return undefined
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  if (parsed.username !== '' || parsed.password !== '') return undefined
  if (parsed.search !== '' || parsed.hash !== '') return undefined
  if (parsed.pathname !== '/' && parsed.pathname !== '') return undefined
  return parsed.origin
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function parseUserProfile(body: unknown): { readonly profile: PlaneUserProfile; readonly isActive: boolean } | undefined {
  if (!isRecord(body)) return undefined
  const id = nonEmptyString(body.id)
  const email = nonEmptyString(body.email)
  if (id === undefined || email === undefined) return undefined
  const displayName =
    nonEmptyString(body.display_name)
    ?? nonEmptyString([nonEmptyString(body.first_name), nonEmptyString(body.last_name)].filter(Boolean).join(' '))
    ?? email
  const avatarUrl = nonEmptyString(body.avatar_url) ?? nonEmptyString(body.avatar) ?? null
  const isActive = body.is_active === undefined ? true : body.is_active === true
  return { profile: { id, email, displayName, avatarUrl }, isActive }
}

function createTimedSignal(timeoutMs: number, external?: AbortSignal): { readonly signal: AbortSignal; readonly cleanup: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort(new Error('plane verification timed out')) }, timeoutMs)
  const onExternalAbort = (): void => { controller.abort(external?.reason) }
  if (external !== undefined) {
    if (external.aborted) {
      clearTimeout(timer)
      controller.abort(external.reason)
    } else {
      external.addEventListener('abort', onExternalAbort, { once: true })
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      external?.removeEventListener('abort', onExternalAbort)
    },
  }
}

function classifyHttpError(status: number, workspaceCheck: boolean): PlaneVerifyResult {
  if (status === 401) {
    return { ok: false, code: 'plane/pat-invalid', message: 'Plane Personal Access Token is invalid or expired', httpStatus: status }
  }
  if (status === 403) {
    if (workspaceCheck) {
      return { ok: false, code: 'plane/workspace-forbidden', message: 'Account does not have access to the required Plane workspace', httpStatus: status }
    }
    return { ok: false, code: 'plane/pat-invalid', message: 'Plane account is forbidden from accessing this endpoint', httpStatus: status }
  }
  if (status === 404 && workspaceCheck) {
    return { ok: false, code: 'plane/workspace-forbidden', message: 'Required Plane workspace was not found or is inaccessible', httpStatus: status }
  }
  if (status === 429) {
    return { ok: false, code: 'plane/rate-limited', message: 'Plane API rate limit exceeded; please retry shortly', httpStatus: status }
  }
  return { ok: false, code: 'plane/upstream-error', message: `Plane API returned HTTP ${status}`, httpStatus: status }
}

/**
 * Verify a Plane Personal Access Token against `GET <origin>/api/v1/users/me/` and,
 * when `workspaceSlug` is configured, verify access to that workspace's members endpoint.
 * @param origin - validated canonical Plane origin URL.
 * @param pat - non-empty Plane Personal Access Token.
 * @param options - timeout, optional workspace slug, cancellation signal, and fetch override.
 * @returns verified sanitized user profile or a typed failure code.
 */
export async function verifyPlanePat(
  origin: string,
  pat: string,
  options: VerifyPlanePatOptions,
): Promise<PlaneVerifyResult> {
  const token = pat.trim()
  if (token.length === 0) {
    return { ok: false, code: 'plane/pat-required', message: 'Plane Personal Access Token is required' }
  }
  if (/[\r\n\0]/.test(token)) {
    return { ok: false, code: 'plane/pat-invalid', message: 'Plane Personal Access Token contains invalid characters' }
  }
  const fetchFn = options.fetchImpl ?? fetch
  const headers = {
    'X-API-Key': token,
    Accept: 'application/json',
  }

  const meTimed = createTimedSignal(options.timeoutMs, options.signal)
  let meResponse: Response
  try {
    meResponse = await fetchFn(`${origin}/api/v1/users/me/`, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: meTimed.signal,
    })
  } catch (error) {
    meTimed.cleanup()
    const detail = error instanceof Error ? error.message : String(error)
    return { ok: false, code: 'plane/network-error', message: `Could not reach Plane server: ${detail}` }
  }
  meTimed.cleanup()

  if (!meResponse.ok) {
    return classifyHttpError(meResponse.status, false)
  }

  let rawBody: unknown
  try {
    rawBody = await meResponse.json()
  } catch {
    // Non-JSON upstream body is treated as an upstream protocol error.
    return { ok: false, code: 'plane/upstream-error', message: 'Plane API returned an invalid JSON payload', httpStatus: meResponse.status }
  }

  const parsed = parseUserProfile(rawBody)
  if (parsed === undefined) {
    return { ok: false, code: 'plane/upstream-error', message: 'Plane user profile response is missing required id or email', httpStatus: meResponse.status }
  }
  if (!parsed.isActive) {
    return { ok: false, code: 'plane/user-inactive', message: 'Plane account is inactive' }
  }

  const slug = options.workspaceSlug?.trim()
  if (slug !== undefined && slug.length > 0) {
    const wsTimed = createTimedSignal(options.timeoutMs, options.signal)
    let wsResponse: Response
    try {
      wsResponse = await fetchFn(`${origin}/api/v1/workspaces/${encodeURIComponent(slug)}/members/`, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: wsTimed.signal,
      })
    } catch (error) {
      wsTimed.cleanup()
      const detail = error instanceof Error ? error.message : String(error)
      return { ok: false, code: 'plane/network-error', message: `Could not verify Plane workspace membership: ${detail}` }
    }
    wsTimed.cleanup()
    if (!wsResponse.ok) {
      return classifyHttpError(wsResponse.status, true)
    }
  }

  return { ok: true, profile: parsed.profile }
}
