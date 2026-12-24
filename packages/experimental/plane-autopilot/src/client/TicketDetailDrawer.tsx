/** Latest Agent comment preview card (shown in the chat area) and right-side Plane work item detail drawer. */
import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AutopilotPhase, TicketCommentItem, TicketRecord } from '../types.ts'
import type { PostTicketCommentApiResult } from './api.ts'
import css from './PlaneAutopilotPage.module.css'

/** Resolved latest Agent comment displayed in the chat-area GUI card. */
export interface LatestAgentComment {
  /** Clean plain-text content with the configured agent comment prefix stripped. */
  readonly text: string
  /** ISO-8601 timestamp when known, or null for locally synthesized previews. */
  readonly createdAt: string | null
  /** False while the comment is still queued in `pendingComment` awaiting Plane delivery. */
  readonly synced: boolean
}

const COLLAPSE_CHAR_THRESHOLD = 160
const COLLAPSE_LINE_THRESHOLD = 4
const INITIAL_LIST_ITEMS = 3

function renderPlainString(item: string): ReactNode {
  return item
}

function renderQuestionItem(item: { readonly question: string; readonly reason: string }): ReactNode {
  return (
    <>
      <div>{item.question}</div>
      <div className={css.drawerMuted}>{item.reason}</div>
    </>
  )
}

function htmlToPlainText(html: string): string {
  return html
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|li|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, '\'')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

/**
 * Format an ISO-8601 string or epoch timestamp as `YYYY-MM-DD HH:mm`.
 * @param value - ISO-8601 string or epoch milliseconds.
 * @returns compact local timestamp string.
 */
export function formatCommentTime(value: string | number): string {
  const ms = typeof value === 'number' ? value : Date.parse(value)
  if (Number.isNaN(ms)) return String(value)
  const date = new Date(ms)
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/**
 * Strip the configured agent comment prefix from the start of a comment body for clean card display.
 * @param text - plain-text comment body.
 * @param prefix - configured comment prefix (e.g. `【Agent评论】：`).
 * @returns body without the leading prefix.
 */
export function stripCommentPrefix(text: string, prefix: string): string {
  const trimmed = text.trimStart()
  const normalizedPrefix = prefix.trim()
  if (normalizedPrefix.length > 0 && trimmed.startsWith(normalizedPrefix)) {
    return trimmed.slice(normalizedPrefix.length).trimStart()
  }
  return trimmed
}

/**
 * Resolve the single latest Agent comment to show in the chat area card.
 * Prefers an unsent `pendingComment`, then the newest Agent comment fetched from Plane, and finally
 * falls back to the ticket's structured delivery/analysis summary while Plane comments load or are offline.
 * @param ticket - currently selected work item.
 * @param comments - Plane comments fetched for the work item (oldest first).
 * @param commentPrefix - configured engine comment prefix.
 * @returns the latest Agent comment summary, or null if the work item has none yet.
 */
export function resolveLatestAgentComment(
  ticket: TicketRecord,
  comments: readonly TicketCommentItem[],
  commentPrefix: string,
): LatestAgentComment | null {
  if (ticket.pendingComment !== null && ticket.pendingComment.trim().length > 0) {
    const plain = stripCommentPrefix(htmlToPlainText(ticket.pendingComment), commentPrefix)
    if (plain.length > 0) {
      return { text: plain, createdAt: null, synced: false }
    }
  }
  for (let index = comments.length - 1; index >= 0; index -= 1) {
    const comment = comments[index]
    if (comment === undefined || !comment.isAgent) continue
    const plain = stripCommentPrefix(comment.text, commentPrefix)
    if (plain.length > 0) {
      return { text: plain, createdAt: comment.createdAt, synced: true }
    }
  }
  if (ticket.delivery !== null && ticket.delivery.summary.trim().length > 0) {
    return { text: ticket.delivery.summary.trim(), createdAt: null, synced: true }
  }
  if (ticket.analysis !== null) {
    if (ticket.analysis.verdict === 'blocked') {
      const questions = ticket.analysis.questions.map((item, idx) => `${idx + 1}. ${item.question}`).join('\n')
      return {
        text: questions.length > 0 ? `${ticket.analysis.summary}\n${questions}` : ticket.analysis.summary,
        createdAt: null,
        synced: true,
      }
    }
    const plan = ticket.analysis.plan.map((step, idx) => `${idx + 1}. ${step}`).join('\n')
    return {
      text: plan.length > 0 ? `${ticket.analysis.summary}\n${plan}` : ticket.analysis.summary,
      createdAt: null,
      synced: true,
    }
  }
  return null
}

function phasePillClass(phase: AutopilotPhase): string {
  switch (phase) {
    case 'blocked':
      return css.phaseBlocked ?? ''
    case 'analyzing':
    case 'developing':
      return css.phaseRunning ?? ''
    case 'done':
      return css.phaseDone ?? ''
    case 'failed':
      return css.phaseFailed ?? ''
    case 'queued':
    case 'ready':
    case 'cancelled':
      return css.phaseNeutral ?? ''
  }
}

function isLongText(text: string): boolean {
  if (text.length > COLLAPSE_CHAR_THRESHOLD) return true
  let newlines = 0
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') {
      newlines += 1
      if (newlines >= COLLAPSE_LINE_THRESHOLD) return true
    }
  }
  return false
}

function CollapsibleText({
  text, className, t,
}: {
  readonly text: string
  readonly className: string | undefined
  readonly t: PropsLocale<'plane.autopilot'>['t']
}): ReactNode {
  const [expanded, setExpanded] = useState(false)
  const collapsible = isLongText(text)
  const baseClass = className ?? ''
  return (
    <div className={css.collapsibleBlock}>
      <div className={collapsible && !expanded ? `${baseClass} ${css.clampedBlock ?? ''}` : baseClass}>
        {text}
      </div>
      {collapsible && (
        <button
          type="button"
          className={css.collapseToggle}
          aria-expanded={expanded}
          onClick={() => { setExpanded(open => !open) }}
        >
          {expanded ? t('collapseLess') : t('expandMore')}
        </button>
      )}
    </div>
  )
}

function CollapsibleList<T>({
  items, ordered, renderItem, t,
}: {
  readonly items: readonly T[]
  readonly ordered: boolean
  readonly renderItem: (item: T, index: number) => ReactNode
  readonly t: PropsLocale<'plane.autopilot'>['t']
}): ReactNode {
  const [expanded, setExpanded] = useState(false)
  const collapsible = items.length > INITIAL_LIST_ITEMS
  const visible = collapsible && !expanded ? items.slice(0, INITIAL_LIST_ITEMS) : items
  const remaining = items.length - INITIAL_LIST_ITEMS
  const ListTag = ordered ? 'ol' : 'ul'
  return (
    <div className={css.collapsibleBlock}>
      <ListTag className={css.drawerList}>
        {visible.map((item, index) => (
          <li key={index}>{renderItem(item, index)}</li>
        ))}
      </ListTag>
      {collapsible && (
        <button
          type="button"
          className={css.collapseToggle}
          aria-expanded={expanded}
          onClick={() => { setExpanded(open => !open) }}
        >
          {expanded ? t('collapseLess') : t('expandRemainingItems', { n: remaining })}
        </button>
      )}
    </div>
  )
}

/** Props of {@link AgentCommentCard}. */
export interface AgentCommentCardProps {
  /** Latest Agent comment to preview. */
  readonly comment: LatestAgentComment
  /** Fallback timestamp (ISO-8601 or epoch ms) when the preview has no Plane comment timestamp. */
  readonly fallbackTimestamp: string | number
  /** Whether the right-side work item detail panel is currently open. */
  readonly drawerOpen: boolean
  /** Open or focus the right-side Plane work item detail panel. */
  readonly onOpenDetails: () => void
  /** Locale translator. */
  readonly t: PropsLocale<'plane.autopilot'>['t']
}

/**
 * Interactive GUI card pinned in the chat area showing the latest Agent comment content.
 * Clicking the card opens the right-side Plane work item detail panel.
 * @param props - latest comment preview, fallback timestamp, drawer state, click handler, and translator.
 * @returns clickable comment card element.
 */
export function AgentCommentCard({
  comment, fallbackTimestamp, drawerOpen, onOpenDetails, t,
}: AgentCommentCardProps): ReactNode {
  const timeLabel = formatCommentTime(comment.createdAt ?? fallbackTimestamp)
  return (
    <div className={css.agentCommentWrap}>
      <button
        type="button"
        className={drawerOpen ? css.agentCommentCardActive : css.agentCommentCard}
        aria-expanded={drawerOpen}
        onClick={onOpenDetails}
      >
        <div className={css.agentCommentHead}>
          <span className={css.agentCommentMeta}>
            <span className={css.agentCommentBadge}>{t('agentCommentBadge')}</span>
            <span className={comment.synced ? css.agentCommentSyncPill : css.agentCommentPendingPill}>
              {comment.synced ? t('agentCommentSynced') : t('agentCommentPending')}
            </span>
            <span className={css.agentCommentTime}>{timeLabel}</span>
          </span>
          <span className={css.agentCommentAction}>{t('agentCommentViewDetails')} →</span>
        </div>
        <div className={css.agentCommentBody}>{comment.text}</div>
      </button>
    </div>
  )
}

/** Props of {@link TicketDetailDrawer}. */
export interface TicketDetailDrawerProps {
  /** Currently selected work item. */
  readonly ticket: TicketRecord
  /** Display name of the ticket's Plane project. */
  readonly projectName: string
  /** Plane comments loaded for this work item (oldest first). */
  readonly comments: readonly TicketCommentItem[]
  /** Configured agent comment prefix for stripping from Agent comment text. */
  readonly commentPrefix: string
  /** Whether comments are currently being loaded. */
  readonly loading: boolean
  /** Error message when Plane comments could not be loaded, or null. */
  readonly commentsError: string | null
  /** Whether Plane is currently connected on the Host. */
  readonly connected: boolean
  /** Trigger a fresh Plane comment fetch. */
  readonly onRefresh: () => void
  /** Post a new human comment directly to this Plane work item. */
  readonly onPostComment: (workItemId: string, text: string) => Promise<PostTicketCommentApiResult>
  /** Close the right-side drawer. */
  readonly onClose: () => void
  /** Locale translator. */
  readonly t: PropsLocale<'plane.autopilot'>['t']
}

/**
 * Right-side detail panel displaying Plane work item details, structured analysis/delivery state,
 * the full Plane comment thread with timestamps and default-collapsed long content, and a direct comment box.
 * @param props - selected work item, comments, loading/error states, and actions.
 * @returns docked right-side detail panel.
 */
export function TicketDetailDrawer({
  ticket, projectName, comments, commentPrefix, loading, commentsError, connected,
  onRefresh, onPostComment, onClose, t,
}: TicketDetailDrawerProps): ReactNode {
  const [draft, setDraft] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  useEffect(() => {
    setDraft('')
    setSubmitError(null)
    setSubmitting(false)
  }, [ticket.workItemId])

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [onClose])

  const submitComment = async (): Promise<void> => {
    const text = draft.trim()
    if (text.length === 0 || submitting || !connected) return
    setSubmitting(true)
    setSubmitError(null)
    const result = await onPostComment(ticket.workItemId, text)
    setSubmitting(false)
    if (!result.ok) {
      setSubmitError(result.message)
      return
    }
    setDraft('')
  }

  const onComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault()
      void submitComment()
    }
  }

  const pendingPlain = ticket.pendingComment !== null && ticket.pendingComment.trim().length > 0
    ? stripCommentPrefix(htmlToPlainText(ticket.pendingComment), commentPrefix)
    : null
  const orderedComments = [...comments].reverse()

  return (
    <aside className={css.drawerColumn} aria-label={t('drawerTitle')}>
      <header className={css.drawerHeader}>
        <div className={css.drawerHeaderTop}>
          <div className={css.drawerBadges}>
            <span className={css.ticketKey}>{ticket.key}</span>
            <span className={`${css.phasePill} ${phasePillClass(ticket.phase)}`}>
              {t(`phase.${ticket.phase}`)}
            </span>
            <span className={css.priorityPill}>{t(`priority.${ticket.priority}`)}</span>
          </div>
          <div className={css.drawerHeaderActions}>
            <button
              type="button"
              className={css.ghostButton}
              disabled={loading}
              onClick={onRefresh}
            >
              {loading ? t('drawerRefreshing') : t('drawerRefresh')}
            </button>
            <a
              className={css.ghostButton}
              href={ticket.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('openInPlane')}
            </a>
            <button
              type="button"
              className={css.ghostButton}
              aria-label={t('drawerClose')}
              onClick={onClose}
            >
              ×
            </button>
          </div>
        </div>
        <h3 className={css.drawerTitle}>{ticket.title}</h3>
        <div className={css.drawerMetaLine}>
          <span>{projectName}</span>
          <span>{formatCommentTime(ticket.updatedAt)}</span>
          {ticket.worktree !== null && (
            <code className={css.codePill}>{ticket.worktree.branch}</code>
          )}
        </div>
      </header>

      <div className={css.drawerBody}>
        <section className={css.drawerSection}>
          <h4 className={css.drawerSectionTitle}>{t('drawerDescription')}</h4>
          {ticket.description.trim().length > 0 ? (
            <CollapsibleText text={ticket.description} className={css.drawerProse} t={t} />
          ) : (
            <p className={css.drawerMuted}>{t('drawerNoDescription')}</p>
          )}
        </section>

        {ticket.analysis !== null && (
          <section className={css.drawerSection}>
            <h4 className={css.drawerSectionTitle}>{t('drawerAnalysis')}</h4>
            <CollapsibleText text={ticket.analysis.summary} className={css.drawerProse} t={t} />
            {ticket.analysis.verdict === 'clear' ? (
              <>
                {ticket.analysis.plan.length > 0 && (
                  <div className={css.drawerSubBlock}>
                    <div className={css.drawerSubTitle}>{t('drawerPlan')}</div>
                    <CollapsibleList
                      items={ticket.analysis.plan}
                      ordered
                      renderItem={renderPlainString}
                      t={t}
                    />
                  </div>
                )}
                {ticket.analysis.acceptance.length > 0 && (
                  <div className={css.drawerSubBlock}>
                    <div className={css.drawerSubTitle}>{t('drawerAcceptance')}</div>
                    <CollapsibleList
                      items={ticket.analysis.acceptance}
                      ordered={false}
                      renderItem={renderPlainString}
                      t={t}
                    />
                  </div>
                )}
              </>
            ) : (
              <div className={css.drawerSubBlock}>
                <div className={css.drawerSubTitle}>{t('drawerQuestions')}</div>
                <CollapsibleList
                  items={ticket.analysis.questions}
                  ordered
                  renderItem={renderQuestionItem}
                  t={t}
                />
              </div>
            )}
          </section>
        )}

        {ticket.delivery !== null && (
          <section className={css.drawerSection}>
            <h4 className={css.drawerSectionTitle}>{t('drawerDelivery')}</h4>
            <CollapsibleText text={ticket.delivery.summary} className={css.drawerProse} t={t} />
            <dl className={css.drawerFacts}>
              <div className={css.drawerFactRow}>
                <dt>{t('drawerBranch')}</dt>
                <dd><code className={css.codePill}>{ticket.delivery.pushedRef}</code></dd>
              </div>
              <div className={css.drawerFactRow}>
                <dt>{t('drawerCommit')}</dt>
                <dd><code className={css.codePill}>{ticket.delivery.commit.slice(0, 8)}</code></dd>
              </div>
              {ticket.development !== null && ticket.development.testsRun.length > 0 && (
                <div className={css.drawerFactRow}>
                  <dt>{t('drawerChecks')}</dt>
                  <dd>
                    {ticket.development.testsPassed ? t('drawerChecksPassed') : t('drawerChecksFailed')}
                    {' · '}
                    {ticket.development.testsRun.join(', ')}
                  </dd>
                </div>
              )}
            </dl>
          </section>
        )}

        <section className={css.drawerSection}>
          <h4 className={css.drawerSectionTitle}>{t('drawerComments')}</h4>
          {commentsError !== null && (
            <div className={css.drawerErrorRow} role="status">
              <span>{commentsError}</span>
              <button type="button" className={css.ghostButton} onClick={onRefresh}>
                {t('drawerCommentsRetry')}
              </button>
            </div>
          )}
          {loading && orderedComments.length === 0 && pendingPlain === null ? (
            <div className={css.skeletonList} aria-busy="true">
              <div className={css.drawerSkeletonRow} />
              <div className={css.drawerSkeletonRow} />
            </div>
          ) : (
            <div className={css.commentThread}>
              {pendingPlain !== null && (
                <article className={css.commentItemAgent}>
                  <div className={css.commentItemHead}>
                    <span className={css.agentCommentMeta}>
                      <span className={css.agentCommentBadge}>{t('agentCommentBadge')}</span>
                      <span className={css.agentCommentPendingPill}>{t('agentCommentPending')}</span>
                    </span>
                    <time className={css.agentCommentTime}>{formatCommentTime(ticket.updatedAt)}</time>
                  </div>
                  <CollapsibleText text={pendingPlain} className={css.commentItemBody} t={t} />
                </article>
              )}
              {orderedComments.length === 0 && pendingPlain === null ? (
                <p className={css.drawerMuted}>{t('drawerCommentsEmpty')}</p>
              ) : (
                orderedComments.map(comment => (
                  <article
                    key={comment.id}
                    className={comment.isAgent ? css.commentItemAgent : css.commentItemHuman}
                  >
                    <div className={css.commentItemHead}>
                      {comment.isAgent ? (
                        <span className={css.agentCommentBadge}>{t('agentCommentBadge')}</span>
                      ) : (
                        <span className={css.commentAuthor}>
                          {comment.author.length > 0 ? comment.author : t('drawerCommentHuman')}
                        </span>
                      )}
                      <time className={css.agentCommentTime} dateTime={comment.createdAt}>
                        {formatCommentTime(comment.createdAt)}
                      </time>
                    </div>
                    <CollapsibleText
                      text={comment.isAgent ? stripCommentPrefix(comment.text, commentPrefix) : comment.text}
                      className={css.commentItemBody}
                      t={t}
                    />
                  </article>
                ))
              )}
            </div>
          )}
        </section>
      </div>

      <footer className={css.drawerComposer}>
        {submitError !== null && (
          <div className={css.inlineError} role="alert">{submitError}</div>
        )}
        <textarea
          className={css.drawerCommentInput}
          rows={2}
          value={draft}
          disabled={submitting || !connected}
          placeholder={t('commentInputPlaceholder')}
          aria-label={t('commentInputPlaceholder')}
          onChange={(event) => { setDraft(event.target.value) }}
          onKeyDown={onComposerKeyDown}
        />
        <div className={css.drawerComposerActions}>
          <button
            type="button"
            className={css.primaryButton}
            disabled={submitting || !connected || draft.trim().length === 0}
            onClick={() => { void submitComment() }}
          >
            {submitting ? t('commentSending') : t('commentSend')}
          </button>
        </div>
      </footer>
    </aside>
  )
}
