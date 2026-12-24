/** Embedded DeepSeek conversation view for a Plane Autopilot work item Session or subagent. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { SessionReference, SessionTarget } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ConversationViewsProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { FactoryComponentPropsOf, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from './slots.ts'
import css from './PlaneAutopilotPage.module.css'

/**
 * Render the Chat view only inside the embedded conversation host.
 * @param props - conversation views slot props.
 * @returns embedded chat slot.
 */
export function AutopilotChatView(props: ConversationViewsProps): ReactNode {
  return <>{props.renderSlot('conversation.session', { view: 'chat' })}</>
}

/** Runtime props of the `plane.autopilot.conversation` session-scoped slot. */
export type AutopilotConversationProps = PropsRuntime<'plane.autopilot.conversation'> & PropsRenderFactories

const NOOP_WORKSPACE = (): Promise<void> => Promise.resolve()

/**
 * Render the shared DeepSeek conversation content for the retained autopilot Session or subagent.
 * @param props - session-scoped slot runtime props.
 * @returns embedded conversation element.
 */
export function AutopilotConversation({ sessionId, renderFactorySlot }: AutopilotConversationProps): ReactNode {
  return (
    <div className={css.conversationHost} data-plane-autopilot-session={sessionId}>
      {renderFactorySlot('conversation.content', {
        variant: 'embedded',
        phase: 'active',
        hero: false,
        onWorkspaceSelected: NOOP_WORKSPACE,
      }, {
        slots: { views: AutopilotChatView },
      })}
    </div>
  )
}

/** Runtime props of the `plane.autopilot.viewer` root factory. */
export type AutopilotViewerRuntimeProps = FactoryComponentPropsOf<'plane.autopilot.viewer'>

function targetKey(target: SessionTarget): string {
  return typeof target === 'string' ? target : `${target.parentSessionId}::${target.childSessionId}`
}

/**
 * Retain one work item Session or subagent and render its embedded DeepSeek conversation.
 * Releases the previous retention cleanly when the selected ticket/tab changes or the page unmounts.
 * @param props - target Session and injected retain helper.
 * @returns retained Session provider wrapping `plane.autopilot.conversation`.
 */
export function AutopilotViewer({ target, retain, renderSlot, SessionProvider, t }: AutopilotViewerRuntimeProps): ReactNode {
  const [reference, setReference] = useState<SessionReference | null>(null)
  const [failed, setFailed] = useState(false)
  const held = useRef<{ readonly key: string; readonly ref: SessionReference } | null>(null)
  const key = targetKey(target)

  useEffect(() => {
    setFailed(false)
    if (held.current?.key === key) return
    held.current?.ref.release()
    held.current = null
    try {
      const next = retain(target)
      held.current = { key, ref: next }
      setReference(next)
    } catch {
      // Session retention failed (e.g. disconnected controller); show fallback notice.
      setReference(null)
      setFailed(true)
    }
  }, [key, retain, target])

  useEffect(() => () => {
    held.current?.ref.release()
    held.current = null
  }, [])

  if (failed) {
    return (
      <div className={css.emptyPanel} role="status">
        <p className={css.emptyBody}>{t('conversationUnavailable')}</p>
      </div>
    )
  }
  if (reference === null) {
    return <div className={css.emptyPanel} />
  }
  return (
    <SessionProvider session={reference}>
      {renderSlot('plane.autopilot.conversation', {})}
    </SessionProvider>
  )
}
