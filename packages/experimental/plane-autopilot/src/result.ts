/**
 * Structured result blocks emitted by the analyst (`autopilot-result`) and developer (`autopilot-dev-result`)
 * subagents. The engine reads the last matching fenced code block of the final assistant message after each turn.
 */
import { z } from 'zod'
import type { AnalysisResult, DevelopmentResult } from './types.ts'

/** Info string of the analyst verdict code block. */
export const RESULT_FENCE = 'autopilot-result'

/** Info string of the developer delivery code block. */
export const DEV_RESULT_FENCE = 'autopilot-dev-result'

const nonEmpty = z.string().trim().min(1)

/** Schema of the analyst verdict object. */
export const analysisResultSchema: z.ZodType<AnalysisResult> = z.discriminatedUnion('verdict', [
  z.object({
    verdict: z.literal('clear'),
    summary: nonEmpty,
    plan: z.array(nonEmpty),
    acceptance: z.array(nonEmpty),
  }),
  z.object({
    verdict: z.literal('blocked'),
    summary: nonEmpty,
    questions: z.array(z.object({ question: nonEmpty, reason: nonEmpty })).min(1),
  }),
])

/** Schema of the developer delivery object. */
export const developmentResultSchema: z.ZodType<DevelopmentResult> = z.object({
  status: z.enum(['completed', 'incomplete']),
  summary: nonEmpty,
  testsRun: z.array(z.string().trim()),
  testsPassed: z.boolean(),
  commitMessage: nonEmpty,
})

/** Outcome of reading a structured block from a subagent's message. */
export type BlockParse<T> =
  | { readonly kind: 'ok'; readonly result: T }
  | { readonly kind: 'missing' }
  | { readonly kind: 'invalid'; readonly reason: string }

/** Outcome of reading an analyst verdict block. */
export type ResultParse = BlockParse<AnalysisResult>

/** Outcome of reading a developer result block. */
export type DevResultParse = BlockParse<DevelopmentResult>

function parseFencedJson<T>(message: string, fence: string, schema: z.ZodType<T>): BlockParse<T> {
  const pattern = new RegExp('```' + fence + '[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n```', 'g')
  const blocks = [...message.matchAll(pattern)]
  const last = blocks.at(-1)
  if (last === undefined) return { kind: 'missing' }
  let value: unknown
  try {
    value = JSON.parse(last[1] ?? '')
  } catch (error) {
    return { kind: 'invalid', reason: `the block is not valid JSON: ${error instanceof Error ? error.message : String(error)}` }
  }
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const where = issue === undefined || issue.path.length === 0 ? '' : ` at ${issue.path.join('.')}`
    return { kind: 'invalid', reason: `the block does not match the required fields${where}: ${issue?.message ?? 'invalid'}` }
  }
  return { kind: 'ok', result: parsed.data }
}

/**
 * Read the last analyst verdict block of a message.
 * @param message - the analyst's final message text.
 * @returns the validated verdict, `missing` when the message has no block, or `invalid` with the reason.
 */
export function parseAnalysisResult(message: string): ResultParse {
  return parseFencedJson(message, RESULT_FENCE, analysisResultSchema)
}

/**
 * Read the last developer delivery block of a message.
 * @param message - the developer's final message text.
 * @returns the validated delivery report, `missing` when absent, or `invalid` with the reason.
 */
export function parseDevelopmentResult(message: string): DevResultParse {
  return parseFencedJson(message, DEV_RESULT_FENCE, developmentResultSchema)
}
