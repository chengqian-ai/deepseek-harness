/**
 * Isolated Git worktree governor and Host-owned commit/push delivery.
 *
 * All Git commands that mutate shared `.git` state (`fetch`, `worktree add`, `commit`, `push`, `worktree remove`)
 * are serialized per repository root so concurrent work items never race on `.git/index.lock`.
 * Commit author/committer identity and push credentials come directly from the user's local Git environment.
 */
import { execFile } from 'node:child_process'
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join, matchesGlob, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import type { AutopilotFailureCode, ProjectMapping, TicketRecord, TicketWorktree } from './types.ts'

const execFileAsync = promisify(execFile)

/** Default subdirectory under a repository root holding autopilot worktrees. */
const WORKTREE_POOL = join('.agents', 'worktrees')
/** Maximum bytes captured from one Git or setup command. */
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024
/** Directories skipped while scanning a repository for `.worktreeinclude` matches. */
const SKIP_DIRS: ReadonlySet<string> = new Set(['.git', '.agents', 'node_modules'])

/** Failure raised by worktree preparation, setup, commit, or push with a stable {@link AutopilotFailureCode}. */
export class WorktreeGovernorError extends Error {
  override readonly name = 'WorktreeGovernorError'

  /**
   * @param code - failure class recorded on the work item.
   * @param message - human-readable error detail including Git/command stderr when available.
   */
  constructor(readonly code: AutopilotFailureCode, message: string) {
    super(message)
  }
}

/** Configuration of {@link WorktreeGovernor}. */
export interface WorktreeGovernorConfig {
  /** Timeout for one Git command in milliseconds. */
  readonly gitTimeoutMs: number
  /** Timeout for a project's optional `setupCommand` in milliseconds. */
  readonly setupTimeoutMs: number
  /** Git trailers appended to every commit message; supports `{key}` and `{url}`. */
  readonly commitTrailers: readonly string[]
}

/** Outcome of staging, committing, and pushing a worktree branch. */
export interface DeliveryOutcome {
  /** Committed HEAD SHA. */
  readonly commit: string
  /** Remote ref that received the push (e.g. `origin/plane/eng-42`). */
  readonly pushedRef: string
}

/** Worktree and Git operations the engine delegates to; tests may inject a fake. */
export interface WorktreeManager {
  /**
   * Ensure the work item's isolated worktree exists, copy `.worktreeinclude` files, and run optional `setupCommand`.
   * @param mapping - project mapping naming repository, remote, base branch, branch template, and setup command.
   * @param ticket - the work item entering development.
   * @param slot - parallel slot number (`1..maxActiveTickets`) exposed as `DSH_WORKTREE_SLOT`.
   * @param signal - cancellation signal.
   * @returns the prepared worktree metadata.
   */
  prepare(mapping: ProjectMapping, ticket: TicketRecord, slot: number, signal?: AbortSignal): Promise<TicketWorktree>
  /**
   * Stage all changes in the worktree, commit with the developer's local identity plus configured trailers, and push.
   * @param mapping - project mapping naming remote and repository.
   * @param ticket - the work item being delivered.
   * @param worktree - the work item's worktree.
   * @param commitMessage - commit subject and optional body supplied by the developer subagent.
   * @param signal - cancellation signal.
   * @returns the committed SHA and pushed remote ref.
   */
  commitAndPush(
    mapping: ProjectMapping,
    ticket: TicketRecord,
    worktree: TicketWorktree,
    commitMessage: string,
    signal?: AbortSignal,
  ): Promise<DeliveryOutcome>
  /**
   * Stage and commit worktree changes locally without pushing (used when tests failed and push-on-failure is disabled).
   * @param mapping - project mapping naming repository.
   * @param ticket - the work item.
   * @param worktree - the work item's worktree.
   * @param commitMessage - commit message.
   * @param signal - cancellation signal.
   * @returns the resulting HEAD SHA.
   */
  commitOnly(
    mapping: ProjectMapping,
    ticket: TicketRecord,
    worktree: TicketWorktree,
    commitMessage: string,
    signal?: AbortSignal,
  ): Promise<string>
  /**
   * Remove a clean worktree checkout while retaining its Git branch and commits.
   * @param mapping - project mapping naming the source repository.
   * @param worktree - the worktree to remove.
   * @param signal - cancellation signal.
   */
  remove(mapping: ProjectMapping, worktree: TicketWorktree, signal?: AbortSignal): Promise<void>
}

/**
 * Render a Git branch name from a template such as `plane/{key}` and a work item key such as `ENG-42`.
 * @param template - branch template containing optional `{key}` placeholder.
 * @param key - work item key (e.g. `ENG-42` or `#42`).
 * @returns a normalized Git branch name (e.g. `plane/eng-42`).
 * @throws {@link WorktreeGovernorError} when the rendered branch name is empty or unsafe.
 */
export function renderBranchName(template: string, key: string): string {
  const sanitizedKey = key.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'item'
  const branch = template.replace(/\{key\}/g, sanitizedKey).trim()
  if (
    branch.length === 0
    || branch.startsWith('/')
    || branch.endsWith('/')
    || branch.includes('..')
    || branch.includes('//')
    || /[\s~^:?*[\\]/.test(branch)
  ) {
    throw new WorktreeGovernorError('worktree-failed', `Invalid rendered branch name "${branch}" from template "${template}"`)
  }
  return branch
}

/**
 * Convert a branch name into a single safe directory name under `.agents/worktrees/`.
 * @param branch - rendered Git branch name.
 * @returns directory name (e.g. `plane/eng-42` → `plane-eng-42`).
 */
export function worktreeDirName(branch: string): string {
  return branch.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'worktree'
}

/**
 * Append configured Git trailers to a commit message without altering its subject line.
 * @param commitMessage - subject and optional body from the developer subagent.
 * @param trailers - trailer templates supporting `{key}` and `{url}`.
 * @param ticket - work item supplying `{key}` and `{url}`.
 * @returns complete commit message ready for `git commit -m`.
 */
export function formatCommitMessage(
  commitMessage: string,
  trailers: readonly string[],
  ticket: Pick<TicketRecord, 'key' | 'url'>,
): string {
  const base = commitMessage.trim()
  const rendered = trailers
    .map(line => line.replace(/\{key\}/g, ticket.key).replace(/\{url\}/g, ticket.url).trim())
    .filter(line => line.length > 0)
  if (rendered.length === 0) return base
  return `${base}\n\n${rendered.join('\n')}`
}

/**
 * Classify a failed `git push` error output into an actionable failure code.
 * @param detail - combined stderr/message from `git push`.
 * @returns `push-auth-failed`, `push-rejected`, or `git-failed`.
 */
export function classifyPushFailure(detail: string): 'push-auth-failed' | 'push-rejected' | 'git-failed' {
  const lower = detail.toLowerCase()
  if (
    lower.includes('authentication failed')
    || lower.includes('permission denied')
    || lower.includes('could not read from remote repository')
    || lower.includes('terminal prompts disabled')
    || lower.includes('could not read username')
    || lower.includes('publickey')
    || lower.includes('invalid username or token')
    || /\b(401|403)\b/.test(lower)
  ) {
    return 'push-auth-failed'
  }
  if (
    lower.includes('non-fast-forward')
    || lower.includes('[rejected]')
    || lower.includes('fetch first')
    || lower.includes('updates were rejected')
    || lower.includes('failed to push some refs')
  ) {
    return 'push-rejected'
  }
  return 'git-failed'
}

/**
 * Parse `.worktreeinclude` lines into glob patterns, skipping comments and blank lines.
 * @param content - raw file contents.
 * @returns normalized patterns.
 */
export function parseWorktreeInclude(content: string): string[] {
  return content
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith('#'))
}

function matchesIncludePattern(relPosix: string, pattern: string): boolean {
  const normalized = pattern.startsWith('./') ? pattern.slice(2) : pattern
  if (normalized.endsWith('/')) {
    const prefix = normalized.slice(0, -1)
    return relPosix === prefix || relPosix.startsWith(`${prefix}/`)
  }
  if (matchesGlob(relPosix, normalized)) return true
  // Patterns without a slash (e.g. `.env.local`) also match files at any depth, matching `.gitignore` semantics.
  if (!normalized.includes('/') && matchesGlob(relPosix, `**/${normalized}`)) return true
  return false
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (error: unknown) {
    // Missing paths are expected during existence checks; rethrow unexpected filesystem errors.
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
    throw error
  }
}

async function collectFiles(root: string, current: string, out: string[]): Promise<void> {
  const entries = await readdir(current, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      await collectFiles(root, join(current, entry.name), out)
    } else if (entry.isFile()) {
      out.push(relative(root, join(current, entry.name)))
    }
  }
}

/**
 * Copy files matched by `<repositoryPath>/.worktreeinclude` into a newly created worktree without overwriting
 * existing tracked files.
 * @param repositoryPath - source repository root.
 * @param worktreePath - destination worktree root.
 * @returns relative POSIX paths of files copied.
 */
export async function copyWorktreeIncludes(repositoryPath: string, worktreePath: string): Promise<string[]> {
  const includeFile = join(repositoryPath, '.worktreeinclude')
  let content: string
  try {
    content = await readFile(includeFile, 'utf8')
  } catch (error: unknown) {
    // Absent `.worktreeinclude` is the normal case for repositories without ignored env files.
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
    throw error
  }
  const patterns = parseWorktreeInclude(content)
  if (patterns.length === 0) return []
  const files: string[] = []
  await collectFiles(repositoryPath, repositoryPath, files)
  const copied: string[] = []
  for (const rel of files) {
    const relPosix = sep === '/' ? rel : rel.split(sep).join('/')
    if (!patterns.some(pattern => matchesIncludePattern(relPosix, pattern))) continue
    const destination = join(worktreePath, rel)
    if (await exists(destination)) continue
    await mkdir(dirname(destination), { recursive: true })
    await copyFile(join(repositoryPath, rel), destination)
    copied.push(relPosix)
  }
  return copied
}

function commandErrorText(error: unknown): string {
  if (error !== null && typeof error === 'object') {
    const stderr = 'stderr' in error && typeof error.stderr === 'string' ? error.stderr.trim() : ''
    const stdout = 'stdout' in error && typeof error.stdout === 'string' ? error.stdout.trim() : ''
    if (stderr.length > 0) return stderr
    if (stdout.length > 0) return stdout
  }
  return error instanceof Error ? error.message : String(error)
}

/** Host-owned Git worktree governor with per-repository locking. */
export class WorktreeGovernor implements WorktreeManager {
  private readonly repoLocks = new Map<string, Promise<unknown>>()

  /** @param config - Git timeout, setup timeout, and commit trailers. */
  constructor(private readonly config: WorktreeGovernorConfig) {}

  async prepare(mapping: ProjectMapping, ticket: TicketRecord, slot: number, signal?: AbortSignal): Promise<TicketWorktree> {
    const branch = renderBranchName(mapping.branchTemplate, ticket.key)
    const poolDir = join(mapping.repositoryPath, WORKTREE_POOL)
    const worktreePath = join(poolDir, worktreeDirName(branch))

    const worktree = await this.withRepoLock(mapping.repositoryPath, async () => {
      await mkdir(poolDir, { recursive: true })
      const gitignore = join(poolDir, '.gitignore')
      if (!(await exists(gitignore))) await writeFile(gitignore, '*\n', 'utf8')

      if (await exists(join(worktreePath, '.git'))) {
        const currentBranch = (await this.git(worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD'], signal)).trim()
        const headCommit = (await this.git(worktreePath, ['rev-parse', 'HEAD'], signal)).trim()
        return {
          path: worktreePath,
          branch: currentBranch.length > 0 && currentBranch !== 'HEAD' ? currentBranch : branch,
          baseCommit: ticket.worktree?.baseCommit ?? headCommit,
        }
      }

      const remoteRef = `refs/remotes/${mapping.remote}/${mapping.baseBranch}`
      try {
        await this.git(
          mapping.repositoryPath,
          ['fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', mapping.remote, `+refs/heads/${mapping.baseBranch}:${remoteRef}`],
          signal,
        )
      } catch (error) {
        throw new WorktreeGovernorError('worktree-failed', `Fetching ${mapping.remote}/${mapping.baseBranch} failed: ${commandErrorText(error)}`)
      }

      let baseCommit: string
      try {
        baseCommit = (await this.git(mapping.repositoryPath, ['rev-parse', remoteRef], signal)).trim()
      } catch (error) {
        throw new WorktreeGovernorError('worktree-failed', `Resolving ${remoteRef} failed: ${commandErrorText(error)}`)
      }

      const branchExists = await this.refExists(mapping.repositoryPath, `refs/heads/${branch}`, signal)
      const addArgs = branchExists
        ? ['worktree', 'add', worktreePath, branch]
        : ['worktree', 'add', '-b', branch, worktreePath, baseCommit]
      try {
        await this.git(mapping.repositoryPath, addArgs, signal)
      } catch (error) {
        throw new WorktreeGovernorError('worktree-failed', `Creating worktree ${worktreePath} failed: ${commandErrorText(error)}`)
      }
      return { path: worktreePath, branch, baseCommit }
    })

    try {
      await copyWorktreeIncludes(mapping.repositoryPath, worktree.path)
    } catch (error) {
      throw new WorktreeGovernorError('setup-failed', `Copying .worktreeinclude files failed: ${commandErrorText(error)}`)
    }

    if (mapping.setupCommand !== null && mapping.setupCommand.trim().length > 0) {
      await this.runSetup(worktree.path, mapping.setupCommand, ticket.key, slot, signal)
    }
    return worktree
  }

  async commitAndPush(
    mapping: ProjectMapping,
    ticket: TicketRecord,
    worktree: TicketWorktree,
    commitMessage: string,
    signal?: AbortSignal,
  ): Promise<DeliveryOutcome> {
    return this.withRepoLock(mapping.repositoryPath, async () => {
      const commit = await this.stageAndCommitUnlocked(ticket, worktree, commitMessage, signal)
      try {
        await this.git(worktree.path, ['push', '-u', mapping.remote, worktree.branch], signal)
      } catch (error) {
        const detail = commandErrorText(error)
        throw new WorktreeGovernorError(classifyPushFailure(detail), `Pushing ${worktree.branch} to ${mapping.remote} failed: ${detail}`)
      }
      return { commit, pushedRef: `${mapping.remote}/${worktree.branch}` }
    })
  }

  async commitOnly(
    mapping: ProjectMapping,
    ticket: TicketRecord,
    worktree: TicketWorktree,
    commitMessage: string,
    signal?: AbortSignal,
  ): Promise<string> {
    return this.withRepoLock(mapping.repositoryPath, () =>
      this.stageAndCommitUnlocked(ticket, worktree, commitMessage, signal))
  }

  async remove(mapping: ProjectMapping, worktree: TicketWorktree, signal?: AbortSignal): Promise<void> {
    await this.withRepoLock(mapping.repositoryPath, async () => {
      if (!(await exists(worktree.path))) return
      try {
        await this.git(mapping.repositoryPath, ['worktree', 'remove', worktree.path], signal)
      } catch (error) {
        throw new WorktreeGovernorError('git-failed', `Removing worktree ${worktree.path} failed: ${commandErrorText(error)}`)
      }
    })
  }

  private async stageAndCommitUnlocked(
    ticket: TicketRecord,
    worktree: TicketWorktree,
    commitMessage: string,
    signal?: AbortSignal,
  ): Promise<string> {
    try {
      await this.git(worktree.path, ['add', '-A'], signal)
      const status = (await this.git(worktree.path, ['status', '--porcelain'], signal)).trim()
      if (status.length > 0) {
        const formatted = formatCommitMessage(commitMessage, this.config.commitTrailers, ticket)
        await this.git(worktree.path, ['commit', '-m', formatted], signal)
      }
      return (await this.git(worktree.path, ['rev-parse', 'HEAD'], signal)).trim()
    } catch (error) {
      throw new WorktreeGovernorError('git-failed', `Committing changes in ${worktree.path} failed: ${commandErrorText(error)}`)
    }
  }

  private async refExists(cwd: string, ref: string, signal?: AbortSignal): Promise<boolean> {
    try {
      await this.git(cwd, ['show-ref', '--verify', '--quiet', ref], signal)
      return true
    } catch {
      // Non-zero exit from `git show-ref --verify` means the ref does not exist.
      return false
    }
  }

  private async git(cwd: string, args: readonly string[], signal?: AbortSignal): Promise<string> {
    const { stdout } = await execFileAsync('git', [...args], {
      cwd,
      timeout: this.config.gitTimeoutMs,
      maxBuffer: MAX_OUTPUT_BYTES,
      signal,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })
    return stdout
  }

  private async runSetup(cwd: string, command: string, key: string, slot: number, signal?: AbortSignal): Promise<void> {
    const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh'
    const args = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-lc', command]
    try {
      await execFileAsync(shell, args, {
        cwd,
        timeout: this.config.setupTimeoutMs,
        maxBuffer: MAX_OUTPUT_BYTES,
        signal,
        env: {
          ...process.env,
          DSH_WORKTREE_SLOT: String(slot),
          PLANE_WORK_ITEM_KEY: key,
        },
      })
    } catch (error) {
      throw new WorktreeGovernorError('setup-failed', `Running setupCommand "${command}" failed: ${commandErrorText(error)}`)
    }
  }

  private withRepoLock<T>(repositoryPath: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.repoLocks.get(repositoryPath) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(operation)
    this.repoLocks.set(repositoryPath, next)
    void next.finally(() => {
      if (this.repoLocks.get(repositoryPath) === next) this.repoLocks.delete(repositoryPath)
    })
    return next
  }
}
