import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { CredentialKey, CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type { PeerId, PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { maskPlanePat, PlaneAuth, type PlaneCredentialStore } from '../src/plane-auth.ts'
import { sanitizeReturnTo } from '../src/login-page.ts'

function createMemoryCredentials(): PlaneCredentialStore {
  const store = new Map<string, CredentialRecord>()
  return {
    async readRecord(key: CredentialKey) { return store.get(key) },
    async modifyRecord(key: CredentialKey, updater) {
      const next = await updater(store.get(key))
      if (next !== undefined) store.set(key, next)
      return store.get(key)
    },
    async deleteRecord(key: CredentialKey) { store.delete(key) },
  }
}

function createFakeConnection(ctx: Context): { createPeer: () => PeerScope } {
  let count = 0
  return {
    createPeer() {
      const id = `peer-${++count}` as PeerId
      const controller = new AbortController()
      const peerCtx = ctx.extend()
      const peer: PeerScope = {
        id,
        ctx: peerCtx,
        principal: { kind: 'owner' },
        interactions: 'answer',
        signal: controller.signal,
        async dispose() {
          controller.abort()
        },
      }
      return peer
    },
  }
}

describe('PlaneAuth', () => {
  it('masks PAT values without exposing prefix', () => {
    expect(maskPlanePat('plane_api_abcdef1234')).toBe('••••1234')
    expect(maskPlanePat('abc')).toBe('••••')
  })

  it('sanitizes returnTo paths against open redirects', () => {
    expect(sanitizeReturnTo('/session/abc?tab=1')).toBe('/session/abc?tab=1')
    expect(sanitizeReturnTo('https://evil.example.com')).toBe('/')
    expect(sanitizeReturnTo('//evil.example.com')).toBe('/')
    expect(sanitizeReturnTo(null)).toBe('/')
  })

  it('persists PAT binding without exposing raw PAT in status and verifies signed cookies', async () => {
    const ctx = new Context()
    const connection = createFakeConnection(ctx)
    ctx.provide('connection', connection)
    const credentials = createMemoryCredentials()
    const auth = await PlaneAuth.create({
      ctx,
      credentials,
      configuredOrigin: 'https://plane-dev.idadt-tech.com',
      cookieMaxAgeDays: 7,
    })

    const initial = auth.getStatus()
    expect(initial.configured).toBe(true)
    expect(initial.connected).toBe(false)
    expect(initial.originLocked).toBe(true)

    const profile = {
      id: 'user-1',
      email: 'alice@example.com',
      displayName: 'Alice',
      avatarUrl: null,
    }
    const saved = await auth.saveBinding('https://plane-dev.idadt-tech.com', 'plane_api_secret_9876', profile)
    expect(saved.connected).toBe(true)
    expect(saved.tokenHint).toBe('••••9876')
    expect(JSON.stringify(saved)).not.toContain('plane_api_secret_9876')

    const req = { headers: { host: '127.0.0.1:3080' } }
    const setCookie = auth.issueSessionCookie(req, false, profile)
    expect(setCookie).toBeDefined()
    const cookiePair = setCookie!.split(';')[0]!

    const peer = auth.authenticateRequest({ headers: { host: '127.0.0.1:3080', cookie: cookiePair } }, false)
    expect(peer).toBeDefined()
    expect(peer?.signal.aborted).toBe(false)

    // Wrong authority is rejected
    expect(auth.authenticateRequest({ headers: { host: '127.0.0.1:9999', cookie: cookiePair } }, false)).toBeUndefined()

    // Logout revokes the cookie and disposes the peer
    await auth.revokeRequestSession({ headers: { host: '127.0.0.1:3080', cookie: cookiePair } }, false)
    expect(peer?.signal.aborted).toBe(true)
    expect(auth.authenticateRequest({ headers: { host: '127.0.0.1:3080', cookie: cookiePair } }, false)).toBeUndefined()

    await ctx.fiber.dispose()
  })
})
