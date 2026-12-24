/** Browser-side HTTP client for `/api/plane-autopilot/*` Host routes. */
import type {
  AutopilotErrorResponse, AutopilotStateResponse, PostTicketCommentResponse, TicketDetailResponse,
} from '../types.ts'

/** One Plane project option returned by `GET /api/plane-autopilot/plane-catalog`. */
export interface PlaneCatalogProjectOption {
  readonly id: string
  readonly name: string
  readonly identifier: string
}

/** One Plane workspace and its projects returned by `GET /api/plane-autopilot/plane-catalog`. */
export interface PlaneCatalogWorkspaceOption {
  readonly slug: string
  readonly name: string
  readonly projects: readonly PlaneCatalogProjectOption[]
}

/** Response returned by `GET /api/plane-autopilot/plane-catalog`. */
export type PlaneCatalogResponse =
  | { readonly ok: true; readonly workspaces: readonly PlaneCatalogWorkspaceOption[] }
  | AutopilotErrorResponse

/** State option returned by `GET /api/plane-autopilot/plane-project`. */
export interface PlaneProjectStateOption {
  readonly id: string
  readonly name: string
  readonly group: string
}

/** Response returned by `GET /api/plane-autopilot/plane-project`. */
export type PlaneProjectMetaResponse =
  | {
    readonly ok: true
    readonly project: { readonly id: string; readonly name: string; readonly identifier: string }
    readonly states: readonly PlaneProjectStateOption[]
  }
  | AutopilotErrorResponse

/** Optional Plane workflow state ids written back for each autopilot phase. */
export interface ProjectWriteBackDraft {
  readonly analyzing: string | null
  readonly blocked: string | null
  readonly developing: string | null
  readonly done: string | null
}

/** Request payload item for `POST /api/plane-autopilot/projects`. */
export interface ProjectMappingDraft {
  readonly workspaceSlug: string
  readonly projectId: string
  readonly enabled: boolean
  readonly repositoryPath: string
  readonly triggerStateIds: readonly string[]
  readonly writeBack: ProjectWriteBackDraft
  readonly baseBranch: string
  readonly remote: string
  readonly branchTemplate: string
  readonly serialDevelopment: boolean
  readonly setupCommand: string | null
}

/** Result of any state-returning autopilot API call. */
export type AutopilotApiResult = AutopilotStateResponse | AutopilotErrorResponse

/** Result of `GET /api/plane-autopilot/ticket-detail`. */
export type TicketDetailApiResult = TicketDetailResponse | AutopilotErrorResponse

/** Result of `POST /api/plane-autopilot/comment`. */
export type PostTicketCommentApiResult = PostTicketCommentResponse | AutopilotErrorResponse

async function callJson<T>(path: string, method: 'GET' | 'POST', body?: unknown): Promise<T | AutopilotErrorResponse> {
  try {
    const response = await fetch(path, {
      method,
      credentials: 'same-origin',
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    })
    const parsed: unknown = await response.json().catch(() => undefined)
    if (typeof parsed === 'object' && parsed !== null && 'ok' in parsed) {
      return parsed as T | AutopilotErrorResponse
    }
    return { ok: false, code: 'planeAutopilot/plane-failed', message: `HTTP ${response.status}` }
  } catch (error) {
    return {
      ok: false,
      code: 'planeAutopilot/plane-failed',
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Load engine status, project mappings, and work item records.
 * @returns state response or typed error.
 */
export function fetchAutopilotState(): Promise<AutopilotApiResult> {
  return callJson<AutopilotStateResponse>('/api/plane-autopilot/state', 'GET')
}

/**
 * Trigger an immediate work item and comment poll on the Host.
 * @returns updated state response or typed error.
 */
export function pollAutopilotNow(): Promise<AutopilotApiResult> {
  return callJson<AutopilotStateResponse>('/api/plane-autopilot/poll', 'POST')
}

/**
 * Retry a failed work item from the stage that failed.
 * @param workItemId - Plane work item UUID.
 * @returns updated state response or typed error.
 */
export function retryAutopilotTicket(workItemId: string): Promise<AutopilotApiResult> {
  return callJson<AutopilotStateResponse>('/api/plane-autopilot/retry', 'POST', { workItemId })
}

/**
 * Remove a clean worktree checkout for a non-active work item.
 * @param workItemId - Plane work item UUID.
 * @returns updated state response or typed error.
 */
export function cleanupAutopilotWorktree(workItemId: string): Promise<AutopilotApiResult> {
  return callJson<AutopilotStateResponse>('/api/plane-autopilot/cleanup-worktree', 'POST', { workItemId })
}

/**
 * Fetch Plane workspaces and projects visible to the signed-in user for the settings picker.
 * @returns workspaces with projects or typed error.
 */
export function fetchPlaneCatalog(): Promise<PlaneCatalogResponse> {
  return callJson<Extract<PlaneCatalogResponse, { readonly ok: true }>>('/api/plane-autopilot/plane-catalog', 'GET')
}

/**
 * Fetch Plane project metadata and workflow states for the settings modal.
 * @param workspaceSlug - Plane workspace slug.
 * @param projectId - Plane project UUID.
 * @returns project details and states or typed error.
 */
export function fetchPlaneProjectMeta(workspaceSlug: string, projectId: string): Promise<PlaneProjectMetaResponse> {
  const query = `?workspaceSlug=${encodeURIComponent(workspaceSlug)}&projectId=${encodeURIComponent(projectId)}`
  return callJson<Extract<PlaneProjectMetaResponse, { readonly ok: true }>>(`/api/plane-autopilot/plane-project${query}`, 'GET')
}

/**
 * Validate and save the complete list of project mappings.
 * @param projects - project mapping drafts.
 * @returns updated state response or typed error.
 */
export function saveAutopilotProjects(projects: readonly ProjectMappingDraft[]): Promise<AutopilotApiResult> {
  return callJson<AutopilotStateResponse>('/api/plane-autopilot/projects', 'POST', { projects })
}

/**
 * Fetch Plane comments and agent-comment metadata for one work item.
 * @param workItemId - Plane work item UUID.
 * @returns ticket detail response or typed error.
 */
export function fetchTicketDetail(workItemId: string): Promise<TicketDetailApiResult> {
  const query = `?workItemId=${encodeURIComponent(workItemId)}`
  return callJson<TicketDetailResponse>(`/api/plane-autopilot/ticket-detail${query}`, 'GET')
}

/**
 * Post a human comment directly to a Plane work item.
 * @param workItemId - Plane work item UUID.
 * @param text - plain-text comment body.
 * @returns created comment or typed error.
 */
export function postTicketComment(workItemId: string, text: string): Promise<PostTicketCommentApiResult> {
  return callJson<PostTicketCommentResponse>('/api/plane-autopilot/comment', 'POST', { workItemId, text })
}
