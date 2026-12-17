import type { ConflictUndoSnapshot } from '@asciidocollab/domain';
import { readTreeEntries, replaceInTree } from './combined-merge.js';
import { resolveTree } from './content-trees.js';
import { readRevParseAnswer, readUnbornBranch } from './git-command-helpers.js';
import type { OperationContext } from './operation-landing.js';
import { runGitCommand } from './run-git-command.js';
import { captureWorkInProgress } from './work-in-progress.js';

/**
 * Records what a discard is about to make of the project, so that one that is cut short can be finished
 * or taken back like a pull. The present work is kept as a commit, because it is what taking it back
 * restores. Touches neither the files nor what is staged.
 *
 * @param context - The discard's operation.
 * @param paths - The files it puts back.
 * @param fromCommit - The commit it takes them from; the checked-out one when left out.
 * @returns What was recorded, or null when there is nowhere to record it or no commit to go back to.
 * @throws {GitProcessError} If a `git` step fails.
 */
export async function recordDiscard(
  { cwd, operationId, store }: OperationContext,
  paths: readonly string[],
  fromCommit: string | undefined,
): Promise<ConflictUndoSnapshot | null> {
  if (store === undefined || (await readUnbornBranch(cwd)) !== null) return null;
  const { stdout } = await runGitCommand(cwd, { command: 'rev-parse', flags: ['--verify'], positionals: ['HEAD^{commit}'] });
  const head = readRevParseAnswer(stdout);
  const branch = await runGitCommand(cwd, { command: 'rev-parse', flags: ['--abbrev-ref', 'HEAD'] });
  const work = await captureWorkInProgress(cwd, head, []);
  const target = await readTreeEntries(cwd, fromCommit ?? head);
  const contentTree = await replaceInTree(
    cwd,
    work?.tree ?? (await resolveTree(cwd, head)),
    new Map(paths.map((filePath) => [filePath, target.get(filePath) ?? null])),
  );
  const snapshot: ConflictUndoSnapshot = {
    preOpHead: head,
    branch: readRevParseAnswer(branch.stdout),
    ...(work === null ? {} : { wipCommit: work.commit }),
    result: { headCommit: head, contentTree },
    discardedPaths: paths,
  };
  const recorded = await store.writeSnapshot(operationId, snapshot);
  if (!recorded.success) throw new Error('What the discard is about to do could not be recorded.');
  return snapshot;
}
