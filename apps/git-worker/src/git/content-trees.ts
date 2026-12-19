import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { locateIndexFile, readRevParseAnswer } from './git-command-helpers.js';
import { GitProcessError, runGitCommand } from './run-git-command.js';
import { stageAllProjectContent, stageIgnoredFilesOf } from './working-tree.js';

/**
 * Runs `git write-tree`, recording an index as a tree object.
 *
 * @param cwd - The project's working tree.
 * @param indexFile - The index to record; the project's own one when left out.
 * @returns The tree's hash.
 * @throws {GitProcessError} If the index holds unmerged entries, or the command fails.
 */
export async function writeIndexTree(cwd: string, indexFile?: string): Promise<string> {
  const { stdout } = await runGitCommand(cwd, { command: 'write-tree', indexFile });
  return readRevParseAnswer(stdout);
}

/**
 * Lets `use` stage things in a throwaway copy of the project's index. What the user has staged is
 * never touched, not even when the process dies halfway.
 *
 * @param cwd - The project's working tree.
 * @param use - Gets the path of the copy, which is gone once it settles.
 * @returns What `use` returns.
 * @throws {GitProcessError} If the project's index can not be located, or a command in `use` fails.
 */
export async function withIndexCopy<T>(cwd: string, use: (indexFile: string) => Promise<T>): Promise<T> {
  const original = await locateIndexFile(cwd);
  const scratch = await mkdtemp(path.join(tmpdir(), 'git-worker-index-'));
  try {
    const indexFile = path.join(scratch, 'index');
    // A repository in which nothing was ever staged has no index; git then starts an empty one.
    await copyFile(original, indexFile).catch((error: unknown) => {
      if (!isMissingFile(error)) throw error;
    });
    return await use(indexFile);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

/**
 * Resolves `revision` to its tree, or null when it does not resolve (for example a missing parent).
 *
 * @param cwd - The project's working tree.
 * @param revision - A commit or tree name.
 * @returns The tree's hash, or null.
 */
export async function resolveTreeOrNull(cwd: string, revision: string): Promise<string | null> {
  try {
    const { stdout } = await runGitCommand(cwd, {
      command: 'rev-parse',
      flags: ['--verify', '--quiet'],
      positionals: [`${revision}^{tree}`],
    });
    const tree = readRevParseAnswer(stdout);
    return tree.length > 0 ? tree : null;
  } catch {
    return null;
  }
}

/**
 * Resolves `revision` to its tree; a revision that does not resolve is a genuine failure.
 *
 * @param cwd - The project's working tree.
 * @param revision - A commit or tree name.
 * @returns The tree's hash.
 * @throws {GitProcessError} If it does not resolve.
 */
export async function resolveTree(cwd: string, revision: string): Promise<string> {
  const tree = await resolveTreeOrNull(cwd, revision);
  if (tree === null) throw new GitProcessError('A revision did not resolve to a tree.', 128);
  return tree;
}

/**
 * Reads `git diff --name-only -z <from> <to>` as a list of paths.
 *
 * @param cwd - The project's working tree.
 * @param from - The commit or tree to compare from.
 * @param to - The commit or tree to compare to.
 * @returns Every path whose content differs, in git's path order.
 * @throws {GitProcessError} If either side does not resolve.
 */
export async function listChangedPaths(cwd: string, from: string, to: string): Promise<string[]> {
  const { stdout } = await runGitCommand(cwd, {
    command: 'diff',
    flags: ['--name-only', '--no-renames', '-z'],
    positionals: [from, to, '--'],
  });
  return stdout.split('\0').filter((entry) => entry.length > 0);
}

/**
 * The tree of ALL project content in the working tree right now — committed or not, staged or not —
 * WITHOUT changing what the user has staged: everything is staged in a throwaway copy of the index to
 * write the tree. Two such trees diff to exactly the content that
 * changed between two moments, which is what the reconciler must land; a commit-to-working-tree diff
 * would instead report every uncommitted file (an untracked one as "added") as arriving.
 *
 * @param cwd - The project's working tree.
 * @param earlier - Trees of an earlier moment this one is compared with. A file that one of them holds
 *   counts although git ignores it by now: it is still there, so it must not read as deleted.
 * @returns The tree's hash.
 * @throws {GitProcessError} If any `git` step fails.
 */
export async function readProjectContentTree(cwd: string, earlier: readonly string[] = []): Promise<string> {
  return withIndexCopy(cwd, async (indexFile) => {
    await stageAllProjectContent(cwd, indexFile);
    for (const tree of earlier) await stageIgnoredFilesOf(cwd, tree, { indexFile });
    return writeIndexTree(cwd, indexFile);
  });
}
