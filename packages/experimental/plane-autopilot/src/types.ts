/** Records, identities, and HTTP payloads shared by the Plane Autopilot engine, its store, and its routes. */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Plane project UUID. */
export type PlaneProjectId = Branded<'PlaneProjectId'>
/** Plane workflow state UUID. */
export type PlaneStateId = Branded<'PlaneStateId'>
/** Plane work item UUID. */
export type PlaneWorkItemId = Branded<'PlaneWorkItemId'>
/** Plane comment UUID. */
export type PlaneCommentId = Branded<'PlaneCommentId'>

/** Plane work item priority. */
export type PlanePriority = 'urgent' | 'high' | 'medium' | 'low' | 'none'

/**
 * Automation phase of one work item.
 *
 * - `queued`: waiting for a slot to start or resume analysis.
 * - `analyzing`: the analyst subagent holds a slot and is working.
 * - `blocked`: the analyst asked questions; they are posted, or waiting to be posted, as a Plane comment.
 * - `ready`: the analyst found no blocking question; waiting for a slot (and repo serial lock if enabled) to develop.
 * - `developing`: the developer subagent holds a slot and is implementing in an isolated Git worktree.
 * - `done`: development finished and changes were committed and pushed to the work item's branch.
 * - `failed`: analysis, setup, development, or push failed; `retry` resumes from the failed stage.
 * - `cancelled`: the work item left its trigger states; it is queued again when it re-enters one.
 */
export type AutopilotPhase = 'queued' | 'analyzing' | 'blocked' | 'ready' | 'developing' | 'done' | 'failed' | 'cancelled'

/** Stable failure codes recorded on a `failed` work item. */
export type AutopilotFailureCode =
  | 'session-failed'
  | 'analyst-stopped'
  | 'invalid-result'
  | 'worktree-failed'
  | 'setup-failed'
  | 'developer-stopped'
  | 'tests-failed'
  | 'git-failed'
  | 'push-rejected'
  | 'push-auth-failed'

/** One question the analyst could not answer from the work item and the repository. */
export interface AnalysisQuestion {
  /** The question, in the work item's language. */
  readonly question: string
  /** Why the answer is needed to implement the work item correctly. */
  readonly reason: string
}

/** The verdict the analyst ends each analysis with. */
export type AnalysisResult =
  | {
    readonly verdict: 'clear'
    /** Short restatement of what will be built. */
    readonly summary: string
    /** Implementation steps. */
    readonly plan: readonly string[]
    /** Checks that show the work item is done. */
    readonly acceptance: readonly string[]
  }
  | {
    readonly verdict: 'blocked'
    /** Short restatement of what is understood so far. */
    readonly summary: string
    /** Blocking questions; at least one. */
    readonly questions: readonly AnalysisQuestion[]
  }

/** The delivery report the developer subagent ends its turn with. */
export interface DevelopmentResult {
  /** Whether the implementation is complete. */
  readonly status: 'completed' | 'incomplete'
  /** Summary of the changes made. */
  readonly summary: string
  /** Test or verification commands executed. */
  readonly testsRun: readonly string[]
  /** Whether the executed checks passed. */
  readonly testsPassed: boolean
  /** Commit message subject and optional body used by the Host when committing. */
  readonly commitMessage: string
}

/** Isolated Git worktree created for one work item's development. */
export interface TicketWorktree {
  /** Absolute path of the worktree checkout. */
  readonly path: string
  /** Branch checked out in this worktree. */
  readonly branch: string
  /** Base commit SHA the branch started from. */
  readonly baseCommit: string
}

/** Recorded outcome after committing and pushing a work item's branch. */
export interface TicketDelivery {
  /** Committed HEAD SHA. */
  readonly commit: string
  /** Remote ref that was pushed (e.g. `origin/plane/eng-42`). */
  readonly pushedRef: string
  /** Summary of the delivered work. */
  readonly summary: string
}

/** Optional Plane workflow state ids written back when a work item enters each autopilot phase. */
export interface ProjectWriteBackStates {
  /** State written when analysis starts (`analyzing`), or null to leave unchanged. */
  readonly analyzing: PlaneStateId | null
  /** State written when the analyst asks blocking questions (`blocked`), or null to leave unchanged. */
  readonly blocked: PlaneStateId | null
  /** State written when development starts (`developing`), or null to leave unchanged. */
  readonly developing: PlaneStateId | null
  /** State written when development is committed and pushed (`done`), or null to leave unchanged. */
  readonly done: PlaneStateId | null
}

/** One Plane project the engine watches, with the local repository its work items are analyzed and developed in. */
export interface ProjectMapping {
  readonly projectId: PlaneProjectId
  /** Plane workspace slug the project belongs to. */
  readonly workspaceSlug: string
  /** Project key prefix, such as `ENG`; empty when Plane reports none. */
  readonly identifier: string
  /** Project display name. */
  readonly name: string
  /** Whether the engine polls this project. */
  readonly enabled: boolean
  /** Absolute path of the local Git repository root. */
  readonly repositoryPath: string
  /** Workflow states whose work items the engine takes over; at least one. */
  readonly triggerStateIds: readonly PlaneStateId[]
  /** Optional workflow states written back to Plane on phase transitions. */
  readonly writeBack: ProjectWriteBackStates
  /** Remote branch name new development branches start from (e.g. `main`). */
  readonly baseBranch: string
  /** Git remote name used for fetch and push (e.g. `origin`). */
  readonly remote: string
  /** Branch name template supporting `{key}` (e.g. `plane/{key}`). */
  readonly branchTemplate: string
  /** When true, at most one work item develops in this repository at a time. */
  readonly serialDevelopment: boolean
  /** Optional shell command run inside a newly created worktree (e.g. `pnpm install --frozen-lockfile`). */
  readonly setupCommand: string | null
  /** Whether the first poll after enabling recorded the work items already in a trigger state. */
  readonly baselineTaken: boolean
  /** Work items that were in a trigger state before the mapping was enabled; skipped until they leave it. */
  readonly baselineWorkItemIds: readonly PlaneWorkItemId[]
}

/** One work item the engine took over. */
export interface TicketRecord {
  readonly workItemId: PlaneWorkItemId
  readonly projectId: PlaneProjectId
  readonly workspaceSlug: string
  /** Human-readable key such as `ENG-42`. */
  readonly key: string
  readonly title: string
  /** Plain-text description as last polled. */
  readonly description: string
  readonly priority: PlanePriority
  /** Plane state as last polled. */
  readonly stateId: PlaneStateId
  /** Browser URL of the work item. */
  readonly url: string
  readonly phase: AutopilotPhase
  /** The work item's own root Session, which is attached to no Workspace. */
  readonly rootSessionId: SessionId
  /** The analyst subagent's Session once started. */
  readonly analystSessionId: SessionId | null
  /** The developer subagent's Session once started. */
  readonly developerSessionId: SessionId | null
  /** Isolated worktree created for development, or null before development / after cleanup. */
  readonly worktree: TicketWorktree | null
  /** Text the next active subagent receives when it gets a slot. */
  readonly pendingInput: readonly string[]
  /** Whether the current subagent was already asked once to repeat a missing or invalid result block. */
  readonly correctionSent: boolean
  /** Whether the work item left its trigger states while a subagent was working. */
  readonly cancelRequested: boolean
  /** The latest valid analysis verdict. */
  readonly analysis: AnalysisResult | null
  /** The latest valid development result. */
  readonly development: DevelopmentResult | null
  /** Final commit and push outcome when done. */
  readonly delivery: TicketDelivery | null
  /** Number of question comments the analyst produced. */
  readonly questionRound: number
  /** Comment body waiting to be posted; retried on every comment poll until Plane accepts it. */
  readonly pendingComment: string | null
  /** Comments this engine posted; never treated as replies even if edited. */
  readonly agentCommentIds: readonly PlaneCommentId[]
  /** Creation time (ISO-8601) of the newest comment already handled; later human comments are replies. */
  readonly lastCommentAt: string | null
  readonly failure: { readonly code: AutopilotFailureCode; readonly message: string } | null
  /** Epoch milliseconds when the record was last queued; orders the queue after priority. */
  readonly queuedAt: number
  readonly createdAt: number
  readonly updatedAt: number
}

/** Engine status reported by `GET /api/plane-autopilot/state`. */
export interface AutopilotStatus {
  /** Whether a Plane binding is configured on the Host. */
  readonly connected: boolean
  /** Epoch milliseconds of the last completed work item poll, or null. */
  readonly lastPollAt: number | null
  /** Message of the last poll failure, cleared by the next successful poll. */
  readonly lastError: string | null
  /** Configured maximum of work items analyzed or developed at once. */
  readonly maxActiveTickets: number
}

/** Response body of `GET /api/plane-autopilot/state`. */
export interface AutopilotStateResponse {
  readonly ok: true
  readonly status: AutopilotStatus
  readonly projects: readonly ProjectMapping[]
  readonly tickets: readonly TicketRecord[]
}

/** One Plane comment returned for a work item detail view. */
export interface TicketCommentItem {
  readonly id: PlaneCommentId
  /** Plain-text comment body. */
  readonly text: string
  /** Creation time, ISO-8601. */
  readonly createdAt: string
  /** Author display name, or empty string when omitted by Plane. */
  readonly author: string
  /** Whether this comment was posted by the autopilot engine. */
  readonly isAgent: boolean
}

/** Response body of `GET /api/plane-autopilot/ticket-detail`. */
export interface TicketDetailResponse {
  readonly ok: true
  readonly comments: readonly TicketCommentItem[]
  /** Non-null when Plane comments could not be loaded (e.g. disconnected or API error). */
  readonly commentsError: string | null
  /** Configured agent comment prefix so the client can strip it cleanly for display. */
  readonly commentPrefix: string
}

/** Response body of `POST /api/plane-autopilot/comment`. */
export interface PostTicketCommentResponse {
  readonly ok: true
  readonly comment: TicketCommentItem
}

/** Error body of every Plane Autopilot route. */
export interface AutopilotErrorResponse {
  readonly ok: false
  readonly code: AutopilotRouteErrorCode
  readonly message: string
}

/** Route error codes. */
export type AutopilotRouteErrorCode =
  | 'planeAutopilot/not-connected'
  | 'planeAutopilot/invalid-request'
  | 'planeAutopilot/invalid-mapping'
  | 'planeAutopilot/not-found'
  | 'planeAutopilot/conflict'
  | 'planeAutopilot/plane-failed'
  | 'planeAutopilot/git-failed'
