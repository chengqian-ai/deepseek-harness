import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  BACKLOG, BLOCKED_STATE, defaultMapping, devVerdict, DONE_STATE, harness, IN_PROGRESS, MemoryStore, PREFIX,
  settle, TODO, verdict,
} from './fixtures.ts'
import type { PlaneWorkItemId } from '../src/types.ts'

const BLOCKED = {
  verdict: 'blocked',
  summary: 'Export needs a format decision',
  questions: [{ question: 'CSV or XLSX?', reason: 'The download handler differs' }],
}
const CLEAR = { verdict: 'clear', summary: 'Add CSV export', plan: ['Add handler'], acceptance: ['Download works'] }
const DEV_OK = {
  status: 'completed',
  summary: 'Implemented CSV export handler',
  testsRun: ['pnpm test'],
  testsPassed: true,
  commitMessage: 'feat(export): add CSV handler',
}
const DEV_FAIL_TESTS = {
  status: 'completed',
  summary: 'Implemented handler but unit test failed',
  testsRun: ['pnpm test'],
  testsPassed: false,
  commitMessage: 'wip(export): partial CSV handler',
}

describe('AutopilotEngine', () => {
  it('skips work items already in a trigger state when the baseline is taken and queues later ones', async () => {
    const store = new MemoryStore()
    await store.putProject(defaultMapping({ baselineTaken: false }))
    const h = await harness({ store })
    h.plane.addItem('old', TODO, 1)
    await h.engine.pollWorkItems()
    expect(h.engine.listTickets()).toEqual([])
    expect(h.engine.listProjects()[0]?.baselineWorkItemIds).toEqual(['old'])

    h.plane.addItem('new', BACKLOG, 2)
    await h.engine.pollWorkItems()
    h.plane.move('new', TODO)
    await h.engine.pollWorkItems()
    await settle()
    expect(h.engine.listTickets().map(ticket => ticket.key)).toEqual(['ENG-2'])
    expect(h.runtime.started.map(entry => entry.key)).toEqual(['ENG-2'])

    // A baseline item that leaves the trigger states and returns is taken over.
    h.plane.move('old', BACKLOG)
    await h.engine.pollWorkItems()
    h.plane.move('old', TODO)
    await h.engine.pollWorkItems()
    await settle()
    expect(h.ticket('old').phase).toBe('analyzing')
  })

  it('shares maxActiveTickets across analysis and development, prioritizing urgent and ready work items', async () => {
    const h = await harness({ maxActiveTickets: 2 })
    h.plane.addItem('a', TODO, 1)
    h.plane.addItem('b', TODO, 2)
    h.plane.addItem('c', TODO, 3)
    const item = h.plane.items.find(entry => entry.id === 'c')
    if (item !== undefined) item.priority = 'urgent'
    await h.engine.pollWorkItems()
    await settle()
    expect(h.runtime.started.map(entry => entry.key)).toEqual(['ENG-3', 'ENG-1'])
    expect(h.ticket('b').phase).toBe('queued')

    // Urgent c becomes clear -> immediately promoted to developing (retaining a slot); b stays queued until c finishes.
    await h.turn('c', verdict(CLEAR))
    await settle()
    expect(h.ticket('c').phase).toBe('developing')
    expect(h.ticket('b').phase).toBe('queued')

    await h.devTurn('c', devVerdict(DEV_OK))
    await settle()
    expect(h.ticket('c').phase).toBe('done')
    expect(h.ticket('b').phase).toBe('analyzing')
  })

  it('enforces serialDevelopment per repository even when global slots are free', async () => {
    const h = await harness({ maxActiveTickets: 3, serialDevelopment: true })
    h.plane.addItem('a', TODO, 1)
    h.plane.addItem('b', TODO, 2)
    await h.engine.pollWorkItems()
    await settle()

    await h.turn('a', verdict(CLEAR))
    await settle()
    expect(h.ticket('a').phase).toBe('developing')

    await h.turn('b', verdict(CLEAR))
    await settle()
    // b stays ready while a is developing in the same repository.
    expect(h.ticket('b').phase).toBe('ready')

    await h.devTurn('a', devVerdict(DEV_OK))
    await settle()
    expect(h.ticket('a').phase).toBe('done')
    expect(h.ticket('b').phase).toBe('developing')
  })

  it('gives the analyst the work item and its human comments', async () => {
    const h = await harness()
    h.plane.addItem('a', TODO, 7)
    h.plane.addComment('a', '<p>Please keep the old endpoint</p>', 'Lin')
    h.plane.addComment('a', `<p>${PREFIX}earlier engine note</p>`, 'Me')
    await h.engine.pollWorkItems()
    await settle()
    const task = h.runtime.started[0]?.task ?? ''
    expect(task).toContain('Work item ENG-7: Item 7')
    expect(task).toContain('Describe 7')
    expect(task).toContain('Lin')
    expect(task).toContain('Please keep the old endpoint')
    expect(task).not.toContain('earlier engine note')
    expect(h.ticket('a').analystSessionId).toBe(h.runtime.started[0]?.analyst)
  })

  it('runs blocked -> Plane reply -> clear -> developing -> done with commit, push, and delivery comment', async () => {
    const h = await harness()
    h.plane.addItem('a', TODO, 1)
    await h.engine.pollWorkItems()
    await settle()
    await h.turn('a', verdict(BLOCKED))
    expect(h.ticket('a').phase).toBe('blocked')
    expect(h.plane.posted).toHaveLength(1)
    expect(h.plane.posted[0]?.html).toBe(`<p>${PREFIX}Export needs a format decision</p><ol><li><p>CSV or XLSX?</p><p>The download handler differs</p></li></ol>`)

    // Engine's own comment is not a reply.
    await h.engine.pollComments()
    expect(h.ticket('a').phase).toBe('blocked')

    h.plane.addComment('a', '<p>CSV, please</p>', 'Lin')
    await h.engine.pollComments()
    await settle()
    expect(h.ticket('a').phase).toBe('analyzing')
    expect(h.runtime.continued[0]?.text).toContain('CSV, please')

    await h.turn('a', verdict(CLEAR))
    await settle()
    expect(h.ticket('a').phase).toBe('developing')
    expect(h.worktrees.prepared).toHaveLength(1)
    expect(h.runtime.devStarted).toHaveLength(1)

    await h.devTurn('a', devVerdict(DEV_OK))
    await settle()
    expect(h.ticket('a').phase).toBe('done')
    expect(h.ticket('a').delivery).toEqual({
      commit: '2222222222222222222222222222222222222222',
      pushedRef: 'origin/plane/eng-1',
      summary: DEV_OK.summary,
    })
    expect(h.worktrees.pushed).toHaveLength(1)
    expect(h.plane.posted.at(-1)?.html).toContain('origin/plane/eng-1')
  })

  it('commits locally without pushing on failing tests by default, and pushes when pushOnTestFailure is true', async () => {
    const h = await harness({ pushOnTestFailure: false })
    h.plane.addItem('a', TODO, 1)
    await h.engine.pollWorkItems()
    await settle()
    await h.turn('a', verdict(CLEAR))
    await settle()
    await h.devTurn('a', devVerdict(DEV_FAIL_TESTS))
    await settle()
    expect(h.ticket('a').phase).toBe('failed')
    expect(h.ticket('a').failure?.code).toBe('tests-failed')
    expect(h.worktrees.committedOnly).toHaveLength(1)
    expect(h.worktrees.pushed).toHaveLength(0)

    const hPush = await harness({ pushOnTestFailure: true })
    hPush.plane.addItem('b', TODO, 2)
    await hPush.engine.pollWorkItems()
    await settle()
    await hPush.turn('b', verdict(CLEAR))
    await settle()
    await hPush.devTurn('b', devVerdict(DEV_FAIL_TESTS))
    await settle()
    expect(hPush.ticket('b').phase).toBe('failed')
    expect(hPush.ticket('b').failure?.code).toBe('tests-failed')
    expect(hPush.worktrees.pushed).toHaveLength(1)
  })

  it('retries push directly without re-running the developer after a push-auth-failed error', async () => {
    const h = await harness()
    h.plane.addItem('a', TODO, 1)
    await h.engine.pollWorkItems()
    await settle()
    await h.turn('a', verdict(CLEAR))
    await settle()

    h.worktrees.failPush = 'push-auth-failed'
    await h.devTurn('a', devVerdict(DEV_OK))
    await settle()
    expect(h.ticket('a').phase).toBe('failed')
    expect(h.ticket('a').failure?.code).toBe('push-auth-failed')
    expect(h.runtime.devStarted).toHaveLength(1)

    h.worktrees.failPush = null
    const retried = await h.engine.retry(brandString<PlaneWorkItemId>('a'))
    expect(retried?.phase).toBe('done')
    expect(h.runtime.devStarted).toHaveLength(1)
    expect(h.runtime.devContinued).toHaveLength(0)
    expect(h.worktrees.pushed).toHaveLength(1)
  })

  it('cleans up a worktree only when the work item is not active', async () => {
    const h = await harness()
    h.plane.addItem('a', TODO, 1)
    await h.engine.pollWorkItems()
    await settle()
    await h.turn('a', verdict(CLEAR))
    await settle()
    expect(h.ticket('a').phase).toBe('developing')
    expect(await h.engine.cleanupWorktree(brandString<PlaneWorkItemId>('a'))).toBeUndefined()

    await h.devTurn('a', devVerdict(DEV_OK))
    await settle()
    const cleaned = await h.engine.cleanupWorktree(brandString<PlaneWorkItemId>('a'))
    expect(cleaned?.worktree).toBeNull()
    expect(h.worktrees.removed).toHaveLength(1)
  })

  it('does not treat a comment the engine posted as a reply even after its prefix was edited away', async () => {
    const h = await harness()
    h.plane.addItem('a', TODO, 1)
    await h.engine.pollWorkItems()
    await settle()
    await h.turn('a', verdict(BLOCKED))
    const posted = h.plane.comments.get('a')?.[0]
    if (posted !== undefined) posted.comment_html = '<p>edited</p>'
    await h.engine.pollComments()
    expect(h.ticket('a').phase).toBe('blocked')
  })

  it('syncs in-session replies on a blocked analyst back to Plane and advances to developing on clear', async () => {
    const h = await harness()
    h.plane.addItem('a', TODO, 1)
    await h.engine.pollWorkItems()
    await settle()
    await h.turn('a', verdict(BLOCKED))
    expect(h.ticket('a').phase).toBe('blocked')
    expect(h.ticket('a').questionRound).toBe(1)
    expect(h.plane.posted).toHaveLength(1)

    // Casual chat without a verdict stays blocked and posts nothing to Plane.
    await h.turn('a', 'Sure, happy to chat about it.')
    expect(h.ticket('a').phase).toBe('blocked')
    expect(h.plane.posted).toHaveLength(1)

    // Follow-up blocked verdict from an in-session reply posts prefixed questions back to Plane.
    const followUpBlocked = {
      verdict: 'blocked',
      summary: 'Need encoding choice',
      questions: [{ question: 'UTF-8 with BOM?', reason: 'Excel on Windows' }],
    }
    await h.turn('a', verdict(followUpBlocked))
    expect(h.ticket('a').phase).toBe('blocked')
    expect(h.ticket('a').questionRound).toBe(2)
    expect(h.plane.posted).toHaveLength(2)
    expect(h.plane.posted[1]?.html).toContain(`${PREFIX}Need encoding choice`)
    expect(h.plane.posted[1]?.html).toContain('UTF-8 with BOM?')

    // Polling comments does not mistake the synced comment for a human reply.
    await h.engine.pollComments()
    expect(h.ticket('a').phase).toBe('blocked')

    // Clear verdict from an in-session reply posts prefixed clearComment back to Plane and advances to developing.
    await h.turn('a', verdict(CLEAR))
    await settle()
    expect(h.ticket('a').phase).toBe('developing')
    expect(h.plane.posted).toHaveLength(3)
    expect(h.plane.posted[2]?.html).toBe(`<p>${PREFIX}Add CSV export</p><ol><li>Add handler</li></ol>`)
  })

  it('writes back Plane states on phase transitions without self-cancelling on subsequent polls', async () => {
    const h = await harness({
      writeBack: {
        analyzing: IN_PROGRESS,
        blocked: BLOCKED_STATE,
        developing: IN_PROGRESS,
        done: DONE_STATE,
      },
    })
    h.plane.addItem('a', TODO, 1)
    await h.engine.pollWorkItems()
    await settle()
    expect(h.ticket('a').phase).toBe('analyzing')
    expect(h.plane.stateUpdates).toEqual([{ workItemId: 'a', stateId: IN_PROGRESS }])

    // Polling while in the non-trigger analyzing write-back state must not cancel the work item.
    await h.engine.pollWorkItems()
    expect(h.ticket('a')).toMatchObject({ phase: 'analyzing', cancelRequested: false })

    // Entering blocked writes back BLOCKED_STATE; polling while blocked must not cancel.
    await h.turn('a', verdict(BLOCKED))
    expect(h.ticket('a').phase).toBe('blocked')
    expect(h.plane.stateUpdates.at(-1)).toEqual({ workItemId: 'a', stateId: BLOCKED_STATE })
    await h.engine.pollWorkItems()
    expect(h.ticket('a').phase).toBe('blocked')

    // Reply resumes analysis -> writes IN_PROGRESS -> clear -> developing -> done writes DONE_STATE.
    h.plane.addComment('a', '<p>CSV please</p>', 'Lin')
    await h.engine.pollComments()
    await settle()
    expect(h.ticket('a').phase).toBe('analyzing')
    expect(h.plane.stateUpdates.at(-1)).toEqual({ workItemId: 'a', stateId: IN_PROGRESS })

    await h.turn('a', verdict(CLEAR))
    await settle()
    expect(h.ticket('a').phase).toBe('developing')
    await h.engine.pollWorkItems()
    expect(h.ticket('a')).toMatchObject({ phase: 'developing', cancelRequested: false })

    await h.devTurn('a', devVerdict(DEV_OK))
    await settle()
    expect(h.ticket('a').phase).toBe('done')
    expect(h.plane.stateUpdates.at(-1)).toEqual({ workItemId: 'a', stateId: DONE_STATE })
  })

  it('still cancels when moved to an unrelated state and ignores write-back PATCH failures', async () => {
    const h = await harness({
      writeBack: {
        analyzing: IN_PROGRESS,
        blocked: BLOCKED_STATE,
        developing: IN_PROGRESS,
        done: DONE_STATE,
      },
    })
    h.plane.failStateUpdates = true
    h.plane.addItem('a', TODO, 1)
    await h.engine.pollWorkItems()
    await settle()
    // Local transition succeeds even when Plane PATCH fails.
    expect(h.ticket('a').phase).toBe('analyzing')
    expect(h.plane.stateUpdates).toEqual([])

    h.plane.failStateUpdates = false
    await h.turn('a', verdict(BLOCKED))
    expect(h.ticket('a').phase).toBe('blocked')
    expect(h.plane.stateUpdates).toEqual([{ workItemId: 'a', stateId: BLOCKED_STATE }])

    // Moving to BACKLOG (neither trigger nor write-back) cancels the blocked work item.
    h.plane.move('a', BACKLOG)
    await h.engine.pollWorkItems()
    expect(h.ticket('a').phase).toBe('cancelled')
  })

  it('asks once for a missing result block and fails on the second miss', async () => {
    const h = await harness()
    h.plane.addItem('a', TODO, 1)
    await h.engine.pollWorkItems()
    await settle()
    await h.turn('a', 'I looked around.')
    expect(h.ticket('a').phase).toBe('analyzing')
    expect(h.runtime.continued[0]?.text).toContain('did not end with a valid `autopilot-result` block')
    await h.turn('a', '```autopilot-result\n{"verdict":"clear"}\n```')
    expect(h.ticket('a').phase).toBe('failed')
    expect(h.ticket('a').failure?.code).toBe('invalid-result')
    expect(h.runtime.released).toEqual([h.ticket('a').rootSessionId])

    const retried = await h.engine.retry(brandString<PlaneWorkItemId>('a'))
    expect(retried?.phase).toBe('queued')
    await settle()
    expect(h.ticket('a').phase).toBe('analyzing')
    expect(h.runtime.continued.at(-1)?.text).toContain('previous analysis did not finish')
  })

  it('fails a work item whose analyst could not start, and a retry starts a new analyst', async () => {
    const h = await harness()
    h.runtime.failStart = true
    h.plane.addItem('a', TODO, 1)
    await h.engine.pollWorkItems()
    await settle()
    expect(h.ticket('a').phase).toBe('failed')
    expect(h.ticket('a').failure).toEqual({ code: 'session-failed', message: 'Starting the analyst failed: no model configured' })
    expect(h.ticket('a').analystSessionId).toBeNull()

    h.runtime.failStart = false
    await h.engine.retry(brandString<PlaneWorkItemId>('a'))
    await settle()
    expect(h.runtime.started).toHaveLength(1)
  })

  it('cancels running development when the work item leaves trigger states without pushing', async () => {
    const h = await harness()
    h.plane.addItem('a', TODO, 1)
    await h.engine.pollWorkItems()
    await settle()
    await h.turn('a', verdict(CLEAR))
    await settle()
    h.plane.move('a', BACKLOG)
    await h.engine.pollWorkItems()
    expect(h.ticket('a')).toMatchObject({ phase: 'developing', cancelRequested: true })
    await h.devTurn('a', devVerdict(DEV_OK))
    await settle()
    expect(h.ticket('a').phase).toBe('cancelled')
    expect(h.worktrees.pushed).toHaveLength(0)
  })

  it('requeues interrupted analyses and developments on Host restart', async () => {
    const first = await harness()
    first.plane.addItem('a', TODO, 1)
    await first.engine.pollWorkItems()
    await settle()
    await first.turn('a', verdict(CLEAR))
    await settle()
    expect(first.ticket('a').phase).toBe('developing')
    first.engine.dispose()

    const second = await harness({ store: first.store })
    await settle()
    expect(second.ticket('a').phase).toBe('developing')
    expect(second.runtime.devContinued[0]?.text).toContain('Development was interrupted')
  })
})
