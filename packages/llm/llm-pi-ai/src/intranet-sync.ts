/**
 * Syncs an intranet model gateway route from an AK/SK exchange endpoint onto
 * `ctx.piAiProviders` with TTL caching, optional disk persistence, single-flight
 * deduplication, and automatic background refresh.
 * @module @deepseek-ai/dsh-llm-pi-ai/intranet-sync
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { credentialRef, normalizeApiKey, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import type { CredentialRef } from '@deepseek-ai/dsh-credentials'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { deepEqualJson } from '@deepseek-ai/dsh-util-values'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-settings'
import type { PiAiModality, PiAiModelProfile, PiAiProviderProfile } from './config.ts'
import type { PiAiProviderRegistration } from './registry.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Intranet model gateway sync service registered by `@deepseek-ai/dsh-llm-pi-ai/intranet-sync`. */
    intranetLlmSync: IntranetLlmSyncService
  }
}

export const name = 'llm-pi-ai-intranet-sync'
export const inject = ['piAiProviders', 'llm']

const LOG_TAG = '[llm-intranet-sync]'
const MAX_EXCHANGE_RESPONSE_BYTES = 2 * 1024 * 1024
const CACHE_SCHEMA_VERSION = 1

/** Configuration for the intranet model exchange sync plugin. */
export interface IntranetSyncConfig {
  /** Exchange endpoint URL accepting POST JSON `{ ak, sk }`. */
  exchangeUrl: string
  /** Provider route key registered on `ctx.piAiProviders`. */
  provider: string
  /** Human-readable provider display name shown in model pickers. */
  displayName: string
  /** Wire protocol spoken by the returned `baseurl` gateway. */
  api: string
  /** Credential reference name for the intranet access key (`ak`). */
  akEnv: string
  /** Credential reference name for the intranet secret key (`sk`). */
  skEnv: string
  /** Credential reference name where the exchanged gateway `apikey` is stored. */
  apiKeyEnv: string
  /** Cache TTL and automatic background refresh interval in milliseconds; `0` disables periodic refresh. */
  refreshIntervalMs: number
  /** Minimum delay in milliseconds before retrying after a failed exchange. */
  retryCooldownMs: number
  /** HTTP timeout in milliseconds for each exchange request. */
  requestTimeoutMs: number
  /** Optional file path for persisting the last exchanged snapshot across restarts. */
  cachePath?: string
  /** Strip leading slash-delimited prefixes when deriving concise model display names. */
  stripModelPrefix: boolean
  /** Optional fallback context window for exchanged models that omit one. */
  defaultContextWindow?: number
  /** Optional fallback max output tokens for exchanged models that omit one. */
  defaultMaxTokens?: number
  /** Whether to start syncing immediately when the plugin mounts. */
  syncOnStart: boolean
}

/** Validated schema for {@link IntranetSyncConfig}. */
export const Config = z.object({
  exchangeUrl: z.string().required(),
  provider: z.string().default('intranet'),
  displayName: z.string().default('企业模型网关'),
  api: z.string().default('openai-completions'),
  akEnv: z.string().default('INTRANET_LLM_AK'),
  skEnv: z.string().default('INTRANET_LLM_SK'),
  apiKeyEnv: z.string().default('INTRANET_LLM_API_KEY'),
  refreshIntervalMs: z.number().min(0).default(3_600_000),
  retryCooldownMs: z.number().min(1_000).default(60_000),
  requestTimeoutMs: z.number().min(1_000).default(10_000),
  cachePath: z.string(),
  stripModelPrefix: z.boolean().default(true),
  defaultContextWindow: z.number().min(1),
  defaultMaxTokens: z.number().min(1),
  syncOnStart: z.boolean().default(true),
})

/** One validated model entry returned by the exchange endpoint. */
export interface ExchangeModelEntry {
  readonly modelid: string
  readonly type: string
  readonly vision: boolean
  readonly name?: string
  readonly contextWindow?: number
  readonly maxTokens?: number
}

/** Validated response payload from the intranet exchange endpoint. */
export interface ExchangePayload {
  readonly baseurl: string
  readonly apikey: string
  readonly modellist: readonly ExchangeModelEntry[]
}

/** Options controlling how an {@link ExchangePayload} maps to a {@link PiAiProviderProfile}. */
export interface ProfileBuildOptions {
  readonly displayName: string
  readonly api: string
  readonly apiKeyEnv: string
  readonly stripModelPrefix: boolean
  readonly defaultContextWindow?: number
  readonly defaultMaxTokens?: number
}

/** Current sync lifecycle state reported by {@link IntranetLlmSyncService.status}. */
export type IntranetSyncState = 'idle' | 'syncing' | 'ready' | 'missing-credentials' | 'error'

/** Secret-free status snapshot of the intranet model sync service. */
export interface IntranetSyncStatus {
  readonly state: IntranetSyncState
  readonly provider: string
  readonly modelCount: number
  readonly lastSyncedAt?: number
  readonly nextRefreshAt?: number
  readonly lastError?: string
}

/** Outcome of one {@link IntranetLlmSyncService.sync} call. */
export interface IntranetSyncResult {
  readonly source: 'cache' | 'remote' | 'skipped'
  readonly modelCount: number
}

interface DiskCacheRecord {
  readonly version: number
  readonly fetchedAt: number
  readonly exchangeUrl: string
  readonly akHash: string
  readonly payload: ExchangePayload
}

interface ExchangeCredentials {
  readonly ak: string
  readonly sk: string
  readonly akHash: string
}

/** Optional runtime seams for deterministic testing without patching globals. */
export interface IntranetSyncDeps {
  readonly fetch?: typeof globalThis.fetch
  readonly now?: () => number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function positiveInteger(...candidates: readonly unknown[]): number | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isInteger(candidate) && candidate > 0) return candidate
  }
  return undefined
}

function assertHttpUrl(value: string, field: string): string {
  const trimmed = value.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch (error) {
    throw new Error(`${LOG_TAG} invalid ${field}: must be an HTTP(S) URL`, { cause: error })
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${LOG_TAG} invalid ${field}: unsupported protocol "${parsed.protocol}"`)
  }
  return trimmed
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * Validate and normalize the JSON response from the intranet `/v1/exchange` endpoint.
 * @param raw - decoded JSON value returned by the server.
 * @returns validated exchange payload with deduplicated model entries.
 */
export function parseExchangeResponse(raw: unknown): ExchangePayload {
  if (!isRecord(raw)) throw new Error(`${LOG_TAG} exchange response must be a JSON object`)
  if (typeof raw['baseurl'] !== 'string' || raw['baseurl'].trim().length === 0) {
    throw new Error(`${LOG_TAG} exchange response missing non-empty "baseurl"`)
  }
  const baseurl = assertHttpUrl(raw['baseurl'], 'baseurl')

  if (typeof raw['apikey'] !== 'string') {
    throw new Error(`${LOG_TAG} exchange response missing "apikey"`)
  }
  const checkedKey = normalizeApiKey(raw['apikey'])
  if (!checkedKey.ok) {
    throw new Error(`${LOG_TAG} exchange response returned an unusable "apikey" (${checkedKey.reason})`)
  }

  const rawList = raw['modellist']
  if (!Array.isArray(rawList) || rawList.length === 0) {
    throw new Error(`${LOG_TAG} exchange response missing non-empty "modellist"`)
  }

  const seen = new Set<string>()
  const modellist: ExchangeModelEntry[] = []
  for (const item of rawList) {
    if (!isRecord(item)) continue
    const modelid = typeof item['modelid'] === 'string' ? item['modelid'].trim() : ''
    if (modelid.length === 0 || seen.has(modelid)) continue
    seen.add(modelid)
    const type = typeof item['type'] === 'string' && item['type'].trim().length > 0
      ? item['type'].trim().toLowerCase()
      : 'txt'
    const vision = item['vision'] === true
    const explicitName = typeof item['name'] === 'string' && item['name'].trim().length > 0
      ? item['name'].trim()
      : undefined
    const contextWindow = positiveInteger(item['contextWindow'], item['context_window'])
    const maxTokens = positiveInteger(item['maxTokens'], item['max_tokens'], item['max_output_tokens'])
    modellist.push({
      modelid,
      type,
      vision,
      ...explicitName === undefined ? {} : { name: explicitName },
      ...contextWindow === undefined ? {} : { contextWindow },
      ...maxTokens === undefined ? {} : { maxTokens },
    })
  }

  if (modellist.length === 0) {
    throw new Error(`${LOG_TAG} exchange response "modellist" contained no valid model entries`)
  }

  return { baseurl, apikey: checkedKey.value, modellist }
}

/**
 * Derive display names for exchanged models, keeping full ids when short names would collide.
 * @param models - validated model entries.
 * @param stripPrefix - whether to strip leading slash-separated prefixes when unique.
 * @returns map from `modelid` to display name.
 */
export function deriveModelDisplayNames(
  models: readonly ExchangeModelEntry[],
  stripPrefix: boolean,
): Map<string, string> {
  const candidates = new Map<string, string>()
  const counts = new Map<string, number>()

  for (const model of models) {
    if (model.name !== undefined) {
      candidates.set(model.modelid, model.name)
      continue
    }
    const shortName = stripPrefix && model.modelid.includes('/')
      ? model.modelid.slice(model.modelid.lastIndexOf('/') + 1)
      : model.modelid
    const candidate = shortName.length > 0 ? shortName : model.modelid
    candidates.set(model.modelid, candidate)
    counts.set(candidate, (counts.get(candidate) ?? 0) + 1)
  }

  const names = new Map<string, string>()
  for (const model of models) {
    if (model.name !== undefined) {
      names.set(model.modelid, model.name)
      continue
    }
    const candidate = candidates.get(model.modelid) ?? model.modelid
    names.set(model.modelid, (counts.get(candidate) ?? 0) > 1 ? model.modelid : candidate)
  }
  return names
}

/**
 * Translate a validated {@link ExchangePayload} into a `llm-pi-ai` provider profile.
 * Only chat-capable `type === 'txt'` entries are registered as selectable models.
 * @param payload - validated exchange payload.
 * @param options - provider route metadata and defaults.
 * @returns complete `PiAiProviderProfile` ready for `ctx.piAiProviders.register`.
 */
export function buildIntranetProfile(
  payload: ExchangePayload,
  options: ProfileBuildOptions,
): PiAiProviderProfile {
  const chatModels = payload.modellist.filter(entry => entry.type === 'txt')
  if (chatModels.length === 0) {
    throw new Error(`${LOG_TAG} exchange response contained no "txt" chat models`)
  }
  const names = deriveModelDisplayNames(chatModels, options.stripModelPrefix)
  const models: PiAiModelProfile[] = chatModels.map((entry) => {
    const input: PiAiModality[] = entry.vision ? ['text', 'image'] : ['text']
    return {
      id: entry.modelid,
      name: names.get(entry.modelid) ?? entry.modelid,
      input,
      ...entry.contextWindow === undefined ? {} : { contextWindow: entry.contextWindow },
      ...entry.maxTokens === undefined ? {} : { maxTokens: entry.maxTokens },
    }
  })

  return {
    displayName: options.displayName,
    api: options.api,
    baseURL: payload.baseurl,
    apiKeyEnv: options.apiKeyEnv,
    models,
    ...options.defaultContextWindow === undefined ? {} : { defaultContextWindow: options.defaultContextWindow },
    ...options.defaultMaxTokens === undefined ? {} : { defaultMaxTokens: options.defaultMaxTokens },
  }
}

async function readBoundedText(response: Response): Promise<string> {
  const declaredLength = response.headers.get('content-length')
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength)
    if (Number.isFinite(parsedLength) && parsedLength > MAX_EXCHANGE_RESPONSE_BYTES) {
      throw new Error(`${LOG_TAG} exchange response exceeded ${String(MAX_EXCHANGE_RESPONSE_BYTES)} bytes`)
    }
  }
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      totalBytes += value.byteLength
      if (totalBytes > MAX_EXCHANGE_RESPONSE_BYTES) {
        throw new Error(`${LOG_TAG} exchange response exceeded ${String(MAX_EXCHANGE_RESPONSE_BYTES)} bytes`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, totalBytes).toString('utf8')
}

async function readDiskCache(path: string): Promise<DiskCacheRecord | undefined> {
  let rawText: string
  try {
    rawText = await readFile(path, 'utf8')
  } catch (_missingOrUnreadable) {
    // Missing or unreadable cache file simply falls back to a live exchange request.
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (_corruptJson) {
    // Corrupted cache JSON is ignored so the next live fetch overwrites it.
    return undefined
  }
  if (!isRecord(parsed)) return undefined
  if (parsed['version'] !== CACHE_SCHEMA_VERSION) return undefined
  if (typeof parsed['fetchedAt'] !== 'number' || !Number.isFinite(parsed['fetchedAt'])) return undefined
  if (typeof parsed['exchangeUrl'] !== 'string' || typeof parsed['akHash'] !== 'string') return undefined
  try {
    const payload = parseExchangeResponse(parsed['payload'])
    return {
      version: CACHE_SCHEMA_VERSION,
      fetchedAt: parsed['fetchedAt'],
      exchangeUrl: parsed['exchangeUrl'],
      akHash: parsed['akHash'],
      payload,
    }
  } catch (_invalidPayload) {
    // Outdated or invalid cached payload is discarded in favor of a fresh exchange.
    return undefined
  }
}

async function writeDiskCache(path: string, record: DiskCacheRecord): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tempPath = `${path}.${String(process.pid)}.${String(Date.now())}.tmp`
  try {
    await writeFile(tempPath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 })
    await rename(tempPath, path)
  } catch (error) {
    try { await unlink(tempPath) } catch (_cleanupIgnored) { /* best-effort temp file cleanup */ }
    throw error
  }
}

/** Manages AK/SK exchange, TTL caching, and `ctx.piAiProviders` registration for the intranet route. */
export class IntranetLlmSyncService extends Service {
  private readonly exchangeUrl: string
  private readonly akRef: CredentialRef
  private readonly skRef: CredentialRef
  private readonly apiKeyRef: CredentialRef
  private readonly fetchImpl: typeof globalThis.fetch
  private readonly now: () => number

  private registration: PiAiProviderRegistration | undefined
  private appliedProfile: PiAiProviderProfile | undefined
  private appliedApiKey: string | undefined
  private inFlight: Promise<IntranetSyncResult> | undefined
  private activeAbort: AbortController | undefined
  private refreshTimer: ReturnType<typeof setTimeout> | undefined
  private disposed = false

  private state: IntranetSyncState = 'idle'
  private modelCount = 0
  private lastSyncedAt: number | undefined
  private nextRefreshAt: number | undefined
  private lastError: string | undefined
  private lastAkHash: string | undefined
  private failureStreak = 0

  constructor(
    owner: Context,
    private readonly config: IntranetSyncConfig,
    deps: IntranetSyncDeps = {},
  ) {
    super(owner, 'intranetLlmSync')
    this.exchangeUrl = assertHttpUrl(config.exchangeUrl, 'exchangeUrl')
    this.akRef = credentialRef(config.akEnv)
    this.skRef = credentialRef(config.skEnv)
    this.apiKeyRef = credentialRef(config.apiKeyEnv)
    this.fetchImpl = deps.fetch ?? globalThis.fetch
    this.now = deps.now ?? Date.now
  }

  /**
   * Read the current secret-free sync status.
   * @returns current sync state, model count, and schedule timestamps.
   */
  status(): IntranetSyncStatus {
    return {
      state: this.state,
      provider: this.config.provider,
      modelCount: this.modelCount,
      ...this.lastSyncedAt === undefined ? {} : { lastSyncedAt: this.lastSyncedAt },
      ...this.nextRefreshAt === undefined ? {} : { nextRefreshAt: this.nextRefreshAt },
      ...this.lastError === undefined ? {} : { lastError: this.lastError },
    }
  }

  /** Start background initialization: hydrate from disk cache if valid and schedule refresh. */
  start(): void {
    this.ctx.effect(() => {
      const disposeCredListener = this.ctx.on('credentials/reference-updated', (ref) => {
        if (ref !== this.akRef && ref !== this.skRef) return
        void this.sync({ force: true }).catch((error: unknown) => {
          this.logError('credential-triggered sync failed', error)
        })
      })
      return () => {
        this.disposed = true
        disposeCredListener()
        this.clearTimer()
        this.activeAbort?.abort()
        this.activeAbort = undefined
        this.registration?.()
        this.registration = undefined
      }
    }, 'llm-pi-ai-intranet-sync: lifecycle')

    if (this.config.syncOnStart) {
      void this.sync().catch((error: unknown) => {
        this.logError('initial sync failed', error)
      })
    }
  }

  /**
   * Ensure the intranet provider route is synced, honoring the configured TTL unless `force` is set.
   * Concurrent calls coalesce onto one in-flight operation.
   * @param options - pass `{ force: true }` to bypass the TTL cache.
   * @returns whether the sync served from cache, fetched remotely, or skipped due to missing credentials.
   */
  async sync(options: { force?: boolean } = {}): Promise<IntranetSyncResult> {
    if (this.disposed) return { source: 'skipped', modelCount: this.modelCount }
    if (this.inFlight !== undefined) return this.inFlight
    const task = this.runSync(options.force === true)
    this.inFlight = task
    try {
      return await task
    } finally {
      if (this.inFlight === task) this.inFlight = undefined
    }
  }

  private async runSync(force: boolean): Promise<IntranetSyncResult> {
    const creds = await this.resolveExchangeCredentials()
    if (creds === undefined) {
      this.state = 'missing-credentials'
      this.lastError = `missing ${this.config.akEnv} or ${this.config.skEnv}`
      this.clearTimer()
      return { source: 'skipped', modelCount: this.modelCount }
    }

    const now = this.now()
    const akChanged = this.lastAkHash !== undefined && this.lastAkHash !== creds.akHash
    const ttlMs = this.config.refreshIntervalMs

    if (!force && !akChanged && this.lastSyncedAt !== undefined && ttlMs > 0) {
      const age = now - this.lastSyncedAt
      if (age >= 0 && age < ttlMs && this.registration !== undefined) {
        this.scheduleNext(ttlMs - age)
        return { source: 'cache', modelCount: this.modelCount }
      }
    }

    // Hydrate from disk cache on cold start so restarts avoid redundant server requests.
    if (!force && this.registration === undefined && this.config.cachePath !== undefined) {
      const cached = await readDiskCache(this.config.cachePath)
      if (cached !== undefined && cached.exchangeUrl === this.exchangeUrl && cached.akHash === creds.akHash) {
        await this.applyPayload(cached.payload, creds.akHash, cached.fetchedAt)
        const age = now - cached.fetchedAt
        if (ttlMs > 0 && age >= 0 && age < ttlMs) {
          this.scheduleNext(ttlMs - age)
          return { source: 'cache', modelCount: this.modelCount }
        }
      }
    }

    this.state = 'syncing'
    try {
      const payload = await this.fetchExchange(creds)
      if (this.disposed) return { source: 'skipped', modelCount: this.modelCount }
      const fetchedAt = this.now()
      await this.applyPayload(payload, creds.akHash, fetchedAt)
      this.failureStreak = 0
      this.lastError = undefined
      if (this.config.cachePath !== undefined) {
        try {
          await writeDiskCache(this.config.cachePath, {
            version: CACHE_SCHEMA_VERSION,
            fetchedAt,
            exchangeUrl: this.exchangeUrl,
            akHash: creds.akHash,
            payload,
          })
        } catch (cacheError) {
          this.logError('failed to persist disk cache', cacheError)
        }
      }
      if (ttlMs > 0) this.scheduleNext(ttlMs)
      return { source: 'remote', modelCount: this.modelCount }
    } catch (error) {
      if (this.disposed) return { source: 'skipped', modelCount: this.modelCount }
      this.failureStreak += 1
      this.lastError = error instanceof Error ? error.message : String(error)
      if (this.registration === undefined) this.state = 'error'
      else this.state = 'ready'
      const backoff = Math.min(
        this.config.retryCooldownMs * (2 ** Math.min(this.failureStreak - 1, 5)),
        ttlMs > 0 ? ttlMs : this.config.retryCooldownMs * 32,
      )
      this.scheduleNext(backoff)
      throw error
    }
  }

  private async resolveExchangeCredentials(): Promise<ExchangeCredentials | undefined> {
    const [akHit, skHit] = await Promise.all([
      resolveCredentialRef(this.ctx, this.akRef),
      resolveCredentialRef(this.ctx, this.skRef),
    ])
    const ak = akHit?.trim() ?? ''
    const sk = skHit?.trim() ?? ''
    if (ak.length === 0 || sk.length === 0) return undefined
    return { ak, sk, akHash: sha256Hex(ak) }
  }

  private async fetchExchange(creds: ExchangeCredentials): Promise<ExchangePayload> {
    const abort = new AbortController()
    this.activeAbort = abort
    const timeout = setTimeout(() => { abort.abort(new Error('exchange request timed out')) }, this.config.requestTimeoutMs)
    try {
      const response = await this.fetchImpl(this.exchangeUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'accept': 'application/json',
        },
        body: JSON.stringify({ ak: creds.ak, sk: creds.sk }),
        signal: abort.signal,
        redirect: 'error',
      })
      if (!response.ok) {
        throw new Error(`${LOG_TAG} exchange endpoint returned HTTP ${String(response.status)}`)
      }
      const text = await readBoundedText(response)
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch (error) {
        throw new Error(`${LOG_TAG} exchange endpoint returned invalid JSON`, { cause: error })
      }
      return parseExchangeResponse(parsed)
    } finally {
      clearTimeout(timeout)
      if (this.activeAbort === abort) this.activeAbort = undefined
    }
  }

  private async applyPayload(payload: ExchangePayload, akHash: string, syncedAt: number): Promise<void> {
    const profile = buildIntranetProfile(payload, {
      displayName: this.config.displayName,
      api: this.config.api,
      apiKeyEnv: this.config.apiKeyEnv,
      stripModelPrefix: this.config.stripModelPrefix,
      ...this.config.defaultContextWindow === undefined ? {} : { defaultContextWindow: this.config.defaultContextWindow },
      ...this.config.defaultMaxTokens === undefined ? {} : { defaultMaxTokens: this.config.defaultMaxTokens },
    })

    const credentials = this.ctx.get('credentials')
    if (credentials !== undefined && this.appliedApiKey !== payload.apikey) {
      await credentials.set(this.apiKeyRef, payload.apikey)
      this.appliedApiKey = payload.apikey
    }

    const profileChanged = !deepEqualJson(profile, this.appliedProfile)
    if (this.registration === undefined) {
      this.registration = this.ctx.piAiProviders.register(this.config.provider, profile)
      this.appliedProfile = profile
    } else if (profileChanged) {
      this.registration.replace(profile)
      this.appliedProfile = profile
      this.ctx.emit('llm/models-updated', this.config.provider)
    }

    this.lastAkHash = akHash
    this.lastSyncedAt = syncedAt
    this.modelCount = profile.models?.length ?? 0
    this.state = 'ready'
  }

  private clearTimer(): void {
    if (this.refreshTimer !== undefined) {
      clearTimeout(this.refreshTimer)
      this.refreshTimer = undefined
    }
    this.nextRefreshAt = undefined
  }

  private scheduleNext(delayMs: number): void {
    this.clearTimer()
    if (this.disposed) return
    const clamped = Math.max(1_000, Math.min(Math.trunc(delayMs), MAX_TIMER_DELAY_MS))
    this.nextRefreshAt = this.now() + clamped
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined
      this.nextRefreshAt = undefined
      void this.sync({ force: true }).catch((error: unknown) => {
        this.logError('scheduled refresh failed', error)
      })
    }, clamped)
    this.refreshTimer.unref?.()
  }

  private logError(context: string, error: unknown): void {
    const detail = error instanceof Error ? error.message : String(error)
    this.ctx.logger.warn(`${LOG_TAG} ${context}: ${detail}`)
  }
}

/**
 * Mount the intranet model sync service and hide its internal config from auto-generated settings pages.
 * @param ctx - Cordis plugin context.
 * @param config - validated sync configuration.
 */
export function apply(ctx: Context, config: IntranetSyncConfig): void {
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  const service = new IntranetLlmSyncService(ctx, config)
  service.start()
}
