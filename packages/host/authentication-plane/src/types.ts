/** Shared contracts for Plane PAT authentication and safe Host-to-Client status views. */

/** Sanitized Plane user identity returned by `GET /api/v1/users/me/`. */
export interface PlaneUserProfile {
  /** Stable Plane user UUID. */
  readonly id: string
  /** Primary Plane account email. */
  readonly email: string
  /** Display name resolved from `display_name`, `first_name` + `last_name`, or `email`. */
  readonly displayName: string
  /** Profile avatar URL when available. */
  readonly avatarUrl: string | null
}

/** Safe Plane authentication status exposed to the Settings UI (never contains the raw PAT). */
export interface PlaneAuthStatus {
  /** Whether a Plane origin is configured (from plugin config or stored binding). */
  readonly configured: boolean
  /** Whether a verified Plane PAT binding is currently stored on the Host. */
  readonly connected: boolean
  /** Active Plane origin URL (e.g. `https://plane-dev.idadt-tech.com`), or null when unset. */
  readonly origin: string | null
  /** Whether the Plane origin is locked by Host configuration and cannot be changed from UI. */
  readonly originLocked: boolean
  /** Optional Plane workspace slug enforced during verification, or null when unrestricted. */
  readonly workspaceSlug: string | null
  /** Masked tail hint of the stored PAT (e.g. `••••a1b2`), or null when disconnected. */
  readonly tokenHint: string | null
  /** Sanitized Plane profile from the latest successful verification, or null when disconnected. */
  readonly profile: PlaneUserProfile | null
  /** Unix millisecond timestamp of the latest successful verification, or null when disconnected. */
  readonly updatedAt: number | null
}

/** Machine-readable failure codes returned by Plane PAT verification and HTTP endpoints. */
export type PlaneAuthErrorCode =
  | 'plane/origin-missing'
  | 'plane/origin-invalid'
  | 'plane/origin-locked'
  | 'plane/pat-required'
  | 'plane/pat-invalid'
  | 'plane/user-inactive'
  | 'plane/workspace-forbidden'
  | 'plane/rate-limited'
  | 'plane/network-error'
  | 'plane/upstream-error'
  | 'plane/not-connected'
  | 'plane/bad-request'

/** Outcome of verifying a Plane Personal Access Token against Plane's API. */
export type PlaneVerifyResult =
  | { readonly ok: true; readonly profile: PlaneUserProfile }
  | { readonly ok: false; readonly code: PlaneAuthErrorCode; readonly message: string; readonly httpStatus?: number }

/** JSON response body returned by `POST /auth/plane/login`. */
export type PlaneLoginResponse =
  | { readonly ok: true; readonly profile: PlaneUserProfile; readonly redirectTo: string }
  | { readonly ok: false; readonly code: PlaneAuthErrorCode; readonly message: string }

/** JSON response body returned by authenticated `/api/plane-auth/*` endpoints. */
export type PlaneSettingsResponse =
  | { readonly ok: true; readonly status: PlaneAuthStatus }
  | { readonly ok: false; readonly code: PlaneAuthErrorCode; readonly message: string; readonly status?: PlaneAuthStatus }
