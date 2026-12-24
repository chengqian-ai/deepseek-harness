/**
 * Plane comment bodies the engine posts and the rule that separates them from human replies. The engine posts with the
 * user's own token, so Plane shows the user as the author; every engine comment therefore starts with the configured
 * prefix, and the engine also remembers the ids of the comments it posted.
 */
import type { PlaneComment } from './plane-client.ts'
import type { AnalysisQuestion, PlaneCommentId } from './types.ts'

/**
 * Escape text for inclusion in comment HTML.
 * @param value - plain text.
 * @returns text safe inside an element.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Build the comment that asks the analyst's blocking questions.
 * @param prefix - the configured engine comment prefix.
 * @param summary - the analyst's summary.
 * @param questions - the blocking questions.
 * @returns comment HTML starting with the prefix.
 */
export function questionsComment(prefix: string, summary: string, questions: readonly AnalysisQuestion[]): string {
  const list = questions
    .map(entry => `<li><p>${escapeHtml(entry.question)}</p><p>${escapeHtml(entry.reason)}</p></li>`)
    .join('')
  return `<p>${escapeHtml(prefix)}${escapeHtml(summary)}</p><ol>${list}</ol>`
}

/**
 * Build the comment that reports an analysis without blocking questions.
 * @param prefix - the configured engine comment prefix.
 * @param summary - the analyst's summary.
 * @param plan - the analyst's implementation steps.
 * @returns comment HTML starting with the prefix.
 */
export function clearComment(prefix: string, summary: string, plan: readonly string[]): string {
  const list = plan.length === 0 ? '' : `<ol>${plan.map(step => `<li>${escapeHtml(step)}</li>`).join('')}</ol>`
  return `<p>${escapeHtml(prefix)}${escapeHtml(summary)}</p>${list}`
}

/**
 * Build the comment that reports a completed development delivery.
 * @param prefix - the configured engine comment prefix.
 * @param summary - the developer's summary.
 * @param pushedRef - pushed remote branch ref (e.g. `origin/plane/eng-42`).
 * @param commit - committed SHA.
 * @param testsRun - verification commands executed.
 * @param testsPassed - whether the checks passed.
 * @returns comment HTML starting with the prefix.
 */
export function deliveryComment(
  prefix: string,
  summary: string,
  pushedRef: string,
  commit: string,
  testsRun: readonly string[],
  testsPassed: boolean,
): string {
  const shortCommit = commit.slice(0, 8)
  const checks = testsRun.length === 0
    ? 'No tests run'
    : `${testsPassed ? 'Passed' : 'Failed'}: ${testsRun.join(', ')}`
  return `<p>${escapeHtml(prefix)}${escapeHtml(summary)}</p>`
    + `<ul><li>Branch: <code>${escapeHtml(pushedRef)}</code></li>`
    + `<li>Commit: <code>${escapeHtml(shortCommit)}</code></li>`
    + `<li>Checks: ${escapeHtml(checks)}</li></ul>`
}

/**
 * Decide whether a comment came from this engine.
 * @param comment - comment read from Plane.
 * @param prefix - the configured engine comment prefix.
 * @param postedIds - ids of the comments this engine posted.
 * @returns true when the comment's text starts with the prefix or its id was posted by the engine.
 */
export function isAgentComment(comment: PlaneComment, prefix: string, postedIds: ReadonlySet<PlaneCommentId>): boolean {
  return postedIds.has(comment.id) || comment.text.trimStart().startsWith(prefix.trim())
}

/**
 * Select human replies newer than the last handled comment.
 * @param comments - comments read from Plane, in any order.
 * @param after - creation time (ISO-8601) of the newest handled comment, or null to accept every human comment.
 * @param prefix - the configured engine comment prefix.
 * @param postedIds - ids of the comments this engine posted.
 * @returns the replies, oldest first.
 */
export function newReplies(
  comments: readonly PlaneComment[], after: string | null, prefix: string, postedIds: ReadonlySet<PlaneCommentId>,
): PlaneComment[] {
  const threshold = after === null ? Number.NEGATIVE_INFINITY : Date.parse(after)
  return comments
    .filter(comment => Date.parse(comment.createdAt) > threshold && !isAgentComment(comment, prefix, postedIds))
    .filter(comment => comment.text.length > 0)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
}

/**
 * Render Plane replies as the analyst's next input.
 * @param replies - human replies, oldest first.
 * @returns paragraphs naming each reply's author and time.
 */
export function formatReplies(replies: readonly PlaneComment[]): string {
  return replies
    .map(reply => `${reply.author.length > 0 ? reply.author : 'A team member'} replied on Plane at ${reply.createdAt}:\n${reply.text}`)
    .join('\n\n')
}
