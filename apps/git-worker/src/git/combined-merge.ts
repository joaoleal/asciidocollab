import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  ConflictStages,
  ConflictStageStore,
  GitConflictResolutionChoice,
  GitMergeConflictPath,
  GitOperationId,
} from '@asciidocollab/domain';
import { literalPathspecBatches, readRevParseAnswer, staysInsideWorkingTree } from './git-command-helpers.js';
import { GitProcessError, runGitCommand, runGitCommandForBytes } from './run-git-command.js';

// Merges that happen entirely in git's object database: neither the working tree nor the index is
// touched, so a project stays exactly as it is until every conflict has an answer.

/** A file as a git tree records it. */
export interface TreeEntry {
  /** The file mode, such as `100644`. */
  readonly mode: string;
  /** The blob's hash. */
  readonly object: string;
}

/** One conflicting path with the sides git kept for it. */
interface ConflictedPath {
  readonly path: string;
  readonly base: TreeEntry | null;
  readonly ours: TreeEntry | null;
  readonly theirs: TreeEntry | null;
}

/** The outcome of merging two commits: the merged tree, and the paths still needing an answer. */
export interface CombinedCommits {
  /** The merged tree. A conflicting path holds conflict markers (or one whole side) in it. */
  readonly tree: string;
  /** Every conflicting path, in path order. */
  readonly conflicts: readonly ConflictedPath[];
}

/** How many index entries one `update-index` call carries. */
const ENTRIES_PER_CALL = 200;

/** Runs `git merge-tree`, whose exit code 1 means "merged, with conflicts" rather than a failure. */
async function runMergeTree(cwd: string, ours: string, theirs: string): Promise<string> {
  try {
    const { stdout } = await runGitCommand(cwd, {
      command: 'merge-tree',
      flags: ['--write-tree', '-z', '--no-messages'],
      positionals: [ours, theirs],
      keepFailureOutput: true,
    });
    return stdout;
  } catch (error) {
    if (!(error instanceof GitProcessError) || error.exitCode !== 1 || error.failureOutput === undefined) throw error;
    return error.failureOutput;
  }
}

/**
 * Merges two commits with git's own three-way merge, renames included, writing only objects.
 *
 * @param cwd - The project's working tree.
 * @param ours - The commit whose side is "ours".
 * @param theirs - The commit whose side is "theirs".
 * @returns The merged tree and its conflicts.
 * @throws {GitProcessError} If the merge can not run, for example for unrelated histories.
 */
export async function combineCommits(cwd: string, ours: string, theirs: string): Promise<CombinedCommits> {
  const output = await runMergeTree(cwd, ours, theirs);
  const [treeRecord = '', ...records] = output.split('\0');
  const tree = treeRecord.trim().split('\n').at(-1) ?? '';
  if (!/^[0-9a-f]{40,64}$/.test(tree)) throw new GitProcessError('git merge-tree reported no tree.', 1);

  const sides = new Map<string, { base: TreeEntry | null; ours: TreeEntry | null; theirs: TreeEntry | null }>();
  for (const record of records) {
    const tab = record.indexOf('\t');
    if (tab === -1) continue;
    const [mode = '', object = '', stage] = record.slice(0, tab).split(' ');
    const filePath = record.slice(tab + 1);
    const entry = sides.get(filePath) ?? { base: null, ours: null, theirs: null };
    if (stage === '1') entry.base = { mode, object };
    else if (stage === '2') entry.ours = { mode, object };
    else entry.theirs = { mode, object };
    sides.set(filePath, entry);
  }
  return { tree, conflicts: [...sides].map(([filePath, entry]) => ({ path: filePath, ...entry })) };
}

/**
 * Lists every file of a tree.
 *
 * @param cwd - The project's working tree.
 * @param tree - The tree or commit to list.
 * @returns Each file's entry by its path.
 * @throws {GitProcessError} If the tree does not exist.
 */
export async function readTreeEntries(cwd: string, tree: string): Promise<Map<string, TreeEntry>> {
  const { stdout } = await runGitCommand(cwd, { command: 'ls-tree', flags: ['-r', '-z', '--full-tree'], positionals: [tree] });
  const entries = new Map<string, TreeEntry>();
  for (const record of stdout.split('\0')) {
    const tab = record.indexOf('\t');
    if (tab === -1) continue;
    const [mode = '', , object = ''] = record.slice(0, tab).split(' ');
    entries.set(record.slice(tab + 1), { mode, object });
  }
  return entries;
}

/**
 * Writes a copy of a tree in which some files are replaced, added or left out, through a throwaway
 * index.
 *
 * @param cwd - The project's working tree.
 * @param tree - The tree to start from.
 * @param replacements - What each path becomes; null leaves it out.
 * @returns The new tree's hash.
 * @throws {GitProcessError} If a `git` step fails.
 */
export async function replaceInTree(
  cwd: string,
  tree: string,
  replacements: ReadonlyMap<string, TreeEntry | null>,
): Promise<string> {
  const scratch = await mkdtemp(path.join(tmpdir(), 'git-worker-tree-'));
  const indexFile = path.join(scratch, 'index');
  try {
    await runGitCommand(cwd, { command: 'read-tree', positionals: [tree], indexFile });
    for (const pathspecs of literalPathspecBatches([...replacements.keys()])) {
      await runGitCommand(cwd, {
        command: 'rm',
        flags: ['--cached', '--force', '--quiet', '--ignore-unmatch'],
        positionals: pathspecs,
        indexFile,
      });
    }
    const added = [...replacements].flatMap(([filePath, entry]) =>
      entry === null ? [] : ['--cacheinfo', `${entry.mode},${entry.object},${filePath}`],
    );
    for (let start = 0; start < added.length; start += 2 * ENTRIES_PER_CALL) {
      await runGitCommand(cwd, {
        command: 'update-index',
        flags: ['--add', '--replace', ...added.slice(start, start + 2 * ENTRIES_PER_CALL)],
        indexFile,
      });
    }
    const written = await runGitCommand(cwd, { command: 'write-tree', indexFile });
    return readRevParseAnswer(written.stdout);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Stores hand-merged bytes as a blob, converted the way `git add` would for that path. */
async function writeMergedBlob(cwd: string, filePath: string, content: Buffer): Promise<string> {
  const scratch = await mkdtemp(path.join(tmpdir(), 'git-worker-merged-'));
  try {
    const contentFile = path.join(scratch, 'content');
    await writeFile(contentFile, content);
    const { stdout } = await runGitCommand(cwd, {
      command: 'hash-object',
      flags: ['-w', `--path=${filePath}`],
      positionals: [contentFile],
    });
    return readRevParseAnswer(stdout);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** The paths whose two sides git can not show as text. */
async function readBinaryPaths(cwd: string, ours: string, theirs: string): Promise<Set<string>> {
  const { stdout } = await runGitCommand(cwd, {
    command: 'diff',
    flags: ['--numstat', '--no-renames', '-z'],
    positionals: [ours, theirs, '--'],
  });
  const binary = new Set<string>();
  for (const record of stdout.split('\0')) {
    if (record.startsWith('-\t-\t')) binary.add(record.slice('-\t-\t'.length));
  }
  return binary;
}

/** A conflict whose sides could not be kept for the user, which would make it impossible to resolve. */
export class ConflictNotRecordedError extends Error {
  readonly name = 'ConflictNotRecordedError';
}

/** What {@link answerConflicts} needs besides the merge itself. */
export interface ConflictAnswers {
  /** The operation whose stages and hand-merged text are kept in `store`. */
  readonly operationId: GitOperationId;
  /** Where the shown stages are kept, or undefined when nothing keeps them. */
  readonly store: ConflictStageStore | undefined;
  /** The choices made so far. */
  readonly choices: readonly GitConflictResolutionChoice[];
  /** The "ours" commit of the merge. */
  readonly ours: string;
  /** The "theirs" commit of the merge. */
  readonly theirs: string;
}

/** Either what every conflicting path becomes, or the conflicts that need an answer (again). */
export type AnsweredConflicts =
  | { readonly open: readonly GitMergeConflictPath[] }
  | { readonly open: null; readonly answers: ReadonlyMap<string, TreeEntry | null> };

function sameBytes(left: Buffer | null, right: Buffer | null): boolean {
  if (left === null || right === null) return left === right;
  return left.equals(right);
}

/**
 * Answers a merge's conflicts with the choices made for them. A choice counts only while the sides are
 * the ones it was made for: when somebody changed the file since, or the path never was in conflict
 * before, the conflict is open. The sides of every open conflict are recorded, so that what the user is
 * asked next shows the present text.
 *
 * @param cwd - The project's working tree.
 * @param combined - The merge.
 * @param context - The choices, and where the sides they were made for are kept.
 * @returns The answers when there is one for every conflict; otherwise the open conflicts.
 * @throws {ConflictNotRecordedError} If an open conflict's sides can not be recorded.
 * @throws {GitProcessError} If a side can not be read.
 */
export async function answerConflicts(
  cwd: string,
  combined: CombinedCommits,
  context: ConflictAnswers,
): Promise<AnsweredConflicts> {
  const { operationId, store } = context;
  if (context.choices.some((choice) => !staysInsideWorkingTree(cwd, choice.path))) {
    throw new Error('A resolved path escapes the project working tree.');
  }
  const choices = new Map(context.choices.map((choice) => [choice.path, choice.resolution]));
  const answers = new Map<string, TreeEntry | null>();
  const open: { readonly path: string; readonly stages: Omit<ConflictStages, 'isBinary'> }[] = [];
  const read = (entry: TreeEntry | null): Promise<Buffer | null> =>
    entry === null
      ? Promise.resolve(null)
      : runGitCommandForBytes(cwd, { command: 'cat-file', flags: ['blob'], positionals: [entry.object] });

  for (const conflict of combined.conflicts) {
    if (!staysInsideWorkingTree(cwd, conflict.path)) throw new Error('A conflicting path escapes the project working tree.');
    const stages = { base: await read(conflict.base), ours: await read(conflict.ours), theirs: await read(conflict.theirs) };
    const choice = choices.get(conflict.path);
    if (choice === undefined || !(await wasShown(store, operationId, conflict.path, stages))) {
      open.push({ path: conflict.path, stages });
      continue;
    }
    if (choice !== 'merged') {
      answers.set(conflict.path, choice === 'ours' ? conflict.ours : conflict.theirs);
      continue;
    }
    const merged = await store?.readMerged(operationId, conflict.path);
    if (!merged?.success || merged.value === null) throw new Error(`No merged content was recorded for '${conflict.path}'.`);
    const mode = (conflict.ours ?? conflict.theirs)?.mode ?? '100644';
    answers.set(conflict.path, { mode, object: await writeMergedBlob(cwd, conflict.path, merged.value) });
  }
  if (open.length === 0) return { open: null, answers };

  const binary = await readBinaryPaths(cwd, context.ours, context.theirs);
  const reported: GitMergeConflictPath[] = [];
  for (const { path: filePath, stages } of open) {
    const isBinary = binary.has(filePath);
    const written = await store?.writeStages(operationId, filePath, { ...stages, isBinary });
    if (written && !written.success) throw new ConflictNotRecordedError();
    reported.push({ path: filePath, isBinary });
  }
  return { open: reported };
}

/** Whether a choice was made looking at exactly these sides. Without a store there is nothing to compare. */
async function wasShown(
  store: ConflictStageStore | undefined,
  operationId: GitOperationId,
  filePath: string,
  stages: Omit<ConflictStages, 'isBinary'>,
): Promise<boolean> {
  if (!store) return true;
  const shown = await store.readStages(operationId, filePath);
  if (!shown.success) throw new Error('The recorded conflict could not be read.');
  return (
    shown.value !== null &&
    sameBytes(shown.value.base, stages.base) &&
    sameBytes(shown.value.ours, stages.ours) &&
    sameBytes(shown.value.theirs, stages.theirs)
  );
}
