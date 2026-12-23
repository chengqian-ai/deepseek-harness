/** Plane Personal Access Token authentication provider, login page, and Settings API routes. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-credentials'
import type { ConnectionTrustRequest } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { renderPlaneLoginPage, sanitizeReturnTo } from './login-page.ts'
import { PlaneAuth, type StoredPlaneBinding } from './plane-auth.ts'
import { normalizePlaneOrigin, verifyPlanePat } from './plane-client.ts'
import type { PlaneAuthStatus, PlaneLoginResponse, PlaneSettingsResponse } from './types.ts'

export type {
  PlaneAuthErrorCode,
  PlaneAuthStatus,
  PlaneLoginResponse,
  PlaneSettingsResponse,
  PlaneUserProfile,
  PlaneVerifyResult,
} from './types.ts'
export { normalizePlaneOrigin, verifyPlanePat, type VerifyPlanePatOptions } from './plane-client.ts'
export { maskPlanePat, PlaneAuth, type PlaneAuthOptions, type StoredPlaneBinding, type VerifiedPlaneCookie } from './plane-auth.ts'
export { renderPlaneLoginPage, sanitizeReturnTo, type PlaneLoginPageOptions } from './login-page.ts'

/** Stable Cordis plugin name. */
export const name = 'host-authentication-plane'
/** Required Host services for request admission and credential persistence. */
export const inject = ['connection', 'connection.authentication', 'credentials']

/** Route paths owned by the Plane authentication plugin. */
export const PLANE_LOGIN_PATH = '/auth/plane/login'
export const PLANE_LOGOUT_PATH = '/auth/plane/logout'
export const PLANE_STATUS_API_PATH = '/api/plane-auth/status'
export const PLANE_CONFIGURE_API_PATH = '/api/plane-auth/configure'
export const PLANE_TEST_API_PATH = '/api/plane-auth/test'
export const PLANE_DISCONNECT_API_PATH = '/api/plane-auth/disconnect'

const MAX_LOGIN_BODY_BYTES = 16 * 1024

/** Configuration for the Plane PAT authentication plugin. */
export interface Config {
  /** Optional fixed Plane origin URL (e.g. `https://plane-dev.idadt-tech.com`). When set, locks the origin in UI. */
  planeOrigin?: string
  /** Optional Plane workspace slug; when set, membership in that workspace is verified during PAT checks. */
  workspaceSlug?: string
  /** Browser session cookie lifetime in days; default 30. */
  cookieMaxAgeDays: number
  /** Timeout in milliseconds for Plane API verification requests; default 10000. */
  requestTimeoutMs: number
  /** Whether unauthenticated browser HTML requests to `/` redirect to `/auth/plane/login`; default true. */
  loginPageEnabled: boolean
}

type ResolvedConfig = Config & Required<Pick<Config, 'cookieMaxAgeDays' | 'requestTimeoutMs' | 'loginPageEnabled'>>

/** Validate Plane authentication plugin configuration. */
export const Config: z<Partial<Config>, ResolvedConfig> = z.object({
  planeOrigin: z.string().default(''),
  workspaceSlug: z.string().default(''),
  cookieMaxAgeDays: z.natural().min(1).default(30),
  requestTimeoutMs: z.natural().min(500).max(120_000).default(10_000),
  loginPageEnabled: z.boolean().default(true),
})

/** Host service exposing the active Plane PAT binding and status to other plugins (such as future Plane webhooks). */
export class PlaneAuthService extends Service {
  /**
   * @param ctx - plugin context providing `ctx.planeAuth`.
   * @param auth - underlying Plane authentication manager.
   */
  constructor(ctx: Context, private readonly auth: PlaneAuth) {
    super(ctx, 'planeAuth')
  }

  /** Safe status snapshot without raw credentials. */
  getStatus(): PlaneAuthStatus {
    return this.auth.getStatus()
  }

  /** Host-only stored Plane binding (includes PAT for server-side Plane API calls). */
  getBinding(): StoredPlaneBinding | undefined {
    return this.auth.getBinding()
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Plane PAT authentication and binding state for Host plugins. */
    planeAuth: PlaneAuthService
  }
}

function writeJson(response: ServerResponse, status: number, body: unknown, extraHeaders?: Record<string, string>): void {
  const payload = JSON.stringify(body)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  })
  response.end(payload)
}

function jsonResponse(status: number, body: PlaneSettingsResponse): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of request) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer)
    total += buf.length
    if (total > MAX_LOGIN_BODY_BYTES) return undefined
    chunks.push(buf)
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined
  } catch {
    // Invalid JSON body is reported as a 400 bad request by the caller.
    return undefined
  }
}

function prefersChinese(acceptLanguage: string | undefined): boolean {
  if (acceptLanguage === undefined) return false
  return /\bzh\b/i.test(acceptLanguage)
}

function acceptsHtml(accept: string | undefined): boolean {
  if (accept === undefined) return false
  return accept.includes('text/html')
}

function resolveRequestedOrigin(auth: PlaneAuth, requested: unknown):
  | { readonly ok: true; readonly origin: string }
  | { readonly ok: false; readonly code: 'plane/origin-missing' | 'plane/origin-invalid' | 'plane/origin-locked'; readonly message: string } {
  const lockedOrigin = auth.originLocked ? auth.activeOrigin : undefined
  const provided = typeof requested === 'string' ? requested.trim() : ''
  if (lockedOrigin !== undefined) {
    if (provided.length > 0) {
      const normalized = normalizePlaneOrigin(provided)
      if (normalized !== lockedOrigin) {
        return { ok: false, code: 'plane/origin-locked', message: 'Plane server URL is locked by Host configuration' }
      }
    }
    return { ok: true, origin: lockedOrigin }
  }
  const candidate = provided.length > 0 ? provided : (auth.activeOrigin ?? '')
  if (candidate.length === 0) {
    return { ok: false, code: 'plane/origin-missing', message: 'Plane server URL is required' }
  }
  const normalized = normalizePlaneOrigin(candidate)
  if (normalized === undefined) {
    return { ok: false, code: 'plane/origin-invalid', message: 'Plane server URL must be a valid HTTP(S) origin without path or query' }
  }
  return { ok: true, origin: normalized }
}

/**
 * Mount the Plane PAT authentication provider, login page, and authenticated Settings API routes.
 * @param ctx - plugin context with Connection, ConnectionAuthentication, and Credentials.
 * @param config - validated {@link Config}.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const resolved = Config(config)
  const rawOrigin = resolved.planeOrigin?.trim() ?? ''
  let configuredOrigin: string | undefined
  if (rawOrigin.length > 0) {
    configuredOrigin = normalizePlaneOrigin(rawOrigin)
    if (configuredOrigin === undefined) {
      throw new Error(`host-authentication-plane: invalid planeOrigin "${rawOrigin}"`)
    }
  }
  const workspaceSlug = resolved.workspaceSlug?.trim() || undefined

  const auth = await PlaneAuth.create({
    ctx,
    credentials: ctx.credentials,
    configuredOrigin,
    workspaceSlug,
    cookieMaxAgeDays: resolved.cookieMaxAgeDays,
  })
  ctx.plugin(PlaneAuthService, auth)

  ctx.connection.authentication.register({
    authenticate(request) {
      const secure = ctx.get('webServer')?.protocol === 'https:'
      return auth.authenticateRequest(request, secure)
    },
  })

  // Authenticated Settings API routes (owner-only via Connection's exact Fetch registry).
  ctx.effect(() => ctx.connection.fetch.register({
    path: PLANE_STATUS_API_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch() {
      return Promise.resolve(jsonResponse(200, { ok: true, status: auth.getStatus() }))
    },
  }), 'authentication-plane: status route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: PLANE_CONFIGURE_API_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      let body: unknown
      try {
        body = await request.json()
      } catch {
        // Malformed JSON rejected cleanly with 400.
        return jsonResponse(400, { ok: false, code: 'plane/bad-request', message: 'Invalid JSON request body' })
      }
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        return jsonResponse(400, { ok: false, code: 'plane/bad-request', message: 'Request body must be a JSON object' })
      }
      const record = body as Record<string, unknown>
      const originResolution = resolveRequestedOrigin(auth, record.origin)
      if (!originResolution.ok) {
        return jsonResponse(400, { ok: false, code: originResolution.code, message: originResolution.message })
      }
      const pat = typeof record.pat === 'string' ? record.pat.trim() : ''
      if (pat.length === 0) {
        return jsonResponse(400, { ok: false, code: 'plane/pat-required', message: 'Plane Personal Access Token is required' })
      }
      const verified = await verifyPlanePat(originResolution.origin, pat, {
        workspaceSlug,
        timeoutMs: resolved.requestTimeoutMs,
        signal: request.signal,
      })
      if (!verified.ok) {
        const status = verified.code === 'plane/pat-invalid' || verified.code === 'plane/user-inactive'
          ? 401
          : verified.code === 'plane/workspace-forbidden'
            ? 403
            : verified.code === 'plane/rate-limited'
              ? 429
              : 502
        return jsonResponse(status, { ok: false, code: verified.code, message: verified.message, status: auth.getStatus() })
      }
      const status = await auth.saveBinding(originResolution.origin, pat, verified.profile)
      return jsonResponse(200, { ok: true, status })
    },
  }), 'authentication-plane: configure route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: PLANE_TEST_API_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      const binding = auth.getBinding()
      if (binding === undefined) {
        return jsonResponse(400, { ok: false, code: 'plane/not-connected', message: 'No Plane Personal Access Token is configured', status: auth.getStatus() })
      }
      const verified = await verifyPlanePat(binding.origin, binding.pat, {
        workspaceSlug,
        timeoutMs: resolved.requestTimeoutMs,
        signal: request.signal,
      })
      if (!verified.ok) {
        const status = verified.code === 'plane/pat-invalid' || verified.code === 'plane/user-inactive'
          ? 401
          : verified.code === 'plane/workspace-forbidden'
            ? 403
            : verified.code === 'plane/rate-limited'
              ? 429
              : 502
        return jsonResponse(status, { ok: false, code: verified.code, message: verified.message, status: auth.getStatus() })
      }
      const status = await auth.saveBinding(binding.origin, binding.pat, verified.profile)
      return jsonResponse(200, { ok: true, status })
    },
  }), 'authentication-plane: test route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: PLANE_DISCONNECT_API_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch() {
      const status = await auth.clearBinding(false)
      return jsonResponse(200, { ok: true, status })
    },
  }), 'authentication-plane: disconnect route')

  // WebServer login page, PAT exchange endpoint, logout, and unauthenticated `/` redirect.
  ctx.inject(['webServer'], (webCtx) => {
    if (resolved.loginPageEnabled) {
      webCtx.on('webserver/request', async (request, response, next) => {
        const facts: ConnectionTrustRequest = request
        if (facts.socket?.destroyed || response.destroyed || facts.signal?.aborted) return
        if (request.method !== 'GET' || !acceptsHtml(request.headers.accept)) {
          await next()
          return
        }
        const url = new URL(request.url ?? '/', 'http://dsh.invalid')
        // Preserve launch-token exchange (`/?token=...`) and non-root paths.
        if (url.pathname !== '/' || url.searchParams.has('token')) {
          await next()
          return
        }
        const admission = webCtx.connection.admit(request)
        if ('peer' in admission) {
          await next()
          return
        }
        if (admission.rejection === 403) {
          await next()
          return
        }
        const returnTo = sanitizeReturnTo(url.pathname + url.search)
        const target = returnTo === '/'
          ? PLANE_LOGIN_PATH
          : `${PLANE_LOGIN_PATH}?returnTo=${encodeURIComponent(returnTo)}`
        response.writeHead(302, { Location: target, 'Cache-Control': 'no-store' })
        response.end()
      })
    }

    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: PLANE_LOGIN_PATH,
      auth: 'anonymous',
      async handler(request, response) {
        const facts: ConnectionTrustRequest = request
        if (facts.socket?.destroyed || response.destroyed || facts.signal?.aborted) return
        const secure = webCtx.webServer.protocol === 'https:'
        if (request.method === 'GET') {
          const url = new URL(request.url ?? PLANE_LOGIN_PATH, 'http://dsh.invalid')
          const returnTo = sanitizeReturnTo(url.searchParams.get('returnTo'))
          if (auth.authenticateRequest(request, secure) !== undefined) {
            response.writeHead(302, { Location: returnTo, 'Cache-Control': 'no-store' })
            response.end()
            return
          }
          const html = renderPlaneLoginPage({
            origin: auth.activeOrigin ?? null,
            originLocked: auth.originLocked,
            returnTo,
            zh: prefersChinese(request.headers['accept-language']),
          })
          response.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          })
          response.end(html)
          return
        }
        if (request.method !== 'POST') {
          response.writeHead(405, { Allow: 'GET, POST', 'Cache-Control': 'no-store' })
          response.end()
          return
        }
        const body = await readJsonBody(request)
        if (body === undefined) {
          const payload: PlaneLoginResponse = { ok: false, code: 'plane/bad-request', message: 'Invalid JSON request body' }
          writeJson(response, 400, payload)
          return
        }
        const originResolution = resolveRequestedOrigin(auth, body.origin)
        if (!originResolution.ok) {
          const payload: PlaneLoginResponse = { ok: false, code: originResolution.code, message: originResolution.message }
          writeJson(response, 400, payload)
          return
        }
        const pat = typeof body.pat === 'string' ? body.pat.trim() : ''
        if (pat.length === 0) {
          const payload: PlaneLoginResponse = { ok: false, code: 'plane/pat-required', message: 'Plane Personal Access Token is required' }
          writeJson(response, 400, payload)
          return
        }
        const verified = await verifyPlanePat(originResolution.origin, pat, {
          workspaceSlug,
          timeoutMs: resolved.requestTimeoutMs,
          signal: facts.signal,
        })
        if (!verified.ok) {
          const status = verified.code === 'plane/pat-invalid' || verified.code === 'plane/user-inactive'
            ? 401
            : verified.code === 'plane/workspace-forbidden'
              ? 403
              : verified.code === 'plane/rate-limited'
                ? 429
                : 502
          const payload: PlaneLoginResponse = { ok: false, code: verified.code, message: verified.message }
          writeJson(response, status, payload)
          return
        }
        await auth.saveBinding(originResolution.origin, pat, verified.profile)
        const cookie = auth.issueSessionCookie(request, secure, verified.profile)
        const redirectTo = sanitizeReturnTo(typeof body.returnTo === 'string' ? body.returnTo : '/')
        const payload: PlaneLoginResponse = { ok: true, profile: verified.profile, redirectTo }
        writeJson(response, 200, payload, cookie === undefined ? undefined : { 'Set-Cookie': cookie })
      },
    }), 'authentication-plane: login route')

    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: PLANE_LOGOUT_PATH,
      auth: 'anonymous',
      async handler(request, response) {
        if (request.method !== 'POST') {
          response.writeHead(405, { Allow: 'POST', 'Cache-Control': 'no-store' })
          response.end()
          return
        }
        const secure = webCtx.webServer.protocol === 'https:'
        await auth.revokeRequestSession(request, secure)
        const cookie = auth.clearSessionCookie(request, secure)
        writeJson(response, 200, { ok: true }, cookie === undefined ? undefined : { 'Set-Cookie': cookie })
      },
    }), 'authentication-plane: logout route')
  })

  ctx.on('webserver/entry-url', (baseUrl, entries) => {
    entries.push({ label: 'dsh web', url: new URL(PLANE_LOGIN_PATH, baseUrl).toString(), open: true })
  })
}
