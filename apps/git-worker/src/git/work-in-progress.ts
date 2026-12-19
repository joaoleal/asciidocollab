import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { GitOperationId } from '@asciidocollab/domain';
import { BACKUP_REF_PREFIX } from './backup-references.js';
import { listChangedPaths, readProjectContentTree, resolveTree, resolveTreeOrNull, withIndexCopy, writeIndexTree } from './content-trees.js';
import { SERVICE_COMMIT_IDENTITY, literalPathspecBatches, readRevParseAnswer } from './git-command-helpers.js';
import { runGitCommand } from './run-git-command.js';
import { hasUnmergedEntries, stageAllProjectContent, stageFlushedFiles, stageIgnoredFilesOf } from './working-tree.js';
import { confirmClaim } from '../claim.js';

/** Subject of the index commit a {@link WorkInProgress} records — never on any branch. */
const WORK_IN_PROGRESS_INDEX_MESSAGE = 'Staged changes before a pull or branch switch';

/** Subject of the stash-shaped commit a {@link WorkInProgress} records — never on any branch. */
const WORK_IN_PROGRESS_MESSAGE = 'Uncommitted work before a pull or branch switch';

/**
 * A project's uncommitted work, shelved by a pull or branch switch before either touches the tree.
 *
 * `commit` is shaped exactly like the commit `git stash` writes, so `git stash apply`/`pop` can
 * re-apply it with a real three-way merge: its tree is ALL of the project's uncommitted content
 * (tracked modifications, deletions and new files, as {@link stageAllProjectContent} stages them),
 * its first parent is the pre-operation `HEAD`, and its second parent is a commit of the index AS
 * THE USER LEFT IT — so what was staged and what was not survives the round trip too. It is never on
 * a branch; the operation's backup ref is what keeps it (and through it, the index commit) reachable.
 */
export interface WorkInProgress {
  /** The stash-shaped commit holding the work. */
  readonly commit: string;
  /** Its tree: every piece of project content, committed or not, as it stood. */
  readonly tree: string;
  /** The index exactly as the user left it (what was staged). */
  readonly indexTree: string;
}

/**
 * Shelves the project's uncommitted work into a {@link WorkInProgress} commit, WITHOUT taking it out
 * of the working tree or changing what is staged: writes the live-document `flush` text over its files,
 * stages everything in a throwaway copy of the index, and commits that stash-shaped on top of `head`.
 * Once the commit is pinned, {@link clearShelvedWork} empties the tree.
 *
 * @param cwd - The project's working tree.
 * @param head - The pre-operation `HEAD` the work sits on.
 * @param flush - Live text of the open documents, written over their files first.
 * @param incoming - What is about to be merged or checked out, so that ignored files it would replace are
 *   shelved as well.
 * @returns The shelved work, or null when the project held no uncommitted work at all.
 * @throws {GitProcessError} If any `git` step fails.
 */
export async function captureWorkInProgress(
  cwd: string,
  head: string,
  flush: readonly { readonly path: string; readonly content: string }[],
  incoming?: string,
): Promise<WorkInProgress | null> {
  if (incoming !== undefined) await stageIgnoredFilesOf(cwd, incoming, { intentOnly: true });
  const indexTree = await writeIndexTree(cwd);
  const tree = await withIndexCopy(cwd, async (indexFile) => {
    for (const entry of flush) {
      await confirmClaim();
      await writeFile(path.join(cwd, entry.path), entry.content, 'utf8');
    }
    await stageFlushedFiles(cwd, flush.map((entry) => entry.path), indexFile);
    await stageAllProjectContent(cwd, indexFile);
    return writeIndexTree(cwd, indexFile);
  });
  const headTree = await resolveTree(cwd, head);
  if (tree === headTree && indexTree === headTree) return null;

  const indexCommitResult = await runGitCommand(cwd, {
    command: 'commit-tree',
    flags: ['-p', head, '-m', WORK_IN_PROGRESS_INDEX_MESSAGE],
    positionals: [indexTree],
    identity: SERVICE_COMMIT_IDENTITY,
  });
  const indexCommit = readRevParseAnswer(indexCommitResult.stdout);
  const commitResult = await runGitCommand(cwd, {
    command: 'commit-tree',
    flags: ['-p', head, '-p', indexCommit, '-m', WORK_IN_PROGRESS_MESSAGE],
    positionals: [tree],
    identity: SERVICE_COMMIT_IDENTITY,
  });
  return { commit: readRevParseAnswer(commitResult.stdout), tree, indexTree };
}

/**
 * Takes shelved work out of the working tree, leaving `head` with nothing staged. New files go too:
 * git removes only files its index knows, so the work is put in the index first.
 *
 * @param cwd - The project's working tree.
 * @param head - The commit the work was shelved on.
 * @param work - The shelved work, already pinned under the operation's backup ref.
 * @throws {GitProcessError} If any `git` step fails.
 */
export async function clearShelvedWork(cwd: string, head: string, work: WorkInProgress): Promise<void> {
  await runGitCommand(cwd, { command: 'read-tree', flags: ['-i', '-m'], positionals: [work.tree] });
  await runGitCommand(cwd, { command: 'reset', flags: ['--hard'], positionals: [head] });
}

/**
 * Puts shelved work back into the working tree as UNCOMMITTED changes, exactly: the tree becomes the
 * work's tree (modifications, deletions and new files alike) and the index becomes the one the user
 * left — so a file that was untracked is untracked again and a staged change is staged again.
 * `HEAD` is not moved; the caller has already put it where it belongs.
 *
 * Works for any commit a snapshot may name as its `wipCommit`: a {@link WorkInProgress} commit or a
 * `git stash` commit (both carry the index as their second parent), or — recorded by an older
 * version, which took the work as a commit on the branch — a plain one-parent commit, whose work
 * comes back with nothing staged.
 *
 * @param cwd - The project's working tree.
 * @param workCommit - The commit holding the work.
 * @throws {GitProcessError} If any `git` step fails.
 */
export async function restoreWorkInProgress(cwd: string, workCommit: string): Promise<void> {
  await runGitCommand(cwd, { command: 'read-tree', flags: ['-u', '--reset'], positionals: [`${workCommit}^{tree}`] });
  const indexTree = await resolveTreeOrNull(cwd, `${workCommit}^2`);
  await runGitCommand(cwd, { command: 'read-tree', positionals: [indexTree ?? 'HEAD'] });
}

/**
 * Re-applies shelved work on top of a `HEAD` that has moved since it was shelved, with the same
 * three-way merge `git stash apply` performs (base: the commit the work was shelved on).
 *
 * @param cwd - The project's working tree, clean apart from ignored and platform-internal files.
 * @param work - The shelved work.
 * @returns Whether it applied cleanly; false when it left files in conflict.
 * @throws {GitProcessError} If the apply fails for any reason other than a content conflict.
 */
export async function reapplyWorkInProgress(cwd: string, work: WorkInProgress): Promise<boolean> {
  try {
    await runGitCommand(cwd, {
      command: 'stash',
      flags: ['apply'],
      positionals: [work.commit],
      identity: SERVICE_COMMIT_IDENTITY,
    });
    return true;
  } catch (error) {
    if (!(await hasUnmergedEntries(cwd))) throw error;
    return false;
  }
}

/**
 * Puts back work an earlier attempt of the SAME pull shelved and never re-applied because the worker
 * died in between (a crashed job is reclaimed and re-run under its own operation id). That attempt
 * left the work pinned only under the operation's backup ref, with the tree reset; without this, the
 * re-run's base pin would overwrite that ref — the work's only handle — and the work would be lost.
 *
 * Acts only when the ref names a {@link WorkInProgress} commit AND the tree holds no uncommitted
 * content at all, i.e. the work is unmistakably still out of the tree: `HEAD` (and its branch, which
 * a pull never leaves) goes back to the commit the work was shelved on, and the work is restored
 * exactly. When the tree does hold uncommitted content the work was already put back (or the attempt
 * never got as far as shelving), and nothing is touched.
 *
 * @param cwd - The project's working tree.
 * @param operationId - The operation being (re-)run.
 * @throws {GitProcessError} If restoring the work fails.
 */
export async function recoverWorkOfInterruptedAttempt(cwd: string, operationId: GitOperationId): Promise<void> {
  let pinned: string;
  try {
    const { stdout } = await runGitCommand(cwd, {
      command: 'rev-parse',
      flags: ['--verify', '--quiet'],
      positionals: [`${BACKUP_REF_PREFIX}${operationId.value}^{commit}`],
    });
    pinned = readRevParseAnswer(stdout);
  } catch {
    return;
  }
  const { stdout: subject } = await runGitCommand(cwd, { command: 'log', flags: ['-1', '--format=%s'], positionals: [pinned] });
  if (subject.trim() !== WORK_IN_PROGRESS_MESSAGE) return;

  const content = await readProjectContentTree(cwd, [pinned]);
  if (content !== (await resolveTree(cwd, 'HEAD')) || content === (await resolveTree(cwd, pinned))) return;

  const { stdout: baseOutput } = await runGitCommand(cwd, {
    command: 'rev-parse',
    flags: ['--verify'],
    positionals: [`${pinned}^1`],
  });
  await runGitCommand(cwd, { command: 'reset', flags: ['--hard'], positionals: [readRevParseAnswer(baseOutput)] });
  await restoreWorkInProgress(cwd, pinned);
}

/**
 * After shelved work was re-applied onto a moved `HEAD`, restores what the user had staged: the
 * index is reset to `HEAD`, then every path that was staged is staged again — byte-exact from the
 * recorded index where the operation did not touch the path, or as the merged working-tree file where
 * it did (the exact staged bytes would silently revert the incoming change in the index).
 *
 * @param cwd - The project's working tree.
 * @param indexTree - The index as the user left it.
 * @param base - The commit the work was shelved on.
 * @throws {GitProcessError} If any `git` step fails.
 */
export async function reinstateStagedChanges(cwd: string, indexTree: string, base: string): Promise<void> {
  await runGitCommand(cwd, { command: 'read-tree', positionals: ['HEAD'] });
  const staged = await listChangedPaths(cwd, base, indexTree);
  if (staged.length === 0) return;
  const moved = new Set(await listChangedPaths(cwd, base, 'HEAD'));
  const exact = staged.filter((stagedPath) => !moved.has(stagedPath));
  const merged = staged.filter((stagedPath) => moved.has(stagedPath));
  for (const pathspecs of literalPathspecBatches(exact)) {
    await runGitCommand(cwd, { command: 'restore', flags: ['--staged', `--source=${indexTree}`], positionals: pathspecs });
  }
  if (merged.length > 0) {
    // A path the operation ended up deleting is staged as deleted, or left out when `HEAD` lacks it too.
    await runGitCommand(cwd, { command: 'update-index', flags: ['--add', '--remove'], positionals: merged, optionsTerminator: '--' });
  }
}
