import { describe, expect, it } from 'vitest'
import { fetchPlaneDashboard } from '../src/dashboard-client.ts'

describe('fetchPlaneDashboard', () => {
  it('fetches workspaces, projects, states, and work items with assignee/creator attribution', async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith('/api/v1/users/me/')) {
        return new Response(JSON.stringify({ id: 'user-me', email: 'me@example.com' }), { status: 200 })
      }
      if (url.endsWith('/api/v1/workspace/')) {
        return new Response(JSON.stringify({
          results: [{ id: 'ws-1', slug: 'acme', name: 'Acme Corp' }],
        }), { status: 200 })
      }
      if (url.endsWith('/api/v1/workspaces/acme/projects/')) {
        return new Response(JSON.stringify({
          results: [{ id: 'proj-1', identifier: 'ENG', name: 'Engineering', description: 'Core' }],
        }), { status: 200 })
      }
      if (url.endsWith('/api/v1/workspaces/acme/projects/proj-1/states/')) {
        return new Response(JSON.stringify({
          results: [
            { id: 'st-1', name: 'In Progress', color: '#3b82f6', group: 'started' },
            { id: 'st-2', name: 'Done', color: '#16a34a', group: 'completed' },
          ],
        }), { status: 200 })
      }
      if (url.includes('/work-items/')) {
        return new Response(JSON.stringify({
          results: [
            {
              id: 'wi-1',
              sequence_id: 42,
              name: 'Integrate Plane dashboard',
              description_stripped: 'Show workspaces and statuses',
              priority: 'high',
              state: 'st-1',
              assignees: ['user-me'],
              created_by: 'user-other',
              updated_at: '2026-12-23T06:00:00Z',
            },
            {
              id: 'wi-2',
              sequence_id: 43,
              name: 'Archive old tickets',
              priority: 'low',
              state_detail: { id: 'st-2', name: 'Done', color: '#16a34a', group: 'completed' },
              assignees: [],
              created_by: 'user-me',
            },
          ],
        }), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }

    const result = await fetchPlaneDashboard({
      origin: 'https://plane-dev.idadt-tech.com',
      pat: 'plane_api_test',
      user: { id: 'user-me', email: 'me@example.com', displayName: 'Me', avatarUrl: null },
      timeoutMs: 5000,
      fetchImpl,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.needsWorkspaceSlug).toBe(false)
    expect(result.workspaces).toHaveLength(1)
    const ws = result.workspaces[0]!
    expect(ws.slug).toBe('acme')
    expect(ws.projects).toHaveLength(1)
    const proj = ws.projects[0]!
    expect(proj.workItems).toHaveLength(2)
    expect(proj.workItems[0]).toMatchObject({
      key: 'ENG-42',
      assignedToMe: true,
      createdByMe: false,
      priority: 'high',
      state: { id: 'st-1', name: 'In Progress', color: '#3b82f6', group: 'started' },
    })
    expect(proj.workItems[1]).toMatchObject({
      key: 'ENG-43',
      assignedToMe: false,
      createdByMe: true,
      state: { id: 'st-2', name: 'Done', color: '#16a34a', group: 'completed' },
    })
  })

  it('requests a workspace slug when the server does not expose workspace listing', async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith('/api/v1/users/me/')) {
        return new Response(JSON.stringify({ id: 'user-me', email: 'me@example.com' }), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }
    const result = await fetchPlaneDashboard({
      origin: 'https://plane-dev.idadt-tech.com',
      pat: 'plane_api_test',
      user: { id: 'user-me', email: 'me@example.com', displayName: 'Me', avatarUrl: null },
      timeoutMs: 5000,
      fetchImpl,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.workspaces).toEqual([])
    expect(result.needsWorkspaceSlug).toBe(true)
  })
})
