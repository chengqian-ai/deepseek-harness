/** Slot and locale namespace declarations for the Plane Autopilot browser plugin. */
import type { SessionReference, SessionTarget } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { PlaneAutopilotKey } from './locales.ts'

/** Props passed to the `plane.autopilot.viewer` root factory. */
export interface AutopilotViewerProps {
  /** Session or subagent address to retain and render. */
  readonly target: SessionTarget
}

/** Host-provided face injected into `plane.autopilot.viewer`. */
export interface AutopilotViewerInjected {
  /** Retain the target Session; caller releases the returned handle on change or unmount. */
  readonly retain: (target: SessionTarget) => SessionReference
}

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** Plane Autopilot embedded ticket conversation viewer. */
    planeAutopilot: true
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Plane Autopilot panel copy. */
    'plane.autopilot': PlaneAutopilotKey
  }

  interface SlotMap {
    /** Embedded DeepSeek conversation view for one Plane Autopilot Session or subagent. */
    'plane.autopilot.conversation': { kind: 'single'; scope: 'session'; owner: Record<string, never> }
  }

  interface SlotFactoryMap {
    /** Retains one work item Session or subagent and mounts its embedded conversation slot. */
    'plane.autopilot.viewer': {
      scope: 'root'
      props: AutopilotViewerProps
      inject: AutopilotViewerInjected
      locale: 'plane.autopilot'
      children: { 'plane.autopilot.conversation': { kind: 'single'; scope: 'session' } }
    }
  }
}
