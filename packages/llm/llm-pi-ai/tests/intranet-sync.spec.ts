import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createLaunchEnvironmentSnapshot, DSH_LAUNCH_ENVIRONMENT_KEY } from '@deepseek-ai/dsh-launch-environment'
import type { CredentialRef } from '@deepseek-ai/dsh-credentials'
import type { PiAiProviderProfile } from '../src/config.ts'
import type { PiAiProviderRegistration, PiAiProviders } from '../src/registry.ts'
import {
  buildIntranetProfile,
  Config,
  IntranetLlmSyncService,
  parseExchangeResponse,
} from '../src/intranet-sync.ts'
import type { IntranetSyncConfig } from '../src/intranet-sync.ts'

function makeConfig(overrides: Partial<IntranetSyncConfig> = {}): IntranetSyncConfig {
  return Config({
    exchangeUrl: 'http://10.99.6.19:8787/v1/exchange',
    provider: 'intranet',
    displayName: '企业模型网关',
    api: 'openai-completions',
    akEnv: 'INTRANET_LLM_AK',
    skEnv: 'INTRANET_LLM_SK',
    apiKeyEnv: 'INTRANET_LLM_API_KEY',
    refreshIntervalMs: 3_600_000,
    retryCooldownMs: 60_000,
    requestTimeoutMs: 10_000,
    stripModelPrefix: true,
    syncOnStart: false,
    ...overrides,
  })
}

const tempDirs: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempCachePath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-intranet-sync-'))
  tempDirs.push(dir)
  return join(dir, 'intranet-models-cache.json')
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function createHarnessContext(env: Record<string, string>) {
  const ctx = new Context()
  const stored = new Map<string, string>()
  const registered: { provider: string; profile: PiAiProviderProfile; withdrawn: boolean }[] = []
  const modelsUpdated: string[] = []

  ctx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, createLaunchEnvironmentSnapshot([{ source: 'process', values: env }]))
  ctx.provide('llm', {} as never)
  ctx.provide('credentials', {
    resolve: async (ref: CredentialRef) => {
      const value = stored.get(ref) ?? env[ref]
      return value === undefined ? undefined : { value, source: stored.has(ref) ? 'stored' : 'env' }
    },
    set: async (ref: CredentialRef, value: string) => {
      stored.set(ref, value)
    },
  } as never)

  const piAiProviders: PiAiProviders = {
    register(provider, profile) {
      const entry = { provider, profile, withdrawn: false }
      registered.push(entry)
      const handle = (() => { entry.withdrawn = true }) as PiAiProviderRegistration
      handle.replace = (next) => { entry.profile = next }
      return handle
    },
  }
  ctx.provide('piAiProviders', piAiProviders)
  ctx.on('llm/models-updated', (provider) => { modelsUpdated.push(provider) })

  return { ctx, stored, registered, modelsUpdated }
}

describe('parseExchangeResponse and buildIntranetProfile', () => {
  it('parses the exchange payload, filters non-txt models, maps vision, and derives short names', () => {
    const payload = parseExchangeResponse({
      baseurl: 'http://10.99.6.19:8787/proxy/v1',
      apikey: 'sk-mg-example',
      modellist: [
        { modelid: 'qwen-cn/deepseek-v4.1-flash-1214', type: 'txt', vision: true },
        { modelid: 'qwen-cn/MiniMax/MiniMax-M4', type: 'txt', vision: false },
        { modelid: 'qwen-cn/flux-image', type: 'img', vision: false },
        { modelid: 'qwen-cn/deepseek-v4.1-flash-1214', type: 'txt', vision: true },
      ],
    })

    const profile = buildIntranetProfile(payload, {
      displayName: '企业模型网关',
      api: 'openai-completions',
      apiKeyEnv: 'INTRANET_LLM_API_KEY',
      stripModelPrefix: true,
    })

    expect(profile.baseURL).toBe('http://10.99.6.19:8787/proxy/v1')
    expect(profile.api).toBe('openai-completions')
    expect(profile.apiKeyEnv).toBe('INTRANET_LLM_API_KEY')
    expect(profile.models).toEqual([
      { id: 'qwen-cn/deepseek-v4.1-flash-1214', name: 'deepseek-v4.1-flash-1214', input: ['text', 'image'] },
      { id: 'qwen-cn/MiniMax/MiniMax-M4', name: 'MiniMax-M4', input: ['text'] },
    ])
  })

  it('keeps full modelid when stripped short names collide', () => {
    const payload = parseExchangeResponse({
      baseurl: 'http://10.99.6.19:8787/proxy/v1',
      apikey: 'sk-mg-example',
      modellist: [
        { modelid: 'vendor-a/flash', type: 'txt', vision: false },
        { modelid: 'vendor-b/flash', type: 'txt', vision: false },
      ],
    })

    const profile = buildIntranetProfile(payload, {
      displayName: 'Intranet',
      api: 'openai-completions',
      apiKeyEnv: 'INTRANET_LLM_API_KEY',
      stripModelPrefix: true,
    })

    expect(profile.models?.map(m => m.name)).toEqual(['vendor-a/flash', 'vendor-b/flash'])
  })

  it('rejects malformed payloads and payloads without txt chat models', () => {
    expect(() => parseExchangeResponse({ baseurl: 'ftp://bad', apikey: 'sk-1', modellist: [{ modelid: 'a' }] })).toThrow()
    expect(() => parseExchangeResponse({ baseurl: 'http://10.0.0.1/v1', apikey: '   ', modellist: [{ modelid: 'a' }] })).toThrow()
    const imgOnly = parseExchangeResponse({
      baseurl: 'http://10.0.0.1/v1',
      apikey: 'sk-1',
      modellist: [{ modelid: 'img-gen', type: 'img', vision: false }],
    })
    expect(() => buildIntranetProfile(imgOnly, {
      displayName: 'Intranet',
      api: 'openai-completions',
      apiKeyEnv: 'INTRANET_LLM_API_KEY',
      stripModelPrefix: true,
    })).toThrow(/txt/)
  })
})

describe('IntranetLlmSyncService', () => {
  it('stays dormant without AK/SK and makes no network requests', async () => {
    const { ctx, registered } = createHarnessContext({})
    const fetchMock = vi.fn<typeof globalThis.fetch>()
    const service = new IntranetLlmSyncService(ctx, makeConfig(), { fetch: fetchMock })

    const result = await service.sync()
    expect(result).toEqual({ source: 'skipped', modelCount: 0 })
    expect(service.status().state).toBe('missing-credentials')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(registered).toHaveLength(0)
    await ctx.fiber.dispose()
  })

  it('exchanges once, honors TTL in memory and disk cache across restarts, and coalesces concurrent calls', async () => {
    const cachePath = makeTempCachePath()
    let clock = 1_000_000
    const fetchMock = vi.fn<typeof globalThis.fetch>().mockImplementation(async (_url, init) => {
      expect(init?.method).toBe('POST')
      expect(JSON.parse(String(init?.body))).toEqual({ ak: 'ak-test', sk: 'sk-test' })
      return jsonResponse({
        baseurl: 'http://10.99.6.19:8787/proxy/v1',
        apikey: 'sk-mg-v1',
        modellist: [
          { modelid: 'qwen-cn/deepseek-v4.1-flash-1214', type: 'txt', vision: true },
        ],
      })
    })

    const env = { INTRANET_LLM_AK: 'ak-test', INTRANET_LLM_SK: 'sk-test' }
    const first = createHarnessContext(env)
    const service1 = new IntranetLlmSyncService(first.ctx, makeConfig({
      refreshIntervalMs: 3_600_000,
      cachePath,
    }), { fetch: fetchMock, now: () => clock })
    service1.start()

    // Concurrent calls coalesce into one HTTP request.
    const [r1, r2] = await Promise.all([service1.sync(), service1.sync()])
    expect(r1).toEqual({ source: 'remote', modelCount: 1 })
    expect(r2).toEqual({ source: 'remote', modelCount: 1 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(first.stored.get('INTRANET_LLM_API_KEY')).toBe('sk-mg-v1')
    expect(first.registered).toHaveLength(1)
    expect(first.registered[0]!.provider).toBe('intranet')

    // Within TTL: served from memory cache without hitting server.
    clock += 60_000
    expect(await service1.sync()).toEqual({ source: 'cache', modelCount: 1 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await first.ctx.fiber.dispose()

    // Cold restart within TTL: hydrated from disk cache without hitting server.
    const second = createHarnessContext(env)
    const service2 = new IntranetLlmSyncService(second.ctx, makeConfig({
      refreshIntervalMs: 3_600_000,
      cachePath,
    }), { fetch: fetchMock, now: () => clock })
    service2.start()

    expect(await service2.sync()).toEqual({ source: 'cache', modelCount: 1 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(second.registered).toHaveLength(1)
    expect(second.stored.get('INTRANET_LLM_API_KEY')).toBe('sk-mg-v1')
    await second.ctx.fiber.dispose()
  })

  it('replaces route and emits llm/models-updated on forced refresh, and retains previous route on failure', async () => {
    let call = 0
    const fetchMock = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => {
      call += 1
      if (call === 1) {
        return jsonResponse({
          baseurl: 'http://10.99.6.19:8787/proxy/v1',
          apikey: 'sk-mg-v1',
          modellist: [{ modelid: 'qwen-cn/m1', type: 'txt', vision: false }],
        })
      }
      if (call === 2) {
        return jsonResponse({
          baseurl: 'http://10.99.6.19:8787/proxy/v1',
          apikey: 'sk-mg-v2',
          modellist: [
            { modelid: 'qwen-cn/m1', type: 'txt', vision: false },
            { modelid: 'qwen-cn/m2', type: 'txt', vision: true },
          ],
        })
      }
      return new Response('upstream error', { status: 503 })
    })

    const { ctx, stored, registered, modelsUpdated } = createHarnessContext({
      INTRANET_LLM_AK: 'ak-test',
      INTRANET_LLM_SK: 'sk-test',
    })
    const service = new IntranetLlmSyncService(ctx, makeConfig(), { fetch: fetchMock })
    service.start()

    await service.sync()
    expect(registered[0]!.profile.models).toHaveLength(1)
    expect(modelsUpdated).toEqual([])

    await service.sync({ force: true })
    expect(registered[0]!.profile.models).toHaveLength(2)
    expect(stored.get('INTRANET_LLM_API_KEY')).toBe('sk-mg-v2')
    expect(modelsUpdated).toEqual(['intranet'])

    // Subsequent failure retains previous registration and models.
    await expect(service.sync({ force: true })).rejects.toThrow(/HTTP 503/)
    expect(registered[0]!.profile.models).toHaveLength(2)
    expect(service.status().state).toBe('ready')
    await ctx.fiber.dispose()
  })
})
