/** Client entry for the default Plane plugin: mounts the left-sidebar Dashboard entry and main panel. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { PlaneDashboardResponse } from '../types.ts'
import { PlaneDashboardIcon } from './PlaneDashboardIcon.tsx'
import { PlaneDashboardPage, type PlaneDashboardInjected } from './PlaneDashboardPage.tsx'
import { de, en, es, fr, ja, pt, ru, zh, type PlaneDashboardKey } from './locales.ts'

export type { PlaneDashboardInjected, PlaneDashboardPageProps } from './PlaneDashboardPage.tsx'
export type { PlaneDashboardKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Plane Dashboard panel copy. */
    'plane.dashboard': PlaneDashboardKey
  }
}

const NS = 'plane.dashboard'
const PANEL_ID = 'plane-dashboard' as MainPanelId

/** Required browser services for the left-sidebar entry, main panel, and session creation. */
export const inject = ['slots', 'locale', 'uiWorkspace']

async function fetchDashboardApi(workspaceSlug?: string): Promise<PlaneDashboardResponse> {
  const query = workspaceSlug ? `?workspaceSlug=${encodeURIComponent(workspaceSlug)}` : ''
  try {
    const response = await fetch(`/api/plane/dashboard${query}`, {
      method: 'GET',
      credentials: 'same-origin',
    })
    const parsed: unknown = await response.json().catch(() => undefined)
    if (typeof parsed === 'object' && parsed !== null && 'ok' in parsed) {
      return parsed as PlaneDashboardResponse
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
 * Register the Plane Dashboard entry in the left sidebar (`sidebar.panellist`) and its `main` panel.
 * @param ctx - browser plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'plane: dashboard dictionaries')
  const t = ctx.locale.bind(NS)
  const injected: PlaneDashboardInjected = {
    loadDashboard: workspaceSlug => fetchDashboardApi(workspaceSlug),
    startWorkItemSession: (prompt) => {
      ctx.uiWorkspace.startSession(undefined, { prompt, whenDraftExists: 'append' })
    },
  }

  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: () => injected,
  }, PlaneDashboardPage))

  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 5,
    locale: NS,
    label: () => t('panel'),
  }, PlaneDashboardIcon))
}
