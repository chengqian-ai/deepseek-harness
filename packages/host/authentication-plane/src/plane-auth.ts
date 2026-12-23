/** Signed authority-bound cookies, Host credential persistence, and live Peer management for Plane PAT logins. */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionTrustRequest, PeerScope } from '@deepseek-ai/dsh-client-connection'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { CredentialProvider, CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type { PlaneAuthStatus, PlaneUserProfile } from './types.ts'

const SECRET_RECORD_KEY = credentialKey('plane-auth', 'cookie-secret')
const PAT_RECORD_KEY = credentialKey('plane-auth', 'pat')
const COOKIE_PREFIX = 'dsh-plane-auth-'
const DAY_MS = 24 * 60 * 60 * 1000
const SECRET_BYTES = 32
const NONCE_BYTES = 16
const STORED_VERSION = 1
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/

interface StoredSecret {
  readonly version: typeof STORED_VERSION
  readonly secret: string
}

/** Stored Host-only Plane PAT binding persisted in the credential store. */
export interface StoredPlaneBinding {
  readonly version: typeof STORED_VERSION
  readonly origin: string
  readonly pat: string
  readonly profile: PlaneUserProfile
  readonly updatedAt: number
}

interface PlaneCookiePayload {
  readonly version: typeof STORED_VERSION
  readonly authority: string
  readonly userId: string
  readonly email: string
  readonly nonce: string
  readonly issuedAt: number
  readonly expiresAt: number
}

/** Verified Plane browser session extracted from a signed Cookie. */
export interface VerifiedPlaneCookie {
  readonly fingerprint: string
  readonly authority: string
  readonly userId: string
  readonly email: string
  readonly issuedAt: number
  readonly expiresAt: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function encodeBase64Url(value: Uint8Array): string {
  return Buffer.from(value).toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '')
}

function decodeBase64Url(value: string): Buffer | undefined {
  if (!BASE64URL_PATTERN.test(value) || value.length % 4 === 1) return undefined
  const padding = '='.repeat((4 - value.length % 4) % 4)
  const decoded = Buffer.from(value.replaceAll('-', '+').replaceAll('_', '/') + padding, 'base64')
  return encodeBase64Url(decoded) === value ? decoded : undefined
}

function readHeader(
  headers: ConnectionTrustRequest['headers'],
  name: string,
): string | undefined {
  if (headers instanceof Headers) {
    return headers.get(name) ?? undefined
  }
  const value = headers[name] ?? headers[name.toLowerCase()]
  if (Array.isArray(value)) return value.join('; ')
  return typeof value === 'string' ? value : undefined
}

function normalizeAuthority(hostHeader: string | undefined, secure: boolean): string | undefined {
  if (hostHeader === undefined) return undefined
  const trimmed = hostHeader.trim()
  if (trimmed.length === 0) return undefined
  const scheme = secure ? 'https:' : 'http:'
  try {
    const parsed = new URL(`${scheme}//${trimmed}`)
    return `${scheme}//${parsed.host}`
  } catch {
    // Malformed Host header cannot bind a cookie authority.
    return undefined
  }
}

function cookieNameForAuthority(authority: string): string {
  const digest = createHash('sha256').update(authority).digest()
  return `${COOKIE_PREFIX}${encodeBase64Url(digest)}`
}

function readCookieValue(cookieHeader: string | undefined, targetName: string): string | undefined {
  if (cookieHeader === undefined) return undefined
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    const name = part.slice(0, eq).trim()
    if (name === targetName) return part.slice(eq + 1).trim()
  }
  return undefined
}

/**
 * Produce a safe masked tail hint for a Plane PAT without revealing its secret prefix.
 * @param pat - raw Plane Personal Access Token.
 * @returns masked hint showing at most the last 4 characters.
 */
export function maskPlanePat(pat: string): string {
  const trimmed = pat.trim()
  if (trimmed.length <= 4) return '••••'
  return `••••${trimmed.slice(-4)}`
}

function parseStoredBinding(record: CredentialRecord | undefined): StoredPlaneBinding | undefined {
  if (record?.kind !== 'grant' || !isRecord(record.payload)) return undefined
  const payload = record.payload
  if (payload.version !== STORED_VERSION) return undefined
  if (typeof payload.origin !== 'string' || typeof payload.pat !== 'string' || typeof payload.updatedAt !== 'number') return undefined
  if (!isRecord(payload.profile)) return undefined
  const { id, email, displayName, avatarUrl } = payload.profile
  if (typeof id !== 'string' || typeof email !== 'string' || typeof displayName !== 'string') return undefined
  if (avatarUrl !== null && typeof avatarUrl !== 'string') return undefined
  return {
    version: STORED_VERSION,
    origin: payload.origin,
    pat: payload.pat,
    profile: { id, email, displayName, avatarUrl },
    updatedAt: payload.updatedAt,
  }
}

/** Minimal CredentialProvider record operations needed by {@link PlaneAuth}. */
export type PlaneCredentialStore = Pick<CredentialProvider, 'readRecord' | 'modifyRecord' | 'deleteRecord'>

async function loadOrCreateSecret(credentials: PlaneCredentialStore): Promise<Buffer> {
  const existing = await credentials.readRecord(SECRET_RECORD_KEY)
  if (existing?.kind === 'grant' && isRecord(existing.payload)) {
    const payload = existing.payload as Partial<StoredSecret>
    if (payload.version === STORED_VERSION && typeof payload.secret === 'string') {
      const decoded = decodeBase64Url(payload.secret)
      if (decoded !== undefined && decoded.length === SECRET_BYTES) return decoded
    }
  }
  const secret = randomBytes(SECRET_BYTES)
  await credentials.modifyRecord(SECRET_RECORD_KEY, () => Promise.resolve({
    kind: 'grant',
    payload: { version: STORED_VERSION, secret: encodeBase64Url(secret) },
  }))
  return secret
}

/** Options constructing a {@link PlaneAuth} manager. */
export interface PlaneAuthOptions {
  /** Plugin context owning live Peers and disposal effects. */
  readonly ctx: Context
  /** Credential store persisting the signing secret and bound Plane PAT. */
  readonly credentials: PlaneCredentialStore
  /** Optional Host-configured Plane origin; when set, Settings cannot override it. */
  readonly configuredOrigin?: string | undefined
  /** Optional Plane workspace slug enforced on verification. */
  readonly workspaceSlug?: string | undefined
  /** Browser session cookie lifetime in days. */
  readonly cookieMaxAgeDays: number
}

/**
 * Owns Plane PAT credential persistence, authority-bound Cookie signing/verification,
 * and live Peer lifecycles for Plane-authenticated browser sessions.
 */
export class PlaneAuth {
  private readonly peers = new Map<string, PeerScope>()
  private readonly revoked = new Set<string>()
  private binding: StoredPlaneBinding | undefined

  private constructor(
    private readonly options: PlaneAuthOptions,
    private readonly secret: Buffer,
    initialBinding: StoredPlaneBinding | undefined,
  ) {
    this.binding = initialBinding
    options.ctx.effect(() => async () => {
      await this.revokeAllPeers()
    }, 'authentication-plane: browser Peers')
  }

  /**
   * Initialize the Plane authentication manager, loading its signing secret and any stored PAT binding.
   * @param options - plugin context, credential provider, and validated configuration.
   * @returns initialized manager ready to authenticate requests.
   */
  static async create(options: PlaneAuthOptions): Promise<PlaneAuth> {
    const [secret, rawBinding] = await Promise.all([
      loadOrCreateSecret(options.credentials),
      options.credentials.readRecord(PAT_RECORD_KEY),
    ])
    return new PlaneAuth(options, secret, parseStoredBinding(rawBinding))
  }

  /** Active Plane origin (configured origin takes precedence over stored binding origin). */
  get activeOrigin(): string | undefined {
    return this.options.configuredOrigin ?? this.binding?.origin
  }

  /** Whether the Plane origin is locked by Host configuration. */
  get originLocked(): boolean {
    return this.options.configuredOrigin !== undefined
  }

  /** Optional workspace slug enforced during verification. */
  get workspaceSlug(): string | undefined {
    return this.options.workspaceSlug
  }

  /** Current Host-only Plane PAT binding, if any. */
  getBinding(): StoredPlaneBinding | undefined {
    return this.binding
  }

  /** Safe status projection for Settings UI and diagnostics (never includes the raw PAT). */
  getStatus(): PlaneAuthStatus {
    const binding = this.binding
    const origin = this.activeOrigin ?? null
    return {
      configured: origin !== null,
      connected: binding !== undefined,
      origin,
      originLocked: this.originLocked,
      workspaceSlug: this.options.workspaceSlug ?? null,
      tokenHint: binding === undefined ? null : maskPlanePat(binding.pat),
      profile: binding?.profile ?? null,
      updatedAt: binding?.updatedAt ?? null,
    }
  }

  /**
   * Persist a verified Plane PAT binding in the Host credential store.
   * @param origin - canonical Plane origin URL.
   * @param pat - verified Plane Personal Access Token.
   * @param profile - sanitized Plane user profile returned by Plane.
   * @returns updated safe status snapshot.
   */
  async saveBinding(origin: string, pat: string, profile: PlaneUserProfile): Promise<PlaneAuthStatus> {
    const next: StoredPlaneBinding = {
      version: STORED_VERSION,
      origin,
      pat: pat.trim(),
      profile,
      updatedAt: Date.now(),
    }
    await this.options.credentials.modifyRecord(PAT_RECORD_KEY, () => Promise.resolve({
      kind: 'grant',
      payload: next,
    }))
    this.binding = next
    return this.getStatus()
  }

  /**
   * Remove the stored Plane PAT binding from the Host credential store.
   * @param revokeSessions - when true, also disposes active Plane-authenticated browser Peers.
   * @returns updated safe status snapshot.
   */
  async clearBinding(revokeSessions = false): Promise<PlaneAuthStatus> {
    await this.options.credentials.deleteRecord(PAT_RECORD_KEY)
    this.binding = undefined
    if (revokeSessions) {
      await this.revokeAllPeers()
    }
    return this.getStatus()
  }

  /**
   * Issue a signed `Set-Cookie` header value for a verified Plane user on the current request's authority.
   * @param request - incoming HTTP request supplying the `Host` header.
   * @param secure - whether the listener serves HTTPS.
   * @param profile - verified Plane user profile.
   * @returns formatted `Set-Cookie` header string, or `undefined` when the request authority is invalid.
   */
  issueSessionCookie(request: ConnectionTrustRequest, secure: boolean, profile: PlaneUserProfile): string | undefined {
    const authority = normalizeAuthority(readHeader(request.headers, 'host'), secure)
    if (authority === undefined) return undefined
    const issuedAt = Date.now()
    const maxAgeSeconds = Math.floor(this.options.cookieMaxAgeDays * 86_400)
    const payload: PlaneCookiePayload = {
      version: STORED_VERSION,
      authority,
      userId: profile.id,
      email: profile.email,
      nonce: encodeBase64Url(randomBytes(NONCE_BYTES)),
      issuedAt,
      expiresAt: issuedAt + this.options.cookieMaxAgeDays * DAY_MS,
    }
    const encoded = encodeBase64Url(Buffer.from(JSON.stringify(payload), 'utf8'))
    const signature = encodeBase64Url(createHmac('sha256', this.secret).update(encoded).digest())
    const name = cookieNameForAuthority(authority)
    const attrs = [
      `${name}=${encoded}.${signature}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${maxAgeSeconds}`,
    ]
    if (secure) attrs.push('Secure')
    return attrs.join('; ')
  }

  /**
   * Build a `Set-Cookie` header value that clears the Plane session cookie for the current authority.
   * @param request - incoming HTTP request supplying the `Host` header.
   * @param secure - whether the listener serves HTTPS.
   * @returns clearing `Set-Cookie` header string, or `undefined` when authority is invalid.
   */
  clearSessionCookie(request: ConnectionTrustRequest, secure: boolean): string | undefined {
    const authority = normalizeAuthority(readHeader(request.headers, 'host'), secure)
    if (authority === undefined) return undefined
    const name = cookieNameForAuthority(authority)
    const attrs = [`${name}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0']
    if (secure) attrs.push('Secure')
    return attrs.join('; ')
  }

  /**
   * Verify a request's Plane session Cookie synchronously.
   * @param request - incoming HTTP or upgrade request.
   * @param secure - whether the listener serves HTTPS.
   * @returns verified cookie details, or `undefined` when absent, tampered, expired, or revoked.
   */
  verifySessionCookie(request: ConnectionTrustRequest, secure: boolean): VerifiedPlaneCookie | undefined {
    const authority = normalizeAuthority(readHeader(request.headers, 'host'), secure)
    if (authority === undefined) return undefined
    const raw = readCookieValue(readHeader(request.headers, 'cookie'), cookieNameForAuthority(authority))
    if (raw === undefined) return undefined
    const dot = raw.indexOf('.')
    if (dot === -1 || raw.indexOf('.', dot + 1) !== -1) return undefined
    const encoded = raw.slice(0, dot)
    const sigText = raw.slice(dot + 1)
    const receivedSig = decodeBase64Url(sigText)
    if (receivedSig === undefined) return undefined
    const expectedSig = createHmac('sha256', this.secret).update(encoded).digest()
    if (receivedSig.length !== expectedSig.length || !timingSafeEqual(receivedSig, expectedSig)) return undefined
    const decodedBytes = decodeBase64Url(encoded)
    if (decodedBytes === undefined) return undefined
    let parsed: unknown
    try {
      parsed = JSON.parse(decodedBytes.toString('utf8'))
    } catch {
      // Malformed payload JSON cannot authenticate.
      return undefined
    }
    if (!isRecord(parsed)) return undefined
    if (
      parsed.version !== STORED_VERSION
      || parsed.authority !== authority
      || typeof parsed.userId !== 'string'
      || typeof parsed.email !== 'string'
      || typeof parsed.nonce !== 'string'
      || typeof parsed.issuedAt !== 'number'
      || typeof parsed.expiresAt !== 'number'
    ) {
      return undefined
    }
    if (Date.now() >= parsed.expiresAt) return undefined
    const fingerprint = createHash('sha256').update(`${authority}\0${parsed.nonce}`).digest('base64url')
    if (this.revoked.has(fingerprint)) return undefined
    return {
      fingerprint,
      authority,
      userId: parsed.userId,
      email: parsed.email,
      issuedAt: parsed.issuedAt,
      expiresAt: parsed.expiresAt,
    }
  }

  /**
   * Authenticate one request and return or create its live `PeerScope`.
   * @param request - incoming HTTP or upgrade request.
   * @param secure - whether the listener serves HTTPS.
   * @returns admitted Peer, or `undefined` when no valid Plane cookie is present.
   */
  authenticateRequest(request: ConnectionTrustRequest, secure: boolean): PeerScope | undefined {
    const verified = this.verifySessionCookie(request, secure)
    if (verified === undefined) return undefined
    const existing = this.peers.get(verified.fingerprint)
    if (existing !== undefined && !existing.signal.aborted) return existing
    const peer = this.options.ctx.connection.createPeer({
      principal: { kind: 'owner' },
      interactions: 'answer',
    })
    this.peers.set(verified.fingerprint, peer)
    peer.ctx.effect(() => () => {
      if (this.peers.get(verified.fingerprint) === peer) {
        this.peers.delete(verified.fingerprint)
      }
    }, 'authentication-plane: peer registry')
    return peer
  }

  /**
   * Revoke the Plane cookie carried by `request` and dispose its live Peer if present.
   * @param request - incoming logout request.
   * @param secure - whether the listener serves HTTPS.
   */
  async revokeRequestSession(request: ConnectionTrustRequest, secure: boolean): Promise<void> {
    const verified = this.verifySessionCookie(request, secure)
    if (verified === undefined) return
    this.revoked.add(verified.fingerprint)
    const peer = this.peers.get(verified.fingerprint)
    this.peers.delete(verified.fingerprint)
    if (peer !== undefined && !peer.signal.aborted) {
      await peer.dispose()
    }
  }

  /** Dispose every active Plane-authenticated browser Peer. */
  async revokeAllPeers(): Promise<void> {
    const active = [...this.peers.entries()]
    this.peers.clear()
    for (const [fingerprint] of active) {
      this.revoked.add(fingerprint)
    }
    await Promise.all(active.map(async ([, peer]) => {
      if (!peer.signal.aborted) await peer.dispose()
    }))
  }
}
