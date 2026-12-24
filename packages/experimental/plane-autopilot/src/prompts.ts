/** Model-facing text: the analyst and developer tasks and the follow-up messages the engine sends them. */
import { DEV_RESULT_FENCE, RESULT_FENCE } from './result.ts'
import type { PlaneComment } from './plane-client.ts'
import type { AnalysisResult, TicketRecord, TicketWorktree } from './types.ts'

const RESULT_INSTRUCTIONS = `End your final message with exactly one fenced code block whose info string is \`${RESULT_FENCE}\` and whose body is one JSON object in one of these forms:

\`\`\`${RESULT_FENCE}
{"verdict": "clear", "summary": "<what will be built>", "plan": ["<step>", "..."], "acceptance": ["<check that shows the work is done>", "..."]}
\`\`\`

\`\`\`${RESULT_FENCE}
{"verdict": "blocked", "summary": "<what is understood so far>", "questions": [{"question": "<question>", "reason": "<why the answer is needed>"}]}
\`\`\`

Write the summary, plan, acceptance checks, and questions in the language of the work item.`

/**
 * Build the analyst's initial task.
 * @param ticket - the work item.
 * @param comments - human comments already on the work item, oldest first.
 * @returns the task text.
 */
export function analystTask(ticket: TicketRecord, comments: readonly PlaneComment[]): string {
  const discussion = comments.length === 0
    ? 'The work item has no comments.'
    : comments.map(comment => `- ${comment.author.length > 0 ? comment.author : 'A team member'} (${comment.createdAt}): ${comment.text}`).join('\n')
  return `You are the requirements analyst for one work item. The current directory is the repository the work item will be implemented in.

Decide whether the work item can be implemented correctly as written. Read the repository as needed to understand the existing code. Do not modify files, and do not run commands that change the repository or its environment.

Ask a question only when its answer cannot be found in the work item, its comments, or the repository, and a wrong guess would produce the wrong result. Decide reasonable details yourself and record them in the plan instead of asking about them.

${RESULT_INSTRUCTIONS}

Work item ${ticket.key}: ${ticket.title}
Priority: ${ticket.priority}
URL: ${ticket.url}

Description:
${ticket.description.length > 0 ? ticket.description : '(no description)'}

Comments:
${discussion}`
}

/**
 * Build the message that delivers Plane replies to a blocked analyst.
 * @param replies - the rendered replies.
 * @returns the follow-up text.
 */
export function repliesMessage(replies: string): string {
  return `${replies}

Re-evaluate the work item with these answers. ${RESULT_INSTRUCTIONS}`
}

/** Follow-up sent when the Host restarted while the analyst was working. */
export const RESTART_MESSAGE = `The analysis was interrupted. Continue it. ${RESULT_INSTRUCTIONS}`

/** Follow-up sent when a failed analysis is retried. */
export const RETRY_MESSAGE = `The previous analysis did not finish. Analyze the work item again. ${RESULT_INSTRUCTIONS}`

/**
 * Build the follow-up sent when a work item enters a trigger state again.
 * @param ticket - the work item as last polled.
 * @returns the follow-up text with the current title and description.
 */
export function requeuedMessage(ticket: TicketRecord): string {
  return `The work item was queued for analysis again. Its current title is "${ticket.title}" and its current description is:
${ticket.description.length > 0 ? ticket.description : '(no description)'}

Analyze it again. ${RESULT_INSTRUCTIONS}`
}

/**
 * Build the follow-up sent once when the final message lacked a valid verdict block.
 * @param problem - why the block was missing or invalid.
 * @returns the follow-up text.
 */
export function correctionMessage(problem: string): string {
  return `Your last message did not end with a valid \`${RESULT_FENCE}\` block: ${problem}. Reply with the block now. ${RESULT_INSTRUCTIONS}`
}

const DEV_RESULT_INSTRUCTIONS = `End your final message with exactly one fenced code block whose info string is \`${DEV_RESULT_FENCE}\` and whose body is one JSON object:

\`\`\`${DEV_RESULT_FENCE}
{"status": "completed", "summary": "<what changed>", "testsRun": ["<command>", "..."], "testsPassed": true, "commitMessage": "<concise commit subject and optional body>"}
\`\`\`

Use \`"status": "incomplete"\` if you could not finish the implementation or tests did not pass.`

/**
 * Build the developer subagent's initial task inside an isolated worktree.
 * @param ticket - the work item.
 * @param analysis - the clear analysis verdict guiding implementation.
 * @param worktree - the isolated Git worktree and branch.
 * @param slot - parallel worktree slot number (`1..maxActiveTickets`) for port offsetting if needed.
 * @returns the developer task text.
 */
export function developerTask(
  ticket: TicketRecord,
  analysis: Extract<AnalysisResult, { readonly verdict: 'clear' }>,
  worktree: TicketWorktree,
  slot: number,
): string {
  const plan = analysis.plan.length === 0
    ? '(no steps listed)'
    : analysis.plan.map((step, index) => `${index + 1}. ${step}`).join('\n')
  const acceptance = analysis.acceptance.length === 0
    ? '(none listed)'
    : analysis.acceptance.map(check => `- ${check}`).join('\n')
  return `You are the developer implementing one work item in an isolated Git worktree.

Working directory: ${worktree.path}
Branch: ${worktree.branch}
Parallel slot: ${slot} (if you must start a local server, use a random port or offset by slot ${slot} to avoid port collisions; prefer port-free unit/type tests).

Rules:
- Only edit files inside this worktree.
- Do NOT run \`git commit\` or \`git push\`; the Host will stage, commit (with your commitMessage), and push after you finish.
- Run relevant tests and type checks before finishing, and report the exact commands and outcome.

${DEV_RESULT_INSTRUCTIONS}

Work item ${ticket.key}: ${ticket.title}
Priority: ${ticket.priority}
URL: ${ticket.url}

Description:
${ticket.description.length > 0 ? ticket.description : '(no description)'}

Analysis summary:
${analysis.summary}

Implementation plan:
${plan}

Acceptance checks:
${acceptance}`
}

/** Follow-up sent when the Host restarted while the developer was working. */
export const DEV_RESTART_MESSAGE = `Development was interrupted. Inspect the current worktree state and continue until ready. ${DEV_RESULT_INSTRUCTIONS}`

/** Follow-up sent when a failed development attempt is retried. */
export const DEV_RETRY_MESSAGE = `The previous development attempt did not finish. Inspect the current worktree state, fix any issues, and finish. ${DEV_RESULT_INSTRUCTIONS}`

/**
 * Build the follow-up sent once when the developer's final message lacked a valid delivery block.
 * @param problem - why the block was missing or invalid.
 * @returns the follow-up text.
 */
export function devCorrectionMessage(problem: string): string {
  return `Your last message did not end with a valid \`${DEV_RESULT_FENCE}\` block: ${problem}. Reply with the block now. ${DEV_RESULT_INSTRUCTIONS}`
}
