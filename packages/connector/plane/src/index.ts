/** Host entry for the default Plane plugin, exposing `/api/plane/dashboard`. */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-authentication-plane'
import { fetchPlaneDashboard } from './dashboard-client.ts'
import type { PlaneDashboardResponse } from './types.ts'

export type {
  PlaneDashboardResponse,
  PlanePriority,
  PlaneProjectSummary,
  PlaneStateGroup,
  PlaneWorkItemState,
  PlaneWorkItemSummary,
  PlaneWorkspaceSummary,
} from './types.ts'
export { fetchPlaneDashboard, type FetchPlaneDashboardOptions } from './dashboard-client.ts'

/** Stable Cordis plugin name. */
export const name = 'plane'
/** Required Host services: Connection for `/api/plane/dashboard` and PlaneAuth for Host-stored credentials. */
export const inject = ['connection', 'planeAuth']

/** Authenticated Host route returning the user's Plane dashboard hierarchy. */
export const PLANE_DASHBOARD_API_PATH = '/api/plane/dashboard'

/** Plugin configuration for the Plane dashboard Host service. */
export interface Config {
  /** Per-request timeout in milliseconds for Plane API requests; default 15000. */
  requestTimeoutMs: number
}

/** Validate Plane dashboard configuration. */
export const Config: z<Partial<Config>, Config> = z.object({
  requestTimeoutMs: z.natural().min(500).max(120_000).default(15_000),
})

function jsonResponse(status: number, body: PlaneDashboardResponse): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

/**
 * Register the authenticated `/api/plane/dashboard` route on Connection's exact Fetch channel.
 * @param ctx - Host plugin context with `connection` and `planeAuth`.
 * @param config - validated {@link Config}.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = Config(config)
  ctx.effect(() => ctx.connection.fetch.register({
    path: PLANE_DASHBOARD_API_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    async fetch(request) {
      const binding = ctx.planeAuth.getBinding()
      if (binding === undefined) {
        return jsonResponse(400, {
          ok: false,
          code: 'plane/not-connected',
          message: 'Plane Personal Access Token is not configured yet.',
        })
      }
      const url = new URL(request.url, 'http://dsh.invalid')
      const querySlug = url.searchParams.get('workspaceSlug')?.trim()
      const workspaceSlug = querySlug || ctx.planeAuth.getStatus().workspaceSlug || undefined
      const result = await fetchPlaneDashboard({
        origin: binding.origin,
        pat: binding.pat,
        user: binding.profile,
        workspaceSlug,
        timeoutMs: resolved.requestTimeoutMs,
        signal: request.signal,
      })
      const status = result.ok
        ? 200
        : result.code === 'plane/pat-invalid'
          ? 401
          : 502
      return jsonResponse(status, result)
    },
  }), 'plane: dashboard route')
}
