import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { GitCommitAuthor } from '@asciidocollab/domain';
import { locateIndexFile, readRevParseAnswer } from './git-command-helpers.js';
import { runGitCommand } from './run-git-command.js';
import { confirmClaim } from '../claim.js';

/**
 * The commit message recorded for the initial commit of a project that had no history.
 */
const INITIAL_COMMIT_MESSAGE = 'Initial commit';

/** The commit message recorded for files that differ from the history a project already had. */
const REMAINING_CHANGES_MESSAGE = 'Add the changes not committed yet';

/** The commit a fully named ref, or `HEAD`, points at; null when it names none. */
export async function readCommit(cwd: string, reference: string): Promise<string | null> {
  return runGitCommand(cwd, {
    command: 'rev-parse',
    flags: ['--verify', '-q'],
    positionals: [`${reference}^{commit}`],
  })
    .then((output) => readRevParseAnswer(output.stdout) || null)
    .catch(() => null);
}

/** The full name of the branch `HEAD` is on, whether or not it has a commit; null when it is on none. */
async function readHeadReference(cwd: string): Promise<string | null> {
  return runGitCommand(cwd, { command: 'symbolic-ref', flags: ['-q', 'HEAD'] })
    .then((output) => readRevParseAnswer(output.stdout) || null)
    .catch(() => null);
}

/**
 * Names the branch the project is on.
 *
 * @param cwd - The working tree.
 * @returns The branch's short name; null when `HEAD` is on no branch.
 */
export async function readCurrentBranch(cwd: string): Promise<string | null> {
  const reference = await readHeadReference(cwd);
  return reference !== null && reference.startsWith('refs/heads/') ? reference.slice('refs/heads/'.length) : null;
}

/** Whether every commit of `commit`'s history is in `descendant`'s as well. */
async function isContainedIn(cwd: string, commit: string, descendant: string): Promise<boolean> {
  return runGitCommand(cwd, { command: 'merge-base', flags: ['--is-ancestor'], positionals: [commit, descendant] })
    .then(() => true)
    .catch(() => false);
}

/** Puts a repository back as it was before {@link commitProjectFiles} and removes the copy kept for that. */
export interface RepositoryState {
  /**
   * Restores `HEAD`, the branch and the index. Files of the project are never written.
   *
   * @returns Once all of it is back.
   */
  restore(): Promise<void>;
  /**
   * Removes the copy of the index.
   *
   * @returns Once it is gone.
   */
  release(): Promise<void>;
}

/**
 * Remembers everything {@link commitProjectFiles} changes in a repository that existed before it, so
 * a publish that fails leaves the project's history as it found it.
 *
 * @param cwd - The working tree.
 * @param branch - The branch about to be published.
 * @returns What restores the repository, and what releases it when that is not needed.
 */
export async function rememberRepositoryState(cwd: string, branch: string): Promise<RepositoryState> {
  const branchReference = `refs/heads/${branch}`;
  const headReference = await readHeadReference(cwd);
  const headCommit = await readCommit(cwd, 'HEAD');
  const branchCommit = await readCommit(cwd, branchReference);
  const indexFile = await locateIndexFile(cwd);
  const scratchDirectory = await mkdtemp(path.join(tmpdir(), 'git-worker-index-'));
  const indexCopy = path.join(scratchDirectory, 'index');
  const hadIndex = await copyFile(indexFile, indexCopy)
    .then(() => true)
    .catch(() => false);

  return {
    async restore(): Promise<void> {
      await (branchCommit === null
        ? runGitCommand(cwd, { command: 'update-ref', flags: ['-d'], positionals: [branchReference] })
        : runGitCommand(cwd, { command: 'update-ref', positionals: [branchReference, branchCommit] }));
      if (headReference !== null) {
        await runGitCommand(cwd, { command: 'symbolic-ref', positionals: ['HEAD', headReference] });
      } else if (headCommit !== null) {
        await runGitCommand(cwd, { command: 'update-ref', flags: ['--no-deref'], positionals: ['HEAD', headCommit] });
      }
      await confirmClaim();
      await (hadIndex ? copyFile(indexCopy, indexFile) : rm(indexFile, { force: true }));
    },
    release: () => rm(scratchDirectory, { recursive: true, force: true }),
  };
}

/**
 * Puts `HEAD` on the branch to publish without writing a project file. A branch that does not exist
 * yet, or whose history the present one already contains, gets the present history. One with commits
 * of its own keeps them: what the files say now is committed on top of it.
 *
 * @param cwd - The working tree.
 * @param branch - The branch to be on.
 */
export async function adoptBranchForPublishing(cwd: string, branch: string): Promise<void> {
  const branchReference = `refs/heads/${branch}`;
  if ((await readHeadReference(cwd)) === branchReference) return;
  const headCommit = await readCommit(cwd, 'HEAD');
  const branchCommit = await readCommit(cwd, branchReference);
  if (headCommit !== null && (branchCommit === null || (await isContainedIn(cwd, branchCommit, headCommit)))) {
    await runGitCommand(cwd, { command: 'update-ref', positionals: [branchReference, headCommit] });
  }
  await runGitCommand(cwd, { command: 'symbolic-ref', positionals: ['HEAD', branchReference] });
}

/**
 * Commits every project file the checked-out branch does not hold as it is now; nothing when it holds
 * them all.
 *
 * @param cwd - The working tree, on the branch to commit to.
 * @param author - Who the commit is by.
 */
export async function commitProjectFiles(cwd: string, author: GitCommitAuthor): Promise<void> {
  await runGitCommand(cwd, { command: 'add', flags: ['-A'] });
  const headCommit = await readCommit(cwd, 'HEAD');
  if (headCommit !== null) {
    const { stdout } = await runGitCommand(cwd, { command: 'diff', flags: ['--cached', '--name-only', '-z'] });
    if (stdout.length === 0) return;
  }
  await runGitCommand(cwd, {
    command: 'commit',
    flags: ['-m', headCommit === null ? INITIAL_COMMIT_MESSAGE : REMAINING_CHANGES_MESSAGE],
    identity: author,
  });
}

/**
 * Whether a remote holds nothing but `branch`, at exactly the commit the project has it at: what an
 * earlier publish leaves behind when its worker stopped before it could say so.
 *
 * @param cwd - The working tree.
 * @param branch - The branch being published.
 * @param listed - What `git ls-remote` answered for the remote.
 * @returns True when publishing has nothing left to do.
 */
export async function isAlreadyPublished(cwd: string, branch: string, listed: string): Promise<boolean> {
  const branchReference = `refs/heads/${branch}`;
  const local = await readCommit(cwd, branchReference);
  if (local === null) return false;
  const references = listed
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => line.split('\t'));
  return (
    references.some(([, name]) => name === branchReference) &&
    references.every(([commit, name]) => commit === local && (name === branchReference || name === 'HEAD'))
  );
}
