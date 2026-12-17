import { rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { readTreeEntries, type TreeEntry } from './combined-merge.js';
import { listChangedPaths, readProjectContentTree } from './content-trees.js';
import { literalPathspecBatches, staysInsideWorkingTree } from './git-command-helpers.js';
import { runGitCommand } from './run-git-command.js';
import { confirmClaim } from '../claim.js';

function sameEntry(left: TreeEntry | undefined, right: TreeEntry | undefined): boolean {
  return left?.object === right?.object && left?.mode === right?.mode;
}

/** Deletes a file and the folders it leaves empty, as a checkout does. */
async function removeFile(cwd: string, filePath: string): Promise<void> {
  if (!staysInsideWorkingTree(cwd, filePath)) return;
  await confirmClaim();
  await rm(path.join(cwd, filePath), { force: true });
  for (let folder = path.dirname(filePath); folder !== '.'; folder = path.dirname(folder)) {
    try {
      await rmdir(path.join(cwd, folder));
    } catch {
      return;
    }
  }
}

/**
 * Turns the working tree's content into `to`, touching only files that still hold what one of the
 * `known` trees has for them: everything else is somebody's own edit and stays. Running it again after
 * it was cut short finishes the job. Leaves `HEAD` and the index alone.
 *
 * @param cwd - The project's working tree.
 * @param known - The trees whose content may be replaced.
 * @param to - The tree to arrive at.
 * @throws {GitProcessError} If a `git` step fails.
 */
export async function landContentTree(cwd: string, known: readonly string[], to: string): Promise<void> {
  const present = await readProjectContentTree(cwd, [...new Set([...known, to])]);
  if (present === to) return;
  const presentEntries = await readTreeEntries(cwd, present);
  const targetEntries = await readTreeEntries(cwd, to);
  const knownEntries = await Promise.all([...new Set(known)].map((tree) => readTreeEntries(cwd, tree)));
  const changed = await listChangedPaths(cwd, present, to);
  const replaceable = changed.filter((filePath) =>
    knownEntries.some((entries) => sameEntry(entries.get(filePath), presentEntries.get(filePath))),
  );

  // Removals first: a file may have to make room for a folder of the same name.
  for (const filePath of replaceable) {
    if (!targetEntries.has(filePath)) await removeFile(cwd, filePath);
  }
  for (const pathspecs of literalPathspecBatches(replaceable.filter((filePath) => targetEntries.has(filePath)))) {
    await runGitCommand(cwd, { command: 'restore', flags: [`--source=${to}`, '--worktree'], positionals: pathspecs });
  }
}

/**
 * Whether every file that differs between two trees holds, in the present content, what one of the two
 * has for it; that is, whether nobody edited any of them since one was being replaced by the other.
 *
 * @param cwd - The project's working tree.
 * @param from - The content before.
 * @param to - The content after.
 * @returns False as soon as one such file holds something else.
 * @throws {GitProcessError} If a `git` step fails.
 */
export async function holdsOnlyContentOf(cwd: string, from: string, to: string): Promise<boolean> {
  const present = await readTreeEntries(cwd, await readProjectContentTree(cwd, [from, to]));
  const before = await readTreeEntries(cwd, from);
  const after = await readTreeEntries(cwd, to);
  const changed = await listChangedPaths(cwd, from, to);
  return changed.every(
    (filePath) =>
      sameEntry(present.get(filePath), before.get(filePath)) || sameEntry(present.get(filePath), after.get(filePath)),
  );
}
