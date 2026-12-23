/** Client plugin registering the Plane settings section and Host HTTP calls. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { PlaneSettingsResponse } from '@deepseek-ai/dsh-host-authentication-plane/types'
import { PlaneSection, type PlaneSectionInjected } from './PlaneSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh, type PlaneSettingsKey } from './locales.ts'

export type { PlaneSectionInjected, PlaneSectionProps } from './PlaneSection.tsx'
export type { PlaneSettingsKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Plane PAT settings section copy. */
    'settings.plane': PlaneSettingsKey
  }
}

const NS = 'settings.plane'

/** Required browser services for registering the Plane settings section. */
export const inject = ['slots', 'locale']

async function callPlaneApi(path: string, init?: RequestInit): Promise<PlaneSettingsResponse> {
  try {
    const response = await fetch(path, {
      credentials: 'same-origin',
      ...init,
    })
    const parsed: unknown = await response.json().catch(() => undefined)
    if (typeof parsed === 'object' && parsed !== null && 'ok' in parsed) {
      return parsed as PlaneSettingsResponse
    }
    return {
      ok: false,
      code: 'plane/upstream-error',
      message: `HTTP ${response.status}`,
    }
  } catch (error) {
    return {
      ok: false,
      code: 'plane/network-error',
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Register the `settings.plane` dictionary and the Plane section in Settings.
 * @param ctx - browser plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-settings-plane: dictionaries')
  const t = ctx.locale.bind(NS)
  const operations: PlaneSectionInjected = {
    loadStatus: () => callPlaneApi('/api/plane-auth/status', { method: 'GET' }),
    configure: input => callPlaneApi('/api/plane-auth/configure', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }),
    testConnection: () => callPlaneApi('/api/plane-auth/test', { method: 'POST' }),
    disconnect: () => callPlaneApi('/api/plane-auth/disconnect', { method: 'POST' }),
    signOut: async () => {
      await fetch('/auth/plane/logout', { method: 'POST', credentials: 'same-origin' })
      window.location.assign('/auth/plane/login')
    },
  }
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'plane',
    order: 55,
    label: () => t('nav'),
    locale: NS,
    inject: () => operations,
  }, PlaneSection))
}
