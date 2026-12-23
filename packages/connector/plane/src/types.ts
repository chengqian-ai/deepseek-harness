/** Shared Host-to-Client data contracts for the Plane Dashboard plugin. */
import type { PlaneUserProfile } from '@deepseek-ai/dsh-host-authentication-plane/types'

/** Plane workflow state group. */
export type PlaneStateGroup = 'backlog' | 'unstarted' | 'started' | 'completed' | 'cancelled' | 'unknown'

/** Plane work item priority. */
export type PlanePriority = 'urgent' | 'high' | 'medium' | 'low' | 'none'

/** Resolved workflow state attached to a Plane work item. */
export interface PlaneWorkItemState {
  /** State UUID when known. */
  readonly id: string
  /** Display label (e.g. `In Progress`, `Todo`, `Done`). */
  readonly name: string
  /** Hex color string from Plane (e.g. `#3b82f6`). */
  readonly color: string
  /** Workflow group used for filtering and summary counts. */
  readonly group: PlaneStateGroup
}

/** One Plane work item (issue) projected for the Dashboard. */
export interface PlaneWorkItemSummary {
  /** Work item UUID. */
  readonly id: string
  /** Human-readable key such as `ENG-42` (or `#42` when project identifier is absent). */
  readonly key: string
  /** Sequence number within the project. */
  readonly sequenceId: number | null
  /** Work item title. */
  readonly name: string
  /** Plain-text description excerpt when available. */
  readonly description: string
  /** Priority level. */
  readonly priority: PlanePriority
  /** Resolved workflow state. */
  readonly state: PlaneWorkItemState
  /** Whether the currently signed-in Plane user is in `assignees`. */
  readonly assignedToMe: boolean
  /** Whether the currently signed-in Plane user created this work item. */
  readonly createdByMe: boolean
  /** ISO-8601 updated timestamp string, or null. */
  readonly updatedAt: string | null
  /** Direct browser URL to open this work item in Plane. */
  readonly url: string
}

/** One Plane project with its projected work items. */
export interface PlaneProjectSummary {
  /** Project UUID. */
  readonly id: string
  /** Project display name. */
  readonly name: string
  /** Short project key prefix (e.g. `ENG`). */
  readonly identifier: string
  /** Project description. */
  readonly description: string
  /** Work items inside this project. */
  readonly workItems: readonly PlaneWorkItemSummary[]
}

/** One Plane workspace containing its projects and work items. */
export interface PlaneWorkspaceSummary {
  /** Workspace UUID (or slug when synthesized from a configured slug). */
  readonly id: string
  /** Workspace URL slug. */
  readonly slug: string
  /** Workspace display name. */
  readonly name: string
  /** Projects inside this workspace. */
  readonly projects: readonly PlaneProjectSummary[]
}

/** Complete JSON response returned by `GET /api/plane/dashboard`. */
export type PlaneDashboardResponse =
  | {
    readonly ok: true
    readonly origin: string
    readonly user: PlaneUserProfile
    readonly workspaces: readonly PlaneWorkspaceSummary[]
    /** True when the Plane server did not expose a workspace listing endpoint and no workspace slug was supplied. */
    readonly needsWorkspaceSlug: boolean
    readonly fetchedAt: number
  }
  | {
    readonly ok: false
    readonly code: 'plane/not-connected' | 'plane/pat-invalid' | 'plane/network-error' | 'plane/upstream-error'
    readonly message: string
  }
