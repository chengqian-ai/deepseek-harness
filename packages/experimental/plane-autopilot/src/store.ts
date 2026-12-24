/** The `plane_autopilot` storage domain: project mappings and the work items the engine took over. */
import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SessionId } from '@deepseek-ai/dsh-session'
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import { analysisResultSchema, developmentResultSchema } from './result.ts'
import type {
  PlaneCommentId, PlaneProjectId, PlaneStateId, PlaneWorkItemId, ProjectMapping, TicketRecord,
} from './types.ts'

const projectId = z.string().min(1).transform(value => brandString<PlaneProjectId>(value))
const stateId = z.string().min(1).transform(value => brandString<PlaneStateId>(value))
const workItemId = z.string().min(1).transform(value => brandString<PlaneWorkItemId>(value))
const commentId = z.string().min(1).transform(value => brandString<PlaneCommentId>(value))
const sessionId = z.string().min(1).transform(value => SessionId(value))

const writeBackSchema = z.object({
  analyzing: stateId.nullable().default(null),
  blocked: stateId.nullable().default(null),
  developing: stateId.nullable().default(null),
  done: stateId.nullable().default(null),
}).default({ analyzing: null, blocked: null, developing: null, done: null })

const projectSchema = z.object({
  projectId,
  workspaceSlug: z.string().min(1),
  identifier: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  repositoryPath: z.string().min(1),
  triggerStateIds: z.array(stateId).min(1),
  writeBack: writeBackSchema,
  baseBranch: z.string().min(1).default('main'),
  remote: z.string().min(1).default('origin'),
  branchTemplate: z.string().min(1).default('plane/{key}'),
  serialDevelopment: z.boolean().default(false),
  setupCommand: z.string().nullable().default(null),
  baselineTaken: z.boolean(),
  baselineWorkItemIds: z.array(workItemId),
})

const ticketSchema = z.object({
  workItemId,
  projectId,
  workspaceSlug: z.string().min(1),
  key: z.string(),
  title: z.string(),
  description: z.string(),
  priority: z.enum(['urgent', 'high', 'medium', 'low', 'none']),
  stateId,
  url: z.string(),
  phase: z.enum(['queued', 'analyzing', 'blocked', 'ready', 'developing', 'done', 'failed', 'cancelled']),
  rootSessionId: sessionId,
  analystSessionId: sessionId.nullable(),
  developerSessionId: sessionId.nullable().default(null),
  worktree: z.object({
    path: z.string().min(1),
    branch: z.string().min(1),
    baseCommit: z.string().min(1),
  }).nullable().default(null),
  pendingInput: z.array(z.string()),
  correctionSent: z.boolean(),
  cancelRequested: z.boolean(),
  analysis: analysisResultSchema.nullable(),
  development: developmentResultSchema.nullable().default(null),
  delivery: z.object({
    commit: z.string().min(1),
    pushedRef: z.string().min(1),
    summary: z.string(),
  }).nullable().default(null),
  questionRound: z.number().int().nonnegative(),
  pendingComment: z.string().nullable(),
  agentCommentIds: z.array(commentId),
  lastCommentAt: z.string().nullable(),
  failure: z.object({
    code: z.enum([
      'session-failed', 'analyst-stopped', 'invalid-result',
      'worktree-failed', 'setup-failed', 'developer-stopped',
      'tests-failed', 'git-failed', 'push-rejected', 'push-auth-failed',
    ]),
    message: z.string(),
  }).nullable(),
  queuedAt: z.number(),
  createdAt: z.number(),
  updatedAt: z.number(),
})

/** Storage domain declaration; tables are keyed by Plane project id and work item id. */
export const planeAutopilotDomain = defineDomain({
  name: 'plane_autopilot',
  version: 1,
  tables: {
    projects: domainTable<string, ProjectMapping>(projectSchema),
    tickets: domainTable<string, TicketRecord>(ticketSchema),
  },
})

/** Open handle type of {@link planeAutopilotDomain}. */
export type PlaneAutopilotDomain = Domain<typeof planeAutopilotDomain>

/** Durable record access the engine needs; the storage domain implements it in production. */
export interface AutopilotStore {
  /** Every stored project mapping. */
  projects(): ProjectMapping[]
  /** Every stored work item. */
  tickets(): TicketRecord[]
  /**
   * Persist one project mapping.
   * @param mapping - the complete mapping.
   */
  putProject(mapping: ProjectMapping): Promise<void>
  /**
   * Delete one project mapping; its work items stay.
   * @param id - project id.
   */
  deleteProject(id: PlaneProjectId): Promise<void>
  /**
   * Persist one work item.
   * @param ticket - the complete record.
   */
  putTicket(ticket: TicketRecord): Promise<void>
}

/**
 * Adapt an open storage domain to {@link AutopilotStore}.
 * @param domain - open `plane_autopilot` domain.
 * @returns the store.
 */
export function domainStore(domain: PlaneAutopilotDomain): AutopilotStore {
  return {
    projects: () => [...domain.table('projects').entries()].map(([, value]) => value),
    tickets: () => [...domain.table('tickets').entries()].map(([, value]) => value),
    putProject: mapping => domain.table('projects').put(mapping.projectId, mapping),
    deleteProject: async (id) => { await domain.table('projects').delete(id) },
    putTicket: ticket => domain.table('tickets').put(ticket.workItemId, ticket),
  }
}
