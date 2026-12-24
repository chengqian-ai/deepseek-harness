import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { clearComment, deliveryComment, isAgentComment, newReplies, questionsComment } from '../src/comments.ts'
import { assertTransition, canTransition } from '../src/phase.ts'
import { PlaneApiError, PlaneClient, type PlaneComment } from '../src/plane-client.ts'
import { parseAnalysisResult, parseDevelopmentResult } from '../src/result.ts'
import type { PlaneCommentId } from '../src/types.ts'
import {
  classifyPushFailure, copyWorktreeIncludes, formatCommitMessage, parseWorktreeInclude, renderBranchName,
  WorktreeGovernorError, worktreeDirName,
} from '../src/worktree.ts'

const PREFIX = '【Agent评论】：'
const tempDirs: string[] = []

afterAll(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

function comment(id: string, text: string, createdAt: string): PlaneComment {
  return { id: brandString<PlaneCommentId>(id), html: `<p>${text}</p>`, text, createdAt, author: 'Lin' }
}

describe('parseAnalysisResult', () => {
  it('reads the last result block of a message', () => {
    const message = [
      '```autopilot-result', '{"verdict":"blocked","summary":"old","questions":[{"question":"q","reason":"r"}]}', '```',
      'Changed my mind.',
      '```autopilot-result', '{"verdict":"clear","summary":"s","plan":["p"],"acceptance":["a"]}', '```',
    ].join('\n')
    expect(parseAnalysisResult(message)).toEqual({
      kind: 'ok', result: { verdict: 'clear', summary: 's', plan: ['p'], acceptance: ['a'] },
    })
  })

  it('reports a missing block, malformed JSON, and missing fields', () => {
    expect(parseAnalysisResult('no block')).toEqual({ kind: 'missing' })
    expect(parseAnalysisResult('```autopilot-result\n{nope}\n```')).toMatchObject({ kind: 'invalid' })
    const invalid = parseAnalysisResult('```autopilot-result\n{"verdict":"blocked","summary":"s","questions":[]}\n```')
    expect(invalid.kind).toBe('invalid')
    expect(invalid.kind === 'invalid' ? invalid.reason : '').toContain('questions')
  })
})

describe('parseDevelopmentResult', () => {
  it('validates a completed developer delivery block', () => {
    const message = 'Done.\n```autopilot-dev-result\n{"status":"completed","summary":"Added CSV","testsRun":["pnpm test"],"testsPassed":true,"commitMessage":"feat: add CSV"}\n```'
    expect(parseDevelopmentResult(message)).toEqual({
      kind: 'ok',
      result: { status: 'completed', summary: 'Added CSV', testsRun: ['pnpm test'], testsPassed: true, commitMessage: 'feat: add CSV' },
    })
  })

  it('reports missing and invalid developer blocks', () => {
    expect(parseDevelopmentResult('nothing')).toEqual({ kind: 'missing' })
    expect(parseDevelopmentResult('```autopilot-dev-result\n{"status":"completed","summary":"s","testsRun":[],"testsPassed":true}\n```'))
      .toMatchObject({ kind: 'invalid' })
  })
})

describe('comments', () => {
  it('escapes model text in question, clear, and delivery comments', () => {
    expect(questionsComment(PREFIX, 'a <b>', [{ question: 'x & y?', reason: '"why"' }]))
      .toBe(`<p>${PREFIX}a &lt;b&gt;</p><ol><li><p>x &amp; y?</p><p>&quot;why&quot;</p></li></ol>`)
    expect(clearComment(PREFIX, 'Ready <ok>', ['Step 1 & 2']))
      .toBe(`<p>${PREFIX}Ready &lt;ok&gt;</p><ol><li>Step 1 &amp; 2</li></ol>`)
    expect(deliveryComment(PREFIX, 'Done <ok>', 'origin/plane/eng-42', 'abcdef1234567890', ['pnpm test'], true))
      .toBe(`<p>${PREFIX}Done &lt;ok&gt;</p><ul><li>Branch: <code>origin/plane/eng-42</code></li><li>Commit: <code>abcdef12</code></li><li>Checks: Passed: pnpm test</li></ul>`)
  })

  it('separates engine comments from replies by prefix and by posted id', () => {
    const posted = new Set([brandString<PlaneCommentId>('c-2')])
    expect(isAgentComment(comment('c-1', `  ${PREFIX}hello`, '2026-01-01T00:00:00Z'), PREFIX, posted)).toBe(true)
    expect(isAgentComment(comment('c-2', 'edited', '2026-01-01T00:00:00Z'), PREFIX, posted)).toBe(true)
    expect(isAgentComment(comment('c-3', 'reply', '2026-01-01T00:00:00Z'), PREFIX, posted)).toBe(false)
  })

  it('selects human replies newer than the cursor, oldest first', () => {
    const comments = [
      comment('c-3', 'second', '2026-01-01T00:03:00Z'),
      comment('c-1', 'before', '2026-01-01T00:00:00Z'),
      comment('c-2', 'first', '2026-01-01T00:02:00Z'),
      comment('c-4', `${PREFIX}mine`, '2026-01-01T00:04:00Z'),
    ]
    expect(newReplies(comments, '2026-01-01T00:01:00Z', PREFIX, new Set()).map(entry => entry.text)).toEqual(['first', 'second'])
  })
})

describe('phase transitions', () => {
  it('allows the documented transitions and rejects others', () => {
    expect(canTransition('queued', 'analyzing')).toBe(true)
    expect(canTransition('blocked', 'queued')).toBe(true)
    expect(canTransition('ready', 'developing')).toBe(true)
    expect(canTransition('developing', 'done')).toBe(true)
    expect(canTransition('failed', 'ready')).toBe(true)
    expect(canTransition('done', 'queued')).toBe(false)
    expect(() => { assertTransition('ready', 'analyzing') }).toThrow('cannot move from ready to analyzing')
  })
})

describe('worktree helpers', () => {
  it('renders safe branch names, directory names, and commit trailers', () => {
    expect(renderBranchName('plane/{key}', 'ENG-42')).toBe('plane/eng-42')
    expect(renderBranchName('ai/{key}', '#19')).toBe('ai/19')
    expect(worktreeDirName('plane/eng-42')).toBe('plane-eng-42')
    expect(() => renderBranchName('../bad/{key}', 'ENG-1')).toThrow(WorktreeGovernorError)

    expect(formatCommitMessage('feat: export', ['Plane-Work-Item: {key}', 'Generated-by: DSH'], { key: 'ENG-42', url: 'https://plane.test/42' }))
      .toBe('feat: export\n\nPlane-Work-Item: ENG-42\nGenerated-by: DSH')
  })

  it('classifies git push auth failures, non-fast-forward rejections, and generic git errors', () => {
    expect(classifyPushFailure('Permission denied (publickey). fatal: Could not read from remote repository.')).toBe('push-auth-failed')
    expect(classifyPushFailure('fatal: could not read Username for https://host: terminal prompts disabled')).toBe('push-auth-failed')
    expect(classifyPushFailure('! [rejected] plane/eng-42 -> plane/eng-42 (non-fast-forward)')).toBe('push-rejected')
    expect(classifyPushFailure('fatal: unable to access host: network unreachable')).toBe('git-failed')
  })

  it('copies matching .worktreeinclude files without overwriting tracked files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-wt-include-'))
    tempDirs.push(dir)
    const repo = join(dir, 'repo')
    const wt = join(dir, 'wt')
    await mkdir(join(repo, 'apps', 'web'), { recursive: true })
    await mkdir(join(wt, 'apps', 'web'), { recursive: true })
    await writeFile(join(repo, '.worktreeinclude'), '# env files\n.env.local\napps/web/.env.*\n', 'utf8')
    await writeFile(join(repo, '.env.local'), 'SECRET=1\n', 'utf8')
    await writeFile(join(repo, 'apps', 'web', '.env.dev'), 'PORT=3000\n', 'utf8')
    await writeFile(join(repo, 'README.md'), 'tracked\n', 'utf8')
    await writeFile(join(wt, '.env.local'), 'EXISTING=keep\n', 'utf8')

    expect(parseWorktreeInclude('# comment\n\n.env.local\n')).toEqual(['.env.local'])
    const copied = await copyWorktreeIncludes(repo, wt)
    expect(copied).toEqual(['apps/web/.env.dev'])
    expect(await readFile(join(wt, '.env.local'), 'utf8')).toBe('EXISTING=keep\n')
    expect(await readFile(join(wt, 'apps', 'web', '.env.dev'), 'utf8')).toBe('PORT=3000\n')
  })
})

describe('PlaneClient', () => {
  it('follows cursor pagination and falls back to the issues path', async () => {
    const requests: string[] = []
    const client = new PlaneClient({
      origin: 'https://plane.test', pat: 'secret', timeoutMs: 1_000,
      fetchImpl: async (input, init) => {
        const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input
        requests.push(url)
        expect(new Headers(init?.headers).get('X-API-Key')).toBe('secret')
        if (url.includes('/work-items/')) return new Response('missing', { status: 404 })
        if (url.includes('cursor=next')) {
          return Response.json({ results: [{ id: 'w2', name: 'Two', state: { id: 's1' }, sequence_id: 2, description_html: '<p>a &amp; b</p>' }] })
        }
        return Response.json({
          results: [{ id: 'w1', name: 'One', state: 's1', sequence_id: 1, priority: 'HIGH' }, { id: 'bad' }],
          next_page_results: true, next_cursor: 'next',
        })
      },
    })
    const items = await client.listWorkItems('acme', 'p1')
    expect(items).toEqual([
      { id: 'w1', sequenceId: 1, name: 'One', description: '', priority: 'high', stateId: 's1' },
      { id: 'w2', sequenceId: 2, name: 'Two', description: 'a & b', priority: 'none', stateId: 's1' },
    ])
    expect(requests.filter(url => url.includes('/issues/'))).toHaveLength(2)
  })

  it('reports rejected tokens and posts comments as JSON', async () => {
    const unauthorized = new PlaneClient({
      origin: 'https://plane.test', pat: 'bad', timeoutMs: 1_000,
      fetchImpl: () => Promise.resolve(new Response('no', { status: 401 })),
    })
    await expect(unauthorized.listStates('acme', 'p1')).rejects.toMatchObject({ name: 'PlaneApiError', code: 'unauthorized' })
    await expect(unauthorized.listStates('acme', 'p1')).rejects.toBeInstanceOf(PlaneApiError)

    let body = ''
    const client = new PlaneClient({
      origin: 'https://plane.test', pat: 'secret', timeoutMs: 1_000,
      fetchImpl: (_input, init) => {
        body = typeof init?.body === 'string' ? init.body : ''
        return Promise.resolve(Response.json({ id: 'c1', comment_html: '<p>hi</p>', created_at: '2026-01-01T00:00:00Z' }))
      },
    })
    const posted = await client.postComment('acme', 'p1', 'w1', '<p>hi</p>')
    expect(JSON.parse(body)).toEqual({ comment_html: '<p>hi</p>' })
    expect(posted).toEqual({ id: 'c1', html: '<p>hi</p>', text: 'hi', createdAt: '2026-01-01T00:00:00Z', author: '' })
  })

  it('updates work item state with PATCH and falls back to the issues path on 404', async () => {
    const calls: { method: string; url: string; body: string }[] = []
    const client = new PlaneClient({
      origin: 'https://plane.test', pat: 'secret', timeoutMs: 1_000,
      fetchImpl: (input, init) => {
        const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input
        calls.push({ method: init?.method ?? 'GET', url, body: typeof init?.body === 'string' ? init.body : '' })
        if (url.includes('/work-items/')) return Promise.resolve(new Response('missing', { status: 404 }))
        return Promise.resolve(new Response(null, { status: 204 }))
      },
    })
    await client.updateWorkItemState('acme', 'p1', 'w1', 'st-in-progress')
    expect(calls).toEqual([
      { method: 'PATCH', url: 'https://plane.test/api/v1/workspaces/acme/projects/p1/work-items/w1/', body: '{"state":"st-in-progress"}' },
      { method: 'PATCH', url: 'https://plane.test/api/v1/workspaces/acme/projects/p1/issues/w1/', body: '{"state":"st-in-progress"}' },
    ])
  })
})
