/** Structured Markdown fence layers for `autopilot-result` and `autopilot-dev-result` JSON blocks. */
import { useMemo, useState, type ReactNode } from 'react'
import type { HocShare, PropsLocale, PropsRuntime, SlotMap } from '@deepseek-ai/dsh-client-ui-slots/client'
import { analysisResultSchema, developmentResultSchema } from '../result.ts'
import type { AnalysisResult, DevelopmentResult } from '../types.ts'
import type {} from './slots.ts'
import css from './PlaneAutopilotPage.module.css'

/** Props of the autopilot Markdown fence HOC layers. */
export type AutopilotFenceLayerProps =
  PropsRuntime<'conversation.chat.markdown.fence'>
  & HocShare<SlotMap['conversation.chat.markdown.fence']>
  & PropsLocale<'plane.autopilot'>

function parseJsonBlock<T>(code: string, parse: (value: unknown) => { success: true; data: T } | { success: false }): T | null {
  let raw: unknown
  try {
    raw = JSON.parse(code.trim())
  } catch {
    // Incomplete or malformed JSON falls back to the plain code block.
    return null
  }
  const result = parse(raw)
  return result.success ? result.data : null
}

/**
 * Render an `autopilot-result` fenced JSON block as a structured, collapsible requirements-analysis card.
 * Falls back to the default code block while streaming or when the block is not valid result JSON.
 * @param props - fence code, streaming state, locale translator, and fallback code block children.
 * @returns structured analysis card or fallback code block.
 */
export function AnalysisResultFenceLayer({ code, streaming, children, t }: AutopilotFenceLayerProps): ReactNode {
  const [expanded, setExpanded] = useState(false)
  const parsed = useMemo<AnalysisResult | null>(
    () => (streaming ? null : parseJsonBlock(code, value => analysisResultSchema.safeParse(value))),
    [code, streaming],
  )
  if (parsed === null) return children

  const isClear = parsed.verdict === 'clear'
  const detailCounts: string[] = isClear
    ? [
      ...(parsed.plan.length > 0 ? [t('fencePlanCount', { n: parsed.plan.length })] : []),
      ...(parsed.acceptance.length > 0 ? [t('fenceAcceptanceCount', { n: parsed.acceptance.length })] : []),
    ]
    : [t('fenceQuestionsCount', { n: parsed.questions.length })]
  const hasDetails = isClear
    ? parsed.plan.length > 0 || parsed.acceptance.length > 0 || parsed.summary.length > 140
    : parsed.questions.length > 0 || parsed.summary.length > 140

  return (
    <div className={css.fenceCard} data-autopilot-fence="analysis">
      <div className={css.fenceHeader}>
        <div className={css.fenceHeaderLeft}>
          <span className={css.fenceTitle}>{t('fenceAnalysisTitle')}</span>
          <span className={`${css.phasePill} ${isClear ? css.phaseDone : css.phaseBlocked}`}>
            {isClear ? t('fenceAnalysisClear') : t('fenceAnalysisBlocked')}
          </span>
          {detailCounts.length > 0 && (
            <span className={css.fenceCountMeta}>{detailCounts.join(' · ')}</span>
          )}
        </div>
        {hasDetails && (
          <button
            type="button"
            className={css.fenceToggle}
            aria-expanded={expanded}
            onClick={() => { setExpanded(open => !open) }}
          >
            {expanded ? t('collapseLess') : t('expandMore')}
          </button>
        )}
      </div>

      <p className={expanded ? css.fenceSummaryExpanded : css.fenceSummaryClamped}>
        {parsed.summary}
      </p>

      {expanded && (
        <div className={css.fenceDetails}>
          {isClear ? (
            <>
              {parsed.plan.length > 0 && (
                <div className={css.fenceSection}>
                  <div className={css.fenceSectionTitle}>{t('drawerPlan')}</div>
                  <ol className={css.drawerList}>
                    {parsed.plan.map((step, index) => (
                      <li key={index}>{step}</li>
                    ))}
                  </ol>
                </div>
              )}
              {parsed.acceptance.length > 0 && (
                <div className={css.fenceSection}>
                  <div className={css.fenceSectionTitle}>{t('drawerAcceptance')}</div>
                  <ul className={css.drawerList}>
                    {parsed.acceptance.map((check, index) => (
                      <li key={index}>{check}</li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : (
            <div className={css.fenceSection}>
              <div className={css.fenceSectionTitle}>{t('drawerQuestions')}</div>
              <ol className={css.drawerList}>
                {parsed.questions.map((item, index) => (
                  <li key={index}>
                    <div>{item.question}</div>
                    <div className={css.drawerMuted}>{item.reason}</div>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Render an `autopilot-dev-result` fenced JSON block as a structured, collapsible development-delivery card.
 * Falls back to the default code block while streaming or when the block is not valid delivery JSON.
 * @param props - fence code, streaming state, locale translator, and fallback code block children.
 * @returns structured development card or fallback code block.
 */
export function DevResultFenceLayer({ code, streaming, children, t }: AutopilotFenceLayerProps): ReactNode {
  const [expanded, setExpanded] = useState(false)
  const parsed = useMemo<DevelopmentResult | null>(
    () => (streaming ? null : parseJsonBlock(code, value => developmentResultSchema.safeParse(value))),
    [code, streaming],
  )
  if (parsed === null) return children

  const passed = parsed.status === 'completed' && parsed.testsPassed
  const badgeClass = passed ? css.phaseDone : parsed.status === 'incomplete' ? css.phaseBlocked : css.phaseFailed
  const badgeLabel = passed
    ? t('fenceDevPassed')
    : parsed.status === 'incomplete' ? t('fenceDevIncomplete') : t('fenceDevFailed')
  const hasDetails = parsed.commitMessage.length > 0 || parsed.testsRun.length > 0 || parsed.summary.length > 140

  return (
    <div className={css.fenceCard} data-autopilot-fence="dev">
      <div className={css.fenceHeader}>
        <div className={css.fenceHeaderLeft}>
          <span className={css.fenceTitle}>{t('fenceDevTitle')}</span>
          <span className={`${css.phasePill} ${badgeClass}`}>{badgeLabel}</span>
          {parsed.testsRun.length > 0 && (
            <span className={css.fenceCountMeta}>{t('fenceTestsCount', { n: parsed.testsRun.length })}</span>
          )}
        </div>
        {hasDetails && (
          <button
            type="button"
            className={css.fenceToggle}
            aria-expanded={expanded}
            onClick={() => { setExpanded(open => !open) }}
          >
            {expanded ? t('collapseLess') : t('expandMore')}
          </button>
        )}
      </div>

      <p className={expanded ? css.fenceSummaryExpanded : css.fenceSummaryClamped}>
        {parsed.summary}
      </p>

      {expanded && (
        <div className={css.fenceDetails}>
          <div className={css.fenceSection}>
            <div className={css.fenceSectionTitle}>{t('fenceCommitMessage')}</div>
            <div className={css.drawerProse}>{parsed.commitMessage}</div>
          </div>
          {parsed.testsRun.length > 0 && (
            <div className={css.fenceSection}>
              <div className={css.fenceSectionTitle}>{t('drawerChecks')}</div>
              <ul className={css.drawerList}>
                {parsed.testsRun.map((cmd, index) => (
                  <li key={index}><code className={css.codePill}>{cmd}</code></li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
