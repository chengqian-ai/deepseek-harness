import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SessionId } from '@deepseek-ai/dsh-session'
import { defaultTabForTicket, filterTickets, resolveSessionTarget } from '../src/client/filters.ts'
import { en, zh } from '../src/client/locales.ts'
import { collectTicketSubagents, descendantsOfSession, type SubagentRegistrySnapshot } from '../src/client/subagents.ts'
import { resolveLatestAgentComment, stripCommentPrefix } from '../src/client/TicketDetailDrawer.tsx'
import type { PlaneCommentId, PlaneProjectId, PlaneStateId, PlaneWorkItemId, TicketCommentItem, TicketRecord } from '../src/types.ts'

function makeTicket(overrides: Partial<TicketRecord> = {}): TicketRecord {
  return {
    workItemId: brandString<PlaneWorkItemId>('wi-1'),
    projectId: brandString<PlaneProjectId>('proj-1'),
    workspaceSlug: 'acme',
    key: 'ENG-42',
    title: 'Add CSV export',
    description: '',
    priority: 'high',
    stateId: brandString<PlaneStateId>('st-todo'),
    url: 'https://plane.test/acme/projects/proj-1/issues/wi-1',
    phase: 'blocked',
    rootSessionId: SessionId('plane-wi-1'),
    analystSessionId: SessionId('plane-wi-1-analyst-12345678'),
    developerSessionId: null,
    worktree: null,
    pendingInput: [],
    correctionSent: false,
    cancelRequested: false,
    analysis: null,
    development: null,
    delivery: null,
    questionRound: 1,
    pendingComment: null,
    agentCommentIds: [],
    lastCommentAt: null,
    failure: null,
    queuedAt: 1000,
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  }
}

describe('PlaneAutopilotPage helpers', () => {
  it('filters tickets by phase group, project, priority, and search query', () => {
    const blocked = makeTicket({ workItemId: brandString<PlaneWorkItemId>('w1'), key: 'ENG-1', title: 'CSV export', phase: 'blocked', priority: 'urgent' })
    const developing = makeTicket({
      workItemId: brandString<PlaneWorkItemId>('w2'),
      projectId: brandString<PlaneProjectId>('proj-2'),
      key: 'WEB-2',
      title: 'Dark mode',
      phase: 'developing',
      priority: 'medium',
      worktree: { path: '/repo/.agents/worktrees/plane-web-2', branch: 'plane/web-2', baseCommit: 'abc' },
    })
    const done = makeTicket({ workItemId: brandString<PlaneWorkItemId>('w3'), key: 'ENG-3', title: 'Fix login', phase: 'done', priority: 'low' })
    const all = [blocked, developing, done]

    expect(filterTickets(all, { group: 'blocked', projectId: 'all', priority: 'all', query: '' }).map(t => t.key)).toEqual(['ENG-1'])
    expect(filterTickets(all, { group: 'active', projectId: 'all', priority: 'all', query: '' }).map(t => t.key)).toEqual(['WEB-2'])
    expect(filterTickets(all, { group: 'done', projectId: 'all', priority: 'all', query: '' }).map(t => t.key)).toEqual(['ENG-3'])
    expect(filterTickets(all, { group: 'all', projectId: 'proj-2', priority: 'all', query: '' }).map(t => t.key)).toEqual(['WEB-2'])
    expect(filterTickets(all, { group: 'all', projectId: 'all', priority: 'urgent', query: '' }).map(t => t.key)).toEqual(['ENG-1'])
    expect(filterTickets(all, { group: 'all', projectId: 'all', priority: 'all', query: 'plane/web-2' }).map(t => t.key)).toEqual(['WEB-2'])
  })

  it('picks the most relevant default session tab and resolves SessionTarget', () => {
    const blocked = makeTicket({ phase: 'blocked' })
    expect(defaultTabForTicket(blocked)).toBe('analyst')
    expect(resolveSessionTarget(blocked, 'analyst')).toEqual({
      parentSessionId: blocked.rootSessionId,
      childSessionId: blocked.analystSessionId,
      mode: 'continuable',
    })
    expect(resolveSessionTarget(blocked, 'developer')).toBeNull()
    expect(resolveSessionTarget(blocked, 'root')).toBe(blocked.rootSessionId)

    const developing = makeTicket({
      phase: 'developing',
      developerSessionId: SessionId('plane-wi-1-developer-deadbeef'),
    })
    expect(defaultTabForTicket(developing)).toBe('developer')
    expect(resolveSessionTarget(developing, 'developer')).toEqual({
      parentSessionId: developing.rootSessionId,
      childSessionId: developing.developerSessionId,
      mode: 'continuable',
    })
  })

  it('keeps zh and en locale dictionaries aligned with non-empty strings', () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      expect(en[key].trim().length).toBeGreaterThan(0)
      expect(zh[key].trim().length).toBeGreaterThan(0)
    }
  })

  it('collects nested subagents, tracks running status, and falls back to ticket-owned children', () => {
    const ticket = makeTicket({ phase: 'analyzing' })
    const analystId = ticket.analystSessionId!
    const explorerId = SessionId('plane-wi-1-explore-aaa11111')
    const externalId = SessionId('plane-wi-1-external-bbb22222')

    const snapshot: SubagentRegistrySnapshot = {
      projections: {
        [analystId]: {
          state: 'ready',
          error: null,
          values: {
            subagentCatalog: [
              { id: explorerId, label: 'Inspect iOS repo', mode: 'one-shot', createdAt: 1500 },
              { id: externalId, name: 'ext-job', label: 'External job', mode: 'external', createdAt: 1600 },
            ],
          },
        },
      },
      summaries: {},
      statuses: new Map([
        [analystId, { running: true, pendingInteraction: undefined, completionUnread: false, completionFailed: false }],
        [explorerId, { running: true, pendingInteraction: undefined, completionUnread: false, completionFailed: false }],
      ]),
    }

    const items = collectTicketSubagents(ticket, snapshot)
    expect(items.map(item => ({
      id: item.id,
      depth: item.depth,
      running: item.running,
      hasTarget: item.target !== null,
      parentSessionId: item.parentSessionId,
    }))).toEqual([
      { id: analystId, depth: 0, running: true, hasTarget: true, parentSessionId: ticket.rootSessionId },
      { id: explorerId, depth: 1, running: true, hasTarget: true, parentSessionId: analystId },
      { id: externalId, depth: 1, running: false, hasTarget: false, parentSessionId: analystId },
    ])

    const underAnalyst = descendantsOfSession(items, analystId)
    expect(underAnalyst.filter(item => item.running).map(item => item.id)).toEqual([explorerId])
  })

  it('resolves the latest agent comment from pendingComment, Plane comments, or delivery/analysis fallback', () => {
    expect(stripCommentPrefix('【Agent评论】：已完成开发', '【Agent评论】：')).toBe('已完成开发')
    expect(stripCommentPrefix('普通评论', '【Agent评论】：')).toBe('普通评论')

    const pending = makeTicket({ pendingComment: '<p>【Agent评论】：需要确认字段名</p>' })
    expect(resolveLatestAgentComment(pending, [], '【Agent评论】：')).toEqual({
      text: '需要确认字段名',
      createdAt: null,
      synced: false,
    })

    const comments: TicketCommentItem[] = [
      { id: brandString<PlaneCommentId>('c1'), text: '【Agent评论】：第一次评论', createdAt: '2026-12-24T01:00:00Z', author: 'Bot', isAgent: true },
      { id: brandString<PlaneCommentId>('c2'), text: '人类回复', createdAt: '2026-12-24T02:00:00Z', author: 'Alice', isAgent: false },
      { id: brandString<PlaneCommentId>('c3'), text: '【Agent评论】：最新一次评论', createdAt: '2026-12-24T03:00:00Z', author: 'Bot', isAgent: true },
    ]
    const clean = makeTicket({ pendingComment: null })
    expect(resolveLatestAgentComment(clean, comments, '【Agent评论】：')).toEqual({
      text: '最新一次评论',
      createdAt: '2026-12-24T03:00:00Z',
      synced: true,
    })

    const delivered = makeTicket({
      pendingComment: null,
      delivery: { commit: '1234567890', pushedRef: 'origin/plane/eng-42', summary: '已提交并推送代码' },
    })
    expect(resolveLatestAgentComment(delivered, [], '【Agent评论】：')).toEqual({
      text: '已提交并推送代码',
      createdAt: null,
      synced: true,
    })

    expect(resolveLatestAgentComment(makeTicket({ pendingComment: null }), [], '【Agent评论】：')).toBeNull()
  })
})
