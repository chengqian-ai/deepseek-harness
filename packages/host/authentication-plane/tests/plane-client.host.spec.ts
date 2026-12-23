import { describe, expect, it } from 'vitest'
import { normalizePlaneOrigin, verifyPlanePat } from '../src/plane-client.ts'

describe('normalizePlaneOrigin', () => {
  it('accepts valid http and https origins and strips trailing slash', () => {
    expect(normalizePlaneOrigin('https://plane-dev.idadt-tech.com/')).toBe('https://plane-dev.idadt-tech.com')
    expect(normalizePlaneOrigin('http://127.0.0.1:8000')).toBe('http://127.0.0.1:8000')
  })

  it('rejects paths, queries, credentials, and non-http schemes', () => {
    expect(normalizePlaneOrigin('')).toBeUndefined()
    expect(normalizePlaneOrigin('https://plane.example.com/api/v1')).toBeUndefined()
    expect(normalizePlaneOrigin('https://plane.example.com?foo=bar')).toBeUndefined()
    expect(normalizePlaneOrigin('https://user:pass@plane.example.com')).toBeUndefined()
    expect(normalizePlaneOrigin('ftp://plane.example.com')).toBeUndefined()
  })
})

describe('verifyPlanePat', () => {
  it('verifies a valid PAT and extracts profile fields defensively', async () => {
    let seenUrl = ''
    let seenKey = ''
    const fetchImpl: typeof fetch = async (input, init) => {
      seenUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      seenKey = new Headers(init?.headers).get('X-API-Key') ?? ''
      return new Response(JSON.stringify({
        id: '550e8400-e29b-41d4-a716-446655440000',
        first_name: 'Jane',
        last_name: 'Doe',
        email: 'jane@example.com',
        avatar_url: 'https://plane.example.com/avatar.png',
        is_active: true,
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    const result = await verifyPlanePat('https://plane-dev.idadt-tech.com', 'plane_api_secret_1234', {
      timeoutMs: 5000,
      fetchImpl,
    })

    expect(seenUrl).toBe('https://plane-dev.idadt-tech.com/api/v1/users/me/')
    expect(seenKey).toBe('plane_api_secret_1234')
    expect(result).toEqual({
      ok: true,
      profile: {
        id: '550e8400-e29b-41d4-a716-446655440000',
        email: 'jane@example.com',
        displayName: 'Jane Doe',
        avatarUrl: 'https://plane.example.com/avatar.png',
      },
    })
  })

  it('returns plane/pat-invalid on 401 and plane/user-inactive when is_active is false', async () => {
    const unauthorized = await verifyPlanePat('https://plane.example.com', 'bad-token', {
      timeoutMs: 5000,
      fetchImpl: async () => new Response('unauthorized', { status: 401 }),
    })
    expect(unauthorized.ok).toBe(false)
    if (!unauthorized.ok) expect(unauthorized.code).toBe('plane/pat-invalid')

    const inactive = await verifyPlanePat('https://plane.example.com', 'valid-token', {
      timeoutMs: 5000,
      fetchImpl: async () => new Response(JSON.stringify({
        id: 'u-1',
        email: 'inactive@example.com',
        is_active: false,
      }), { status: 200 }),
    })
    expect(inactive.ok).toBe(false)
    if (!inactive.ok) expect(inactive.code).toBe('plane/user-inactive')
  })

  it('verifies workspace membership when workspaceSlug is configured', async () => {
    const calls: string[] = []
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      calls.push(url)
      if (url.endsWith('/api/v1/users/me/')) {
        return new Response(JSON.stringify({ id: 'u-1', email: 'dev@example.com', display_name: 'Dev' }), { status: 200 })
      }
      return new Response('forbidden', { status: 403 })
    }

    const result = await verifyPlanePat('https://plane.example.com', 'plane_api_1234', {
      workspaceSlug: 'eng-team',
      timeoutMs: 5000,
      fetchImpl,
    })

    expect(calls).toEqual([
      'https://plane.example.com/api/v1/users/me/',
      'https://plane.example.com/api/v1/workspaces/eng-team/members/',
    ])
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('plane/workspace-forbidden')
  })
})
