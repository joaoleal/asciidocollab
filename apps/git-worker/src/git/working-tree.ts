import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ProjectId } from '@asciidocollab/domain';
import { MANAGED_GITIGNORE_ENTRIES } from './managed-gitignore.js';
import { DEFAULT_TIMEOUT_MS, runGitCommand } from './run-git-command.js';
import { confirmClaim } from '../claim.js';

/**
 * Resolves a project's git working tree directory: `<storageRoot>/<projectId>/`.
 *
 * @param storageRoot - The configured root directory for per-project storage.
 * @param projectId - The project whose working tree path to resolve.
 * @returns The absolute (or storageRoot-relative) path to the project's working tree.
 */
export function resolveWorkingTreePath(storageRoot: string, projectId: ProjectId): string {
  return path.join(storageRoot, projectId.value);
}

/**
 * How old a git lock file must be before {@link recoverInterruptedGitState} treats it as abandoned.
 * Every `git` process this worker spawns is killed at {@link DEFAULT_TIMEOUT_MS}, so a lock older
 * than twice that has no living owner; a younger one may belong to a concurrent read-only call (a
 * `git status` refreshing the index) and is left alone — the job then fails on it and is retryable,
 * which is safer than pulling a lock out from under a live process.
 */
export const STALE_GIT_LOCK_AGE_MS = 2 * DEFAULT_TIMEOUT_MS;

/** The repository-level lock files a `git` process killed mid-write can leave behind under `.git/`. */
const REPOSITORY_LOCK_FILES: readonly string[] = [
  'index.lock',
  'HEAD.lock',
  'ORIG_HEAD.lock',
  'FETCH_HEAD.lock',
  'config.lock',
  'packed-refs.lock',
  'shallow.lock',
];

/**
 * The pathspecs that stage every piece of project content while leaving the platform's internal,
 * never-tracked paths alone. Derived from {@link MANAGED_GITIGNORE_ENTRIES} rather than relying on
 * the managed `.gitignore` itself, because an imported repository has none until something writes it
 * — and staging the Yjs blob store (`.collab/`) or a file store temp file into a commit would publish
 * platform internals on the next push.
 */
export const PROJECT_CONTENT_PATHSPECS: readonly string[] = [
  '.',
  ...MANAGED_GITIGNORE_ENTRIES.map((entry) =>
    entry.endsWith('/') ? `:(exclude,glob)**/${entry}**` : `:(exclude,glob)**/${entry}`,
  ),
];

/**
 * Stages every change to project content in the working tree — tracked modifications, deletions,
 * and new untracked files — excluding the platform's internal paths (see
 * {@link PROJECT_CONTENT_PATHSPECS}) and anything the repository ignores. Used before a pull or
 * branch switch so ALL of the project's uncommitted work, not just the open documents' flushed text,
 * is captured into the shelved-work commit that the operation pins under its backup ref.
 *
 * @param cwd - The project's working tree.
 * @param indexFile - The index to stage into; the project's own one when left out.
 * @throws {GitProcessError} If `git add` fails.
 */
export async function stageAllProjectContent(cwd: string, indexFile?: string): Promise<void> {
  await runGitCommand(cwd, { command: 'add', flags: ['-A'], positionals: PROJECT_CONTENT_PATHSPECS, indexFile });
}

/**
 * Whether anything exists at a path.
 *
 * @param target - The path to look at.
 * @returns False when nothing is there or it can not be read.
 */
export async function pathExists(target: string): Promise<boolean> {
  return stat(target)
    .then(() => true)
    .catch(() => false);
}

/** Lists every `*.lock` file under `directory`, recursively; an unreadable or missing directory yields none. */
async function listLockFilesUnder(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const found: string[] = [];
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await listLockFilesUnder(entryPath)));
    } else if (entry.name.endsWith('.lock')) {
      found.push(entryPath);
    }
  }
  return found;
}

/**
 * Removes every lock file under `gitDirectory` older than {@link STALE_GIT_LOCK_AGE_MS}: the
 * repository-level locks plus any ref lock under `refs/`. A lock that vanishes between listing and
 * removal is ignored.
 */
async function removeStaleLockFiles(gitDirectory: string, now: number): Promise<void> {
  const candidates = [
    ...REPOSITORY_LOCK_FILES.map((name) => path.join(gitDirectory, name)),
    ...(await listLockFilesUnder(path.join(gitDirectory, 'refs'))),
  ];
  for (const candidate of candidates) {
    const details = await stat(candidate).catch(() => null);
    if (details === null || now - details.mtimeMs < STALE_GIT_LOCK_AGE_MS) continue;
    await confirmClaim();
    await rm(candidate, { force: true });
  }
}

/**
 * Reports whether the index holds unmerged (conflict-stage) entries.
 *
 * @param cwd - The project's working tree.
 * @returns True while at least one path is unmerged.
 * @throws {GitProcessError} If the index can not be read.
 */
export async function hasUnmergedEntries(cwd: string): Promise<boolean> {
  const { stdout } = await runGitCommand(cwd, { command: 'ls-files', flags: ['--unmerged'] });
  return stdout.trim().length > 0;
}

/**
 * Brings a project's working tree back to a state a new job can safely start from, WITHOUT touching
 * any of the project's content. Run by the worker before every content-touching job.
 *
 * The working tree is not scratch space: it IS the project's live content store. Collaborative
 * write-backs, REST saves and uploads all land there, so every uncommitted edit and every new file
 * the project has lives in it as an uncommitted change. Discarding those (the old `reset --hard` +
 * `clean -fdx` clean-start) destroyed users' work before a pull or branch switch could pin it. So
 * this step scrubs only the transient GIT state an earlier job can leave behind when it crashes or
 * is killed mid-command — never tracked modifications, untracked files, or ignored files:
 *
 * 1. Stale lock files (`.git/index.lock`, `HEAD.lock`, ref locks, …) older than
 *    {@link STALE_GIT_LOCK_AGE_MS} are removed, so the next `git` call is not refused.
 * 2. An interrupted merge (`MERGE_HEAD` present) is aborted with `git merge --abort`. The worker only
 *    ever leaves a merge in progress inside a single call — a conflicted pull aborts its merge before
 *    reporting `AWAITING_CONFLICT`, and completing a conflict re-creates and finishes the merge in one
 *    call — so a merge still present when a job starts always belongs to a job that died. A project
 *    awaiting conflict resolution cannot be the target here either: its `AWAITING_CONFLICT` operation
 *    holds the project's one active-operation slot, so no other job for it can be claimed.
 * 3. Unmerged index entries without a merge — what a branch switch leaves when it dies between a
 *    conflicted `git stash pop` and its own reset — are cleared with `git reset --merge`. The shelved
 *    edits are not lost: a failed pop keeps its stash entry.
 *
 * Isolation between projects does not depend on this step: each project has its own working tree,
 * and the worker resolves every job's directory from that job's own project id.
 *
 * A working tree that is not a git repository yet (no `.git`, or no directory at all) has no git
 * state to recover, so this is a no-op there — which is what lets the caller run it before a job
 * whose own handler is what first turns the directory into a repository.
 *
 * @param cwd - The project's working tree.
 * @param now - The current time in epoch milliseconds, injectable so lock staleness is testable.
 * @throws {GitProcessError} If aborting the interrupted merge or clearing the unmerged entries fails.
 */
export async function recoverInterruptedGitState(cwd: string, now: number = Date.now()): Promise<void> {
  const gitDirectory = path.join(cwd, '.git');
  if (!(await pathExists(gitDirectory))) return;

  await removeStaleLockFiles(gitDirectory, now);

  if (await pathExists(path.join(gitDirectory, 'MERGE_HEAD'))) {
    await runGitCommand(cwd, { command: 'merge', flags: ['--abort'] });
  }
  if (await hasUnmergedEntries(cwd)) {
    await runGitCommand(cwd, { command: 'reset', flags: ['--merge'] });
  }
}
