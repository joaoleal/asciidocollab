import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  GitCommandFailedError,
  type ConflictStageStore,
  type GitCheckoutInput,
  type GitCheckoutOutcome,
  type GitMergeConflictPath,
  type GitMergeFileChange,
  type GitMergeInput,
  type GitMergeOutcome,
  type GitOperationId,
  type GitResolveMergeInput,
  type GitResolveMergeOutcome,
  type GitRestoreOutcome,
  type GitRestoreToSnapshotInput,
  type ProjectId,
  type Result,
} from '@asciidocollab/domain';
import { BACKUP_REF_PREFIX, deleteBackupReferenceAndClearSnapshot, listBackupReferenceOperationIds } from './backup-references.js';
import { SERVICE_COMMIT_IDENTITY, readRevParseAnswer, staysInsideWorkingTree } from './git-command-helpers.js';
import { guessMimeType } from './guess-mime-type.js';
import { GitProcessError, runGitCommand, runGitCommandForBytes } from './run-git-command.js';
import { recoverInterruptedGitState, resolveWorkingTreePath, stageAllProjectContent } from './working-tree.js';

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
interface WorkInProgress {
  /** The stash-shaped commit holding the work. */
  readonly commit: string;
  /** Its tree: every piece of project content, committed or not, as it stood. */
  readonly tree: string;
  /** The index exactly as the user left it (what was staged). */
  readonly indexTree: string;
}

/** Runs `git write-tree`, recording the current index as a tree object. */
async function writeIndexTree(cwd: string): Promise<string> {
  const { stdout } = await runGitCommand(cwd, { command: 'write-tree' });
  return readRevParseAnswer(stdout);
}

/** Resolves `revision` to its tree, or null when it does not resolve (for example a missing parent). */
async function resolveTreeOrNull(cwd: string, revision: string): Promise<string | null> {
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

/** Resolves `revision` to its tree; a revision that does not resolve is a genuine failure. */
async function resolveTree(cwd: string, revision: string): Promise<string> {
  const tree = await resolveTreeOrNull(cwd, revision);
  if (tree === null) throw new GitProcessError('A revision did not resolve to a tree.', 128);
  return tree;
}

/** Reads `git diff --name-only -z <from> <to>` as a list of paths. */
async function listChangedPaths(cwd: string, from: string, to: string): Promise<string[]> {
  const { stdout } = await runGitCommand(cwd, {
    command: 'diff',
    flags: ['--name-only', '--no-renames', '-z'],
    positionals: [from, to],
  });
  return stdout.split('\0').filter((entry) => entry.length > 0);
}

/**
 * The tree of ALL project content in the working tree right now — committed or not, staged or not —
 * WITHOUT changing what the user has staged: the index is recorded, everything is staged to write
 * the tree, and the recorded index is put back. Two such trees diff to exactly the content that
 * changed between two moments, which is what the reconciler must land; a commit-to-working-tree diff
 * would instead report every uncommitted file (an untracked one as "added") as arriving.
 */
async function readProjectContentTree(cwd: string): Promise<string> {
  const index = await writeIndexTree(cwd);
  await stageAllProjectContent(cwd);
  const tree = await writeIndexTree(cwd);
  await runGitCommand(cwd, { command: 'read-tree', positionals: [index] });
  return tree;
}

/**
 * Shelves the project's uncommitted work into a {@link WorkInProgress} commit, WITHOUT touching the
 * working tree: records the index as the user left it, writes the live-document `flush` text over its
 * files, stages everything, and commits the result stash-shaped on top of `head`. The index is left
 * with everything staged; the caller either resets the tree (the work now being pinned) or puts the
 * recorded index back.
 *
 * @param cwd - The project's working tree.
 * @param head - The pre-operation `HEAD` the work sits on.
 * @param flush - Live text of the open documents, written over their files first.
 * @returns The shelved work, or null when the project held no uncommitted work at all.
 * @throws {GitProcessError} If any `git` step fails.
 */
async function captureWorkInProgress(
  cwd: string,
  head: string,
  flush: readonly { readonly path: string; readonly content: string }[],
): Promise<WorkInProgress | null> {
  const indexTree = await writeIndexTree(cwd);
  for (const entry of flush) {
    await writeFile(path.join(cwd, entry.path), entry.content, 'utf8');
    await runGitCommand(cwd, { command: 'add', positionals: [entry.path] });
  }
  await stageAllProjectContent(cwd);
  const tree = await writeIndexTree(cwd);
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
async function restoreWorkInProgress(cwd: string, workCommit: string): Promise<void> {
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
 * @returns The paths the re-apply left in conflict (stage 2: the new `HEAD`; stage 3: the work);
 *   empty when it applied cleanly.
 * @throws {GitProcessError} If the apply fails for any reason other than a content conflict.
 */
async function reapplyWorkInProgress(cwd: string, work: WorkInProgress): Promise<GitMergeConflictPath[]> {
  try {
    await runGitCommand(cwd, {
      command: 'stash',
      flags: ['apply'],
      positionals: [work.commit],
      identity: SERVICE_COMMIT_IDENTITY,
    });
    return [];
  } catch (error) {
    const conflicts = await readMergeConflicts(cwd, work.commit);
    if (conflicts.length === 0) throw error;
    return conflicts;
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
async function recoverWorkOfInterruptedAttempt(cwd: string, operationId: GitOperationId): Promise<void> {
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

  const content = await readProjectContentTree(cwd);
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
 * @param work - The re-applied work.
 * @param base - The commit the work was shelved on.
 * @throws {GitProcessError} If any `git` step fails.
 */
async function reinstateStagedChanges(cwd: string, work: WorkInProgress, base: string): Promise<void> {
  await runGitCommand(cwd, { command: 'read-tree', positionals: ['HEAD'] });
  const staged = await listChangedPaths(cwd, base, work.indexTree);
  if (staged.length === 0) return;
  const moved = new Set(await listChangedPaths(cwd, base, 'HEAD'));
  const exact = staged.filter((stagedPath) => !moved.has(stagedPath));
  const merged = staged.filter((stagedPath) => moved.has(stagedPath));
  if (exact.length > 0) {
    await runGitCommand(cwd, {
      command: 'restore',
      flags: ['--staged', `--source=${work.indexTree}`],
      positionals: exact,
    });
  }
  if (merged.length > 0) {
    await runGitCommand(cwd, { command: 'add', positionals: merged });
  }
}

/**
 * Reads the set of paths git reports as binary between the two sides of a merge in progress, by
 * scanning `git diff --numstat -z HEAD MERGE_HEAD` output for the rows git marks binary (both its
 * added and deleted counts rendered as a dash rather than a number). Used only to classify the
 * {@link GitMergeConflictPath.isBinary} flag on conflicted files.
 *
 * The comparison is deliberately the two-tree `HEAD` (ours) vs `theirsReference` (theirs) diff, NOT a
 * plain `git diff` of the conflicted working tree: during a conflict, `git diff`'s combined output
 * reports a binary file as `0\t0` rather than `-\t-`, so it cannot distinguish binary from text —
 * whereas an ordinary two-tree diff reliably emits `-\t-` for a binary blob. Both refs exist for
 * the whole conflicted state, before the conflict is cleaned up. Extra (non-conflicted) paths in the
 * result are harmless: the caller only looks up the paths it already knows are conflicted.
 *
 * `theirsReference` is the incoming side of the conflict: `MERGE_HEAD` for a three-way merge conflict, or
 * the stash commit (`stash@{0}`) for a branch-switch conflict where re-applying the shelved live
 * edits onto the target branch did not apply cleanly. Both name the same kind of "theirs" tree.
 *
 * The `-z` numstat stream is NUL-delimited: a normal file is one record `added\tdeleted\tpath`; a
 * rename is a record `added\tdeleted\t` (empty path field) immediately followed by two further
 * NUL-separated tokens (old path, then new path). Both shapes are handled so the scan never
 * misaligns on a renamed entry.
 *
 * @param workingDirectory - The working tree whose in-progress conflict to inspect.
 * @param theirsReference - The incoming side to compare `HEAD` against (`MERGE_HEAD` by default).
 * @returns Every path git reports as a binary change between the two conflict sides.
 */
async function readBinaryDiffPaths(workingDirectory: string, theirsReference = 'MERGE_HEAD'): Promise<Set<string>> {
  const { stdout } = await runGitCommand(workingDirectory, {
    command: 'diff',
    flags: ['--numstat', '-z'],
    positionals: ['HEAD', theirsReference],
  });
  const tokens = stdout.split('\0');
  const binaryPaths = new Set<string>();

  let index = 0;
  while (index < tokens.length) {
    const record = tokens[index];
    if (record.length === 0) {
      index += 1;
      continue;
    }

    const firstTab = record.indexOf('\t');
    const secondTab = record.indexOf('\t', firstTab + 1);
    if (firstTab === -1 || secondTab === -1) {
      index += 1;
      continue;
    }

    const added = record.slice(0, firstTab);
    const deleted = record.slice(firstTab + 1, secondTab);
    const inlinePath = record.slice(secondTab + 1);
    const isBinary = added === '-' && deleted === '-';

    if (inlinePath.length > 0) {
      if (isBinary) binaryPaths.add(inlinePath);
      index += 1;
    } else {
      // Rename record: the two following tokens are the old and new paths.
      const newPath = tokens[index + 2];
      if (isBinary && newPath) binaryPaths.add(newPath);
      index += 3;
    }
  }
  return binaryPaths;
}

/**
 * Lists the files a conflict in progress left unmerged (`git diff --name-only --diff-filter=U -z`)
 * and pairs each with its {@link GitMergeConflictPath.isBinary} flag. An empty result means the
 * operation failed for a reason other than a content conflict (its caller treats that as a genuine
 * failure). Serves both a three-way merge conflict and a branch-switch stash-pop conflict — only the
 * `theirsReference` used for the binary classification differs (see {@link readBinaryDiffPaths}).
 *
 * @param workingDirectory - The working tree whose in-progress conflict to inspect.
 * @param theirsReference - The incoming side to classify binary paths against (`MERGE_HEAD` by default).
 * @returns One {@link GitMergeConflictPath} per unmerged file.
 */
async function readMergeConflicts(workingDirectory: string, theirsReference = 'MERGE_HEAD'): Promise<GitMergeConflictPath[]> {
  const { stdout } = await runGitCommand(workingDirectory, {
    command: 'diff',
    flags: ['--name-only', '--diff-filter=U', '-z'],
  });
  const conflictedPaths = stdout.split('\0').filter((entry) => entry.length > 0);
  if (conflictedPaths.length === 0) return [];

  const binaryPaths = await readBinaryDiffPaths(workingDirectory, theirsReference);
  return conflictedPaths.map((conflictedPath) => ({
    path: conflictedPath,
    isBinary: binaryPaths.has(conflictedPath),
  }));
}

/**
 * Reads one conflicting file's optional merge-base stage (`git show :1:<path>`), while the
 * unmerged index entries left by a conflicted merge/stash-pop still exist. A non-zero exit is
 * EXPECTED and not an error here: it means the file had no common ancestor (an add/add conflict),
 * which this returns as `null` rather than surfacing any failure. `filePath` is passed as a
 * positional AFTER `--end-of-options` ({@link runGitCommandForBytes}'s option-injection guard),
 * and the returned bytes are the object's raw content — safe for a binary file.
 *
 * @param workingDirectory - The working tree whose in-progress conflict to read from.
 * @param filePath - The conflicting file's workspace-relative path.
 * @returns The base stage's raw bytes, or null when the file had no merge base.
 */
async function readOptionalBaseStage(workingDirectory: string, filePath: string): Promise<Buffer | null> {
  try {
    return await runGitCommandForBytes(workingDirectory, { command: 'show', positionals: [`:1:${filePath}`] });
  } catch {
    return null;
  }
}

/**
 * Reads one conflicting file's "ours" (`:2:`) or "theirs" (`:3:`) index stage that
 * {@link readUnmergedStages} has already confirmed EXISTS. A read failure here is therefore a real
 * error (I/O, an unexpected git failure), never "that side deleted the file", so it propagates —
 * whether a side is genuinely absent (a modify/delete deletion) is decided by the ls-files stage
 * listing, NOT by swallowing this read's failure, which would misrecord a transient failure on a
 * real content conflict as a deletion. Same positional/option-injection posture as
 * {@link readOptionalBaseStage}.
 *
 * @param workingDirectory - The working tree whose in-progress conflict to read from.
 * @param stage - `2` for "ours", `3` for "theirs".
 * @param filePath - The conflicting file's workspace-relative path.
 * @returns The stage's raw bytes.
 * @throws {GitProcessError} If the underlying `git show` fails.
 */
async function readStageBytes(workingDirectory: string, stage: 2 | 3, filePath: string): Promise<Buffer> {
  return runGitCommandForBytes(workingDirectory, { command: 'show', positionals: [`:${stage}:${filePath}`] });
}

/**
 * Reads which unmerged index stages (`2` = "ours", `3` = "theirs") currently exist for one
 * conflicting path, by parsing `git ls-files -u -- <path>`: each output line is
 * `<mode> <sha> <stage>\t<path>`, so the whitespace-separated field before the tab (index 2) is the
 * stage number. A modify/delete conflict reports only one of the two, which is how
 * {@link MergeConflictOps.applyResolutionsOrAbort} learns the chosen side was the DELETED side (its
 * stage absent) and must accept the deletion rather than `git checkout` a stage that is not there.
 * `filePath` rides as a positional AFTER `--end-of-options` (the option-injection guard).
 *
 * @param workingDirectory - The working tree whose in-progress conflict to inspect.
 * @param filePath - The conflicting file's workspace-relative path.
 * @returns The set of unmerged stage numbers present for the path (`2` and/or `3`).
 */
async function readUnmergedStages(workingDirectory: string, filePath: string): Promise<Set<2 | 3>> {
  const { stdout } = await runGitCommand(workingDirectory, {
    command: 'ls-files',
    flags: ['-u'],
    positionals: [filePath],
  });
  const stages = new Set<2 | 3>();
  for (const line of stdout.split('\n')) {
    const tabIndex = line.indexOf('\t');
    if (tabIndex === -1) continue;
    const fields = line.slice(0, tabIndex).trim().split(/\s+/);
    const stage = fields[2];
    if (stage === '2') stages.add(2);
    else if (stage === '3') stages.add(3);
  }
  return stages;
}

/**
 * Computes the file-level change-set landed against `fromCommit`, as `git diff --name-status -M -z
 * <fromCommit> [<toCommit>]`.
 *
 * A clean merge passes both commits (`fromCommit` = post-flush pre-merge `HEAD`, `toCommit` =
 * post-merge `HEAD`), so the result is exactly the REMOTE's contribution, excluding the live local
 * edits the domain already holds. A clean branch switch passes ONLY `fromCommit` (the pre-switch
 * `HEAD`), diffing it against the CURRENT working tree instead of a second commit, so the re-applied
 * live edits — which sit uncommitted in the working tree after the stash-pop — are INCLUDED in the
 * result alongside the target branch's own content. Either way, the added/modified/renamed bytes are
 * read from the working tree on disk, which the domain's own `ProjectFileStore` cannot see.
 *
 * The `-z` name-status stream is NUL-delimited: each record is `status` then its path(s) as
 * separate tokens — `A`/`M`/`D` take one path, `R<score>` takes two (old, then new). `-M` enables
 * rename detection; copy detection is not requested, so no `C` record can appear. `core.quotePath`
 * is globally disabled, so every path token is already raw bytes needing no unescaping.
 *
 * @param workingDirectory - The working tree the changed bytes are read from.
 * @param fromCommit - The base commit to diff from.
 * @param toCommit - The commit to diff to, or omitted to diff `fromCommit` against the working tree.
 * @returns One {@link GitMergeFileChange} per changed file.
 */
async function computeMergeChanges(
  workingDirectory: string,
  fromCommit: string,
  toCommit?: string,
): Promise<GitMergeFileChange[]> {
  const { stdout } = await runGitCommand(workingDirectory, {
    command: 'diff',
    flags: ['--name-status', '-M', '-z'],
    positionals: toCommit === undefined ? [fromCommit] : [fromCommit, toCommit],
  });
  const tokens = stdout.split('\0');
  const changes: GitMergeFileChange[] = [];

  let index = 0;
  while (index < tokens.length) {
    const status = tokens[index];
    if (status.length === 0) {
      index += 1;
      continue;
    }

    const code = status[0];
    switch (code) {
      // A `T` (type change, e.g. a path switching between a regular file and a symlink) records the
      // same thing the reconciler needs as an `M`: the path still exists and its content is now
      // whatever the merge wrote. Landing it as `modified` keeps the file model in step with the tree.
      case 'A':
      case 'M':
      case 'T': {
        const changedPath = tokens[index + 1];
        const content = await readFile(path.join(workingDirectory, changedPath));
        changes.push({
          type: code === 'A' ? 'added' : 'modified',
          path: changedPath,
          content,
          mimeType: guessMimeType(changedPath),
        });
        index += 2;
        break;
      }
      case 'D': {
        changes.push({ type: 'removed', path: tokens[index + 1] });
        index += 2;
        break;
      }
      case 'R': {
        const fromPath = tokens[index + 1];
        const toPath = tokens[index + 2];
        const content = await readFile(path.join(workingDirectory, toPath));
        changes.push({ type: 'renamed', fromPath, toPath, content, mimeType: guessMimeType(toPath) });
        index += 3;
        break;
      }
      default: {
        // A/M/D/R/T are the only statuses these flags can emit (copy detection is off; `-z` never
        // emits the octal-escape case core.quotePath would). Advance past status + one path
        // defensively rather than looping on anything unforeseen.
        index += 2;
      }
    }
  }
  return changes;
}

/**
 * Local merge/conflict git operations: the three-way pull merge, the branch switch that carries
 * live edits across, the resolution of a previously-aborted conflicted pull, and the restore of a
 * pre-operation undo snapshot. Touches no network — every operation runs against the project's own
 * working tree. When a conflict-stage store is configured, each pull/switch records a pre-operation
 * undo snapshot and captures every conflicted path's three-way stages before aborting.
 */
export class MergeConflictOps {
  /**
   * @param storageRoot - Root directory for per-project storage (see {@link resolveWorkingTreePath}).
   * @param conflictStageStore - Off-working-tree store {@link MergeConflictOps.merge}/
   *   {@link MergeConflictOps.checkout} write the pre-operation undo snapshot and captured three-way
   *   conflict stages to. Optional so a test exercising unrelated behavior need not construct one;
   *   the composition root always supplies a real one rooted OUTSIDE every project's working tree.
   *   When omitted, `merge`/`checkout` skip the snapshot/stage capture entirely (their
   *   conflicted/clean outcomes are unaffected).
   */
  constructor(
    private readonly storageRoot: string,
    private readonly conflictStageStore: ConflictStageStore | undefined,
  ) {}

  /**
   * Records the pre-operation undo snapshot, when a {@link MergeConflictOps.conflictStageStore} was
   * configured. Called by {@link MergeConflictOps.merge}/{@link MergeConflictOps.checkout} before
   * any working-tree mutation, on BOTH the clean and conflicted paths, so every pull/switch leaves
   * an undo target.
   *
   * @param operationId - The operation this snapshot belongs to.
   * @param preOpHead - The local `HEAD` captured before any working-tree change.
   * @param branch - The branch the operation is running on.
   * @param wipCommit - The commit pinning the operation's MOVED uncommitted/live edits (the backup
   *   ref `refs/adc/undo/<operationId>` points at it), or omitted when the operation moved nothing.
   *   Recorded on a SECOND call, once the moved work exists and has been pinned — the initial
   *   pre-mutation call (the irreversibility guard) has no `wipCommit` yet, and overwriting the
   *   snapshot with it later is exactly the port's documented overwrite behavior.
   * @param sourceBranch - The branch `HEAD` was on when a BRANCH_SWITCH began, so a later undo can
   *   return to it WITHOUT moving the target branch's ref. Set only by {@link MergeConflictOps.checkout}
   *   when it ran from a named branch; omitted by a pull (which stays on one branch) and by a switch
   *   from a detached `HEAD` (no branch to return to), so their undo keeps the in-place reset.
   * @returns Success (a no-op) when no store is configured, or once recorded; a
   *   `GitCommandFailedError` when the store's write fails.
   */
  private async writeUndoSnapshot(
    operationId: GitOperationId,
    preOpHead: string,
    branch: string,
    wipCommit?: string,
    sourceBranch?: string,
  ): Promise<Result<void, GitCommandFailedError>> {
    if (!this.conflictStageStore) return { success: true, value: undefined };

    const written = await this.conflictStageStore.writeSnapshot(operationId, {
      preOpHead,
      branch,
      ...(wipCommit === undefined ? {} : { wipCommit }),
      ...(sourceBranch === undefined ? {} : { sourceBranch }),
    });
    if (!written.success) {
      return { success: false, error: new GitCommandFailedError('The pre-operation snapshot could not be recorded.') };
    }
    return { success: true, value: undefined };
  }

  /**
   * Points the never-lose-work backup ref `refs/adc/undo/<operationId>` at `commit`, making the
   * commit reachable so `git gc`/`git clean` can never collect the moved edits it captures while the
   * project waits for the user to act. `commit` is a code-resolved SHA (never user input); the ref
   * name lives in the private `refs/adc/` namespace this feature owns. Returns a result rather than
   * throwing so every caller can choose its own failure posture — see {@link pinWorkInProgress} for
   * the stash-resolution variant and the ordering the conflicted-switch path depends on.
   *
   * @param cwd - The project's working tree.
   * @param operationId - The operation whose backup ref to write.
   * @param commit - The commit SHA to pin.
   * @returns Success once the ref is written; a `GitCommandFailedError` if `git update-ref` fails.
   */
  private async pinBackupRef(
    cwd: string,
    operationId: GitOperationId,
    commit: string,
  ): Promise<Result<void, GitCommandFailedError>> {
    try {
      await runGitCommand(cwd, {
        command: 'update-ref',
        positionals: [`${BACKUP_REF_PREFIX}${operationId.value}`, commit],
      });
      return { success: true, value: undefined };
    } catch {
      return { success: false, error: new GitCommandFailedError('The moved local edits could not be preserved.') };
    }
  }

  /**
   * Enforces "at most one retained undo point per project, plus any recovery handle not yet
   * superseded" at the git-ref level (the namespace's retention rule — see `BACKUP_REF_PREFIX`):
   * called only ONCE
   * the current content op has ESTABLISHED its own durable undo point — on the clean-success path and
   * the conflict-detection path, AFTER this op's backup ref (its flush/stash commit, if any) is
   * pinned — never before the fallible merge/checkout. It then prunes every OTHER project undo point
   * — deleting each stale backup ref `refs/adc/undo/<opId>` and clearing that op's off-tree snapshot
   * — so undo points never accumulate unbounded. Deferring it past the fallible step is load-bearing:
   * a pull/switch that FAILS never reaches here, so a failed op can never delete the PRIOR op's undo
   * point without having established its own. Retention is enforced HERE, in the project's own repo
   * (`cwd`) where each op's backup ref lives, rather than by scanning the conflict-stage store (which
   * is keyed by operation under a shared root, NOT scoped per project).
   *
   * This is also where an older op's RECOVERY HANDLE — a backup ref with no snapshot behind it, pinned
   * because that op's moved work would otherwise have had no git handle at all — is finally retired.
   * That is deliberate and is the ONLY thing that keeps such handles from accumulating unbounded: it
   * happens only once a LATER op has established a complete undo point of its own, i.e. once the user
   * has demonstrably moved on, which is exactly the point at which a previous op's stash-pinned undo
   * ref is retired too. The belt-and-braces sweeper deliberately does NOT retire them (it reclaims only
   * refs older than the retained undo point), so the decision lives here, in one place.
   *
   * NEVER prunes when the current op recorded NO retained snapshot: with no
   * {@link MergeConflictOps.conflictStageStore} configured, {@link MergeConflictOps.writeUndoSnapshot}
   * is a no-op that still reports success, so the current op has a backup ref but no snapshot behind
   * it — deleting every OTHER ref then would leave the project with zero USABLE undo points (a later
   * `readSnapshot` returns null → `NothingToUndo`). This mirrors the sweeper's "keep everything when
   * no snapshot is confirmed" stance: with no store, prune NOTHING and let the belt-and-braces sweep
   * reconcile later. When a store IS configured, both callers only reach here AFTER a successful
   * `writeUndoSnapshot`, so the current op's snapshot is genuinely recorded and pruning the rest is safe.
   *
   * BEST-EFFORT by design, mirroring the swallow-on-failure posture the file uses for its other
   * convenience-ref writes: every failure — listing the refs, deleting one, or clearing its
   * snapshot — is swallowed so a prune can NEVER fail the pull/switch that triggered it. The current
   * op's own ref/snapshot (`keepOperationId`) is always guarded and left untouched, and only refs
   * under {@link BACKUP_REF_PREFIX} are ever touched.
   *
   * @param cwd - The project's working tree.
   * @param keepOperationId - The current op whose freshly-recorded undo point must be preserved.
   */
  private async pruneOtherBackupRefs(cwd: string, keepOperationId: GitOperationId): Promise<void> {
    // Only prune once the current op ACTUALLY recorded a retained snapshot. No store → the snapshot
    // write was a no-op, so this op's ref has nothing behind it; deleting the others would strip the
    // project of every usable undo point. Prune nothing and leave retention to the sweeper.
    if (!this.conflictStageStore) return;

    // One shared listing with the sweeper (see {@link listBackupReferenceOperationIds}); a listing failure
    // yields an empty list, so a prune failure can never fail the pull/switch.
    const operationIdValues = await listBackupReferenceOperationIds(cwd);
    for (const operationIdValue of operationIdValues) {
      // Never delete the current op's own undo point (the one just recorded). The shared listing
      // already drops any malformed (empty-suffix) ref name.
      if (operationIdValue === keepOperationId.value) continue;
      // Delete the ref and clear its snapshot as independent best-effort steps (see
      // {@link deleteBackupReferenceAndClearSnapshot}); no `onError`, so a single stale entry's failure
      // is silently swallowed here — a prune failure must never fail the pull/switch.
      await deleteBackupReferenceAndClearSnapshot(cwd, operationIdValue, this.conflictStageStore);
    }
  }

  /**
   * Best-effort cleanup for a pull/switch that FAILED after it began recording its own undo point:
   * deletes THIS op's backup ref `refs/adc/undo/<operationId>` and clears its conflict-stage
   * snapshot (via the shared {@link deleteBackupReferenceAndClearSnapshot} helper), so a failed op leaves
   * NO orphaned undo artifact for retention — the inline prune, the sweeper's keep-selection, or
   * undo Case B — to mistake for a live undo point. Called only from {@link MergeConflictOps.merge}/
   * {@link MergeConflictOps.checkout}'s failure paths; the succeeded/conflicted paths never reach it.
   *
   * Mirrors the swallow-on-failure posture the file uses for its other convenience-ref writes: never
   * throws, and never changes the failure the caller is already returning. A no-op snapshot clear
   * when no {@link MergeConflictOps.conflictStageStore} is configured (the helper skips the clear),
   * while the backup-ref delete still runs harmlessly.
   *
   * CALLER OBLIGATION — this is the whole feature's load-bearing rule. Deleting the backup ref is
   * only ever safe while the operation's moved/shelved work is reachable WITHOUT it. A caller must
   * therefore NOT call this once the ref has become the sole handle on that work — which for a
   * branch switch happens the moment the stash stack entry is gone, whether dropped after the
   * conflicted path pinned it or consumed by a successful `git stash pop`. In that state the ref is
   * the only thing keeping the user's uncommitted edits reachable and gc-ineligible, and the
   * working-tree copy is not durable (an undo's `reset --hard`/`checkout --force`, or the next edit,
   * replaces it). When in doubt, LEAK:
   * a stale ref/snapshot costs one later prune or sweeper pass, whereas a deleted last handle costs
   * the user their edits outright. The `backupReferenceIsRedundant` flag in
   * {@link MergeConflictOps.checkout} tracks exactly this; {@link MergeConflictOps.merge} needs no
   * such flag, because a pull's moved work is a COMMIT on the branch and stays reachable from `HEAD`
   * regardless of the ref.
   *
   * @param cwd - The project's working tree the backup ref lives in.
   * @param operationId - The failed operation whose orphaned undo artifacts to remove.
   */
  private async cleanupFailedOperationUndoPoint(cwd: string, operationId: GitOperationId): Promise<void> {
    await deleteBackupReferenceAndClearSnapshot(cwd, operationId.value, this.conflictStageStore);
  }

  /**
   * Resolves the shelved edits still on top of the stash stack (`stash@{0}`) to their stash commit
   * SHA and pins that commit under the backup ref via {@link pinBackupRef} — the never-lose-work
   * artifact for a CONFLICTED branch switch, whose moved edits live in a stash rather than a flush
   * commit. Called AFTER the conflicted pop (which leaves `stash@{0}` in place) and BEFORE the stack
   * entry is dropped, so a pin failure can keep the entry rather than lose the work. The clean-switch
   * path cannot use this — its successful `git stash pop` already consumed `stash@{0}` — so it
   * resolves the SHA before popping and pins it with {@link pinBackupRef} directly.
   *
   * @param cwd - The project's working tree.
   * @param operationId - The operation whose backup ref to write.
   * @returns The pinned stash commit SHA on success; a `GitCommandFailedError` when `stash@{0}` is
   *   absent/unresolvable or the ref write fails.
   */
  private async pinWorkInProgress(
    cwd: string,
    operationId: GitOperationId,
  ): Promise<Result<string, GitCommandFailedError>> {
    try {
      const stashRevResult = await runGitCommand(cwd, { command: 'rev-parse', positionals: ['stash@{0}'] });
      const stashCommit = readRevParseAnswer(stashRevResult.stdout);
      if (stashCommit.length === 0) {
        return { success: false, error: new GitCommandFailedError('The moved local edits could not be preserved.') };
      }
      const pinned = await this.pinBackupRef(cwd, operationId, stashCommit);
      if (!pinned.success) return pinned;
      return { success: true, value: stashCommit };
    } catch {
      return { success: false, error: new GitCommandFailedError('The moved local edits could not be preserved.') };
    }
  }

  /**
   * Captures every conflicting path's three-way stages (base/ours/theirs) into
   * {@link MergeConflictOps.conflictStageStore}, when one is configured — called by
   * {@link MergeConflictOps.merge}/{@link MergeConflictOps.checkout} AFTER the conflict is detected
   * but BEFORE the caller aborts it, while the unmerged index entries
   * `git show :1:/:2:/:3:<path>` reads from still exist.
   *
   * Each side's `:2:`/`:3:` stage is read optionally: a modify/delete (or rename/delete) conflict
   * has only ONE of them, and the absent side is captured as `null` (meaning "that side deleted the
   * file") rather than hard-failing the whole operation. Never throws: every failure (a stage read,
   * or the store's own write) is caught and turned into a `GitCommandFailedError` result, so the
   * caller can always run its abort in a `finally` around this call and still learn whether the
   * capture succeeded.
   *
   * @param workingDirectory - The working tree whose in-progress conflict to capture.
   * @param operationId - The conflicted operation these stages belong to.
   * @param conflicts - Every path left in conflict, with its binary classification.
   * @param sides - Which index stage is recorded as "ours". `'index'` (the default) keeps git's own
   *   assignment (stage 2 = ours, stage 3 = theirs). `'reapplied-work'` is for a pull re-applying
   *   the user's shelved uncommitted work onto the merged branch, where git puts the merged branch in
   *   stage 2 and the user's work in stage 3: the stages are swapped so that "ours" is the user's own
   *   version and "theirs" the incoming one, exactly as for a merge conflict of the same pull.
   * @returns Success (a no-op) when no store is configured, or once every path is captured; a
   *   `GitCommandFailedError` on the first read or write failure.
   */
  private async captureConflictStages(
    workingDirectory: string,
    operationId: GitOperationId,
    conflicts: readonly GitMergeConflictPath[],
    sides: 'index' | 'reapplied-work' = 'index',
  ): Promise<Result<void, GitCommandFailedError>> {
    if (!this.conflictStageStore) return { success: true, value: undefined };

    try {
      for (const conflict of conflicts) {
        // `git ls-files -u` authoritatively lists which stages exist for the path, so a genuinely
        // absent stage (that side deleted the file) is distinguished from a stage that exists but
        // fails to read. A present stage is read with a propagating read whose failure surfaces via
        // the catch below; only a truly absent stage becomes null. Swallowing every read failure as
        // null would misrecord a transient failure on a real content conflict as a deletion, and the
        // later resolution would drop the file the user meant to keep.
        const unmergedStages = await readUnmergedStages(workingDirectory, conflict.path);
        const base = await readOptionalBaseStage(workingDirectory, conflict.path);
        const stageTwo = unmergedStages.has(2) ? await readStageBytes(workingDirectory, 2, conflict.path) : null;
        const stageThree = unmergedStages.has(3) ? await readStageBytes(workingDirectory, 3, conflict.path) : null;
        const ours = sides === 'index' ? stageTwo : stageThree;
        const theirs = sides === 'index' ? stageThree : stageTwo;

        const written = await this.conflictStageStore.writeStages(operationId, conflict.path, {
          base,
          ours,
          theirs,
          isBinary: conflict.isBinary,
        });
        if (!written.success) {
          return { success: false, error: new GitCommandFailedError('The conflict could not be recorded.') };
        }
      }
      return { success: true, value: undefined };
    } catch {
      return { success: false, error: new GitCommandFailedError('The conflict could not be recorded.') };
    }
  }

  /**
   * Puts the project back exactly where a pull or switch found it: `HEAD` (and its branch ref) back
   * on `head`, and the shelved work back in the tree as uncommitted changes with its staging. Used
   * whenever an operation that already emptied the tree into a {@link WorkInProgress} cannot finish —
   * a conflict that must wait for the user, or a failure.
   *
   * @param cwd - The project's working tree.
   * @param head - The commit `HEAD` was on before the operation.
   * @param work - The shelved work, or null when there was none.
   * @throws {GitProcessError} If any `git` step fails.
   */
  private async putWorkBack(cwd: string, head: string, work: WorkInProgress | null): Promise<void> {
    await runGitCommand(cwd, { command: 'reset', flags: ['--hard'], positionals: [head] });
    if (work) await restoreWorkInProgress(cwd, work.commit);
  }

  /**
   * Runs a local three-way merge of the already-fetched `refs/remotes/origin/<branch>` into
   * `input.branch`, keeping the project's uncommitted work UNCOMMITTED — the behavior of
   * `git pull --autostash`. Touches no network.
   *
   * The working tree is the project's live content store, so it normally holds uncommitted work (a
   * closed document's last write-back, new or uploaded files, deletions, and the open documents'
   * live text passed in `input.flush`). None of it is ever committed by a pull — a commit is the
   * user's decision, and the next push would publish it. Instead (all in the project's own tree):
   *
   * 1. `preOpHead` becomes the operation's undo point, recorded pin-then-snapshot to keep "a retained
   *    snapshot never exists without its backup ref" (see `BACKUP_REF_PREFIX`). A failed base pin
   *    records no undo point and leaves the pull itself untouched; a store write failure after the
   *    pin rolls the ref back and fails closed. Every flush path is validated first with
   *    {@link staysInsideWorkingTree} — an unsafe one fails the pull before any write.
   * 2. The uncommitted work is shelved into a stash-shaped {@link WorkInProgress} commit (including
   *    what the user had staged) and the backup ref is MOVED onto it, so it is pinned before the tree
   *    is touched — a failed pin fails the pull with the tree and index exactly as they were. Only then
   *    is the tree reset to `preOpHead`. From that moment the ref is the work's only durable handle,
   *    so no failure path deletes it before the work is back in the tree.
   * 3. `git merge --no-edit refs/remotes/origin/<branch>` runs on the clean `HEAD`. A content conflict
   *    (the remote against the branch's own commits) has every path's three-way stages captured
   *    before `git merge --abort`.
   * 4. On a clean merge the shelved work is re-applied with the three-way merge `git stash apply`
   *    performs. An overlap with the remote is a real conflict, never a failure or a silent loss: its
   *    stages are captured with "ours" = the user's uncommitted version.
   * 5. On ANY conflict the project is put back exactly as it was ({@link putWorkBack}: `HEAD` on
   *    `preOpHead`, the work uncommitted, staging intact), so nothing the project holds moves while the
   *    user resolves, and `conflicted` is returned. On success the work stays uncommitted on top of the
   *    merge, with what was staged staged again.
   * 6. The landed change-set is the difference between ALL project content before (the shelved work's
   *    tree) and after — exactly what the remote changed, merged with the user's edits where both
   *    touched a file — so the user's own files are never echoed back as arriving.
   *
   * @param projectId - The project whose working tree to merge into.
   * @param input - The branch to merge into, the live-content flush list, and the operation id the
   *   undo snapshot and any captured conflict stages are keyed by.
   * @returns A {@link GitMergeOutcome} — `merged` (with the change-set) or `conflicted` (with the files
   *   left in conflict); a `GitCommandFailedError` only when a git command itself fails, a flush path
   *   is unsafe, the work cannot be pinned, or the stage-store capture fails. A conflict is an
   *   expected outcome, never an error.
   */
  async merge(projectId: ProjectId, input: GitMergeInput): Promise<Result<GitMergeOutcome, GitCommandFailedError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);

    for (const entry of input.flush) {
      if (!staysInsideWorkingTree(cwd, entry.path)) {
        return {
          success: false,
          error: new GitCommandFailedError('A flush entry path escapes the project working tree.'),
        };
      }
    }

    // Set once the tree has been emptied of the uncommitted work: from then until the work is back in
    // the tree, the backup ref is its ONLY durable handle, so every failure path must put the work back
    // first and must never delete the ref while that has not happened.
    let shelved: { readonly head: string; readonly work: WorkInProgress | null } | null = null;

    try {
      await recoverWorkOfInterruptedAttempt(cwd, input.operationId);

      const preOpHeadResult = await runGitCommand(cwd, { command: 'rev-parse', flags: ['HEAD'] });
      const preOpHead = readRevParseAnswer(preOpHeadResult.stdout);

      // Establish this op's undo point BEFORE any working-tree mutation: PIN the backup ref at
      // `preOpHead` FIRST, and write the snapshot ONLY once that pin succeeded (see
      // `BACKUP_REF_PREFIX`). Best-effort: `preOpHead` is reachable from HEAD, so a failed pin only
      // means this pull records no undo point and skips the prune below.
      let undoPointEstablished = false;
      const basePinned = await this.pinBackupRef(cwd, input.operationId, preOpHead);
      if (basePinned.success) {
        const snapshotWritten = await this.writeUndoSnapshot(input.operationId, preOpHead, input.branch);
        if (!snapshotWritten.success) {
          // Nothing has been shelved yet, so the ref names nothing but `preOpHead`: deleting it is safe.
          await this.cleanupFailedOperationUndoPoint(cwd, input.operationId);
          return snapshotWritten;
        }
        undoPointEstablished = true;
      }

      const work = await captureWorkInProgress(cwd, preOpHead, input.flush);
      if (work) {
        // Pinned UNCONDITIONALLY, even with no undo point to attach it to: the reset below discards the
        // tree's copy of the work, and without this ref nothing durable would hold it.
        const pinned = await this.pinBackupRef(cwd, input.operationId, work.commit);
        if (!pinned.success) {
          // The tree was never touched: put the user's staging back and fail with nothing moved.
          await runGitCommand(cwd, { command: 'read-tree', positionals: [work.indexTree] });
          await this.cleanupFailedOperationUndoPoint(cwd, input.operationId);
          return pinned;
        }
        if (undoPointEstablished) {
          // The ref has moved onto the work; the snapshot must name it too, or ref and snapshot
          // describe different commits and this op holds no coherent undo point (so no prune).
          const upgraded = await this.writeUndoSnapshot(input.operationId, preOpHead, input.branch, work.commit);
          undoPointEstablished = upgraded.success;
        }
      }
      shelved = { head: preOpHead, work };
      if (work) await runGitCommand(cwd, { command: 'reset', flags: ['--hard'], positionals: [preOpHead] });

      const remoteReference = `refs/remotes/origin/${input.branch}`;
      try {
        // A non-fast-forward merge records a merge commit, which needs a committer identity.
        await runGitCommand(cwd, {
          command: 'merge',
          flags: ['--no-edit'],
          positionals: [remoteReference],
          identity: SERVICE_COMMIT_IDENTITY,
        });
      } catch (error) {
        const conflicts = await readMergeConflicts(cwd);
        if (conflicts.length === 0) {
          // No unmerged paths → a genuine command failure (e.g. the ref does not exist).
          throw error;
        }
        let captured: Result<void, GitCommandFailedError> = { success: true, value: undefined };
        try {
          captured = await this.captureConflictStages(cwd, input.operationId, conflicts);
        } finally {
          await runGitCommand(cwd, { command: 'merge', flags: ['--abort'] });
        }
        return await this.finishConflictedPull(cwd, input.operationId, shelved, conflicts, captured, undoPointEstablished);
      }

      const postMergeHeadResult = await runGitCommand(cwd, { command: 'rev-parse', flags: ['HEAD'] });
      const postMergeHead = readRevParseAnswer(postMergeHeadResult.stdout);

      if (work) {
        const reapplyConflicts = await reapplyWorkInProgress(cwd, work);
        if (reapplyConflicts.length > 0) {
          // The remote and the user's uncommitted work changed the same lines: a real conflict.
          // `putWorkBack` (inside `finishConflictedPull`) discards the half-applied tree and the merge.
          const captured = await this.captureConflictStages(cwd, input.operationId, reapplyConflicts, 'reapplied-work');
          return await this.finishConflictedPull(
            cwd,
            input.operationId,
            shelved,
            reapplyConflicts,
            captured,
            undoPointEstablished,
          );
        }
        await reinstateStagedChanges(cwd, work, preOpHead);
      }

      const contentBefore = work ? work.tree : await resolveTree(cwd, preOpHead);
      const changes = await computeMergeChanges(cwd, contentBefore, await readProjectContentTree(cwd));

      // Every fallible step has succeeded: only NOW prune every OTHER project undo point, as the last
      // effectful step, so a pull whose tail fails leaves the prior op's undo point intact.
      if (undoPointEstablished) await this.pruneOtherBackupRefs(cwd, input.operationId);

      return { success: true, value: { status: 'merged', headCommit: postMergeHead, changes } };
    } catch {
      // A genuine failure (never a conflict, which returns above). Put the user's work back first; the
      // op's own half-recorded undo point is cleared only once the work is back in the tree (or was
      // never taken out of it) — before that the backup ref is its only handle, so it is LEAKED for a
      // later prune or the sweeper rather than deleted.
      if (shelved !== null) {
        try {
          await this.putWorkBack(cwd, shelved.head, shelved.work);
          shelved = null;
        } catch {
          // Leave `shelved` set: the ref must survive.
        }
      }
      if (shelved === null) await this.cleanupFailedOperationUndoPoint(cwd, input.operationId);
      return { success: false, error: new GitCommandFailedError('The merge could not be completed.') };
    }
  }

  /**
   * The common tail of both kinds of pull conflict (the remote against the branch's commits, or the
   * remote against the user's re-applied uncommitted work): puts the project back exactly as it was,
   * then either reports the conflict or — when its stages could not be captured — fails, clearing the
   * op's own undo point now that the work is safely back in the tree.
   *
   * @param cwd - The project's working tree.
   * @param operationId - Keys the undo point cleared when the capture failed, and the prune.
   * @param shelved - Where `HEAD` was and the work that was shelved.
   * @param conflicts - The conflicted paths to report.
   * @param captured - Whether their stages were captured.
   * @param undoPointEstablished - Whether this op holds a coherent undo point (gates the prune).
   * @returns The `conflicted` outcome, or the capture failure.
   * @throws {GitProcessError} If putting the work back fails, or anything after it does; the caller's
   *   failure path then puts the work back again (idempotent) before clearing anything.
   */
  private async finishConflictedPull(
    cwd: string,
    operationId: GitOperationId,
    shelved: { readonly head: string; readonly work: WorkInProgress | null },
    conflicts: readonly GitMergeConflictPath[],
    captured: Result<void, GitCommandFailedError>,
    undoPointEstablished: boolean,
  ): Promise<Result<GitMergeOutcome, GitCommandFailedError>> {
    await this.putWorkBack(cwd, shelved.head, shelved.work);
    if (!captured.success) {
      await this.cleanupFailedOperationUndoPoint(cwd, operationId);
      return captured;
    }
    // Only now has this op established its durable undo point: prune every OTHER one.
    if (undoPointEstablished) await this.pruneOtherBackupRefs(cwd, operationId);
    return { success: true, value: { status: 'conflicted', conflicts } };
  }

  /**
   * Switches the project's working tree to another local branch, carrying in-progress live edits
   * across the switch. Touches no network — a purely LOCAL operation, like {@link MergeConflictOps.merge}:
   * no egress, no credential. Follows the port's `checkout` adapter contract exactly, atomically:
   *
   * 1. Every `input.flush` entry's path is validated with {@link staysInsideWorkingTree} BEFORE any
   *    write — an unsafe path fails the whole switch closed, with no partial write.
   * 2. `preSwitchHead` (the source branch tip) is captured. Like
   *    {@link MergeConflictOps.merge}, the switch never commits on the source branch — the
   *    uncommitted work is carried across by a stash. It doubles as the operation's pre-operation undo point,
   *    recorded pin-then-snapshot exactly as {@link MergeConflictOps.merge} does (backup ref pinned at
   *    `preSwitchHead` FIRST, then {@link MergeConflictOps.writeUndoSnapshot}) so "a retained snapshot
   *    never exists without its backup ref" holds — on BOTH the clean and conflicted paths below, so
   *    every switch leaves an undo target. A failed base pin records no undo point (never a ref-less
   *    snapshot); the conflicted path below re-establishes one when it pins the shelved edits. Both
   *    paths still pin the SHELVED EDITS regardless, even with no undo point to attach them to: that
   *    leaves a backup ref with no snapshot behind it, which the namespace's rule explicitly allows as
   *    a RECOVERY HANDLE (see `BACKUP_REF_PREFIX`) — never losing the work outranks bookkeeping
   *    symmetry.
   * 3. When `input.stashLocal` is true, the project's uncommitted work — the flushed live text and
   *    everything else uncommitted — is shelved into a stash-shaped {@link WorkInProgress} commit that
   *    also records what the user had staged, put on the stash stack (`refs/stash`, exactly where
   *    `git stash push` would put it) and the tree reset; a project with nothing uncommitted shelves
   *    nothing, and the later pop is skipped. When it is false, each flush entry is only written and
   *    `git add`-ed.
   * 4. `git checkout <input.branch>` switches to the target branch (the branch is a positional after
   *    `--end-of-options`). A failure here — for example an unknown target branch — throws and
   *    becomes a generic `GitCommandFailedError`.
   * 5. When step 3 shelved work, `git stash pop` re-applies the shelved edits. A non-zero exit is EXPECTED
   *    when the edits collide with the target branch and is NOT immediately an error: unmerged paths
   *    are inspected ({@link readMergeConflicts}, classifying binary against the stash commit) — if
   *    there are none the exit was a genuine failure; if there are, every conflicting path's
   *    three-way stages are captured via {@link MergeConflictOps.captureConflictStages} — the
   *    unmerged index entries still exist at this point — BEFORE the working tree is restored to a
   *    clean checkout of the target branch (`git reset --hard`), leaving a defined, clean tree exactly
   *    as {@link MergeConflictOps.merge}'s `--abort` does. The shelved edits are NOT lost: before the
   *    stash stack entry is dropped they are pinned to a durable backup ref
   *    (`refs/adc/undo/<operationId>`, via {@link MergeConflictOps.pinWorkInProgress}) so they survive
   *    `git gc`/`git clean` and never depend on any editor still holding them — the drop runs ONLY
   *    once that pin succeeds. If the pin fails the stack entry is deliberately kept (nothing is
   *    dropped) and the operation fails, so the work is always recoverable. The `conflicted` outcome
   *    is returned — UNLESS the capture (or the pin) itself failed, in which case a
   *    `GitCommandFailedError` is returned instead, after the reset has restored a clean tree.
   * 6. On a clean switch the carried work stays uncommitted, with what was staged staged again, and
   *    `changes` is ALL project content before (the shelved work's tree) against ALL of it after: the
   *    target branch's own files, plus the user's edits merged into any file the branch also changed.
   *    The carried work itself is not reported — the project already holds it. An identical tree
   *    yields empty `changes`.
   *
   * Failure cleanup is CONDITIONAL, and deliberately so. Every failure path here can hand this op's
   * own half-recorded undo point to {@link MergeConflictOps.cleanupFailedOperationUndoPoint}, which
   * DELETES the backup ref — but only while `backupReferenceIsRedundant` still holds, i.e. while the
   * shelved edits are reachable without that ref. Once the stash stack entry is gone (dropped in step
   * 5 after the pin, or consumed by step 5's successful pop) the ref is the SOLE handle on the user's
   * uncommitted work — the working-tree copy is not durable (an undo or the next edit replaces it) —
   * so the cleanup is skipped and the ref is LEAKED for a later op's inline prune or the
   * sweeper to reclaim. Leaking is cheap; deleting a last handle is unrecoverable.
   *
   * @param projectId - The project whose working tree to switch.
   * @param input - The target branch, the live-content flush list, whether to carry local edits,
   *   and the operation id the undo snapshot and any captured conflict stages are keyed by.
   * @returns A {@link GitCheckoutOutcome} — `switched` with the resulting changes (empty when the
   *   tree is unchanged) or `conflicted` with the files the stash-pop left in conflict; a conflict is
   *   an expected outcome, never an error. Returns a `GitCommandFailedError` (generic message) only
   *   when the underlying git command itself fails, a flush path is unsafe, or the stage-store
   *   capture fails.
   */
  async checkout(
    projectId: ProjectId,
    input: GitCheckoutInput,
  ): Promise<Result<GitCheckoutOutcome, GitCommandFailedError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);

    for (const entry of input.flush) {
      if (!staysInsideWorkingTree(cwd, entry.path)) {
        return {
          success: false,
          error: new GitCommandFailedError('A flush entry path escapes the project working tree.'),
        };
      }
    }

    // Whether `refs/adc/undo/<operationId>` is still merely a CONVENIENCE — i.e. whether this op's
    // moved work is reachable without it — and therefore whether a failure path below may hand the
    // ref to {@link cleanupFailedOperationUndoPoint}, which DELETES it. It starts redundant: the base
    // pin only names `preSwitchHead`, which the source branch already holds. It stops being redundant
    // the moment this switch's shelved edits lose their independent handle — when the conflicted path
    // drops the stash stack entry after pinning it, or when a successful `git stash pop` consumes
    // that entry — because from then on the ref is the ONLY thing keeping the user's uncommitted work
    // reachable and gc-ineligible, while the working-tree copy is not durable (an undo's
    // `reset --hard`/`checkout --force`, or the next edit, replaces it). Declared OUTSIDE the `try` so
    // the outer `catch` — the exact line the historic data-loss bug lived on — can read it and make
    // the safe/unsafe split explicit rather than inferred: when it is false, LEAK the ref and let a
    // later op's inline prune or the belt-and-braces sweeper reclaim it once it is genuinely
    // redundant.
    let backupReferenceIsRedundant = true;

    try {
      const preSwitchHeadResult = await runGitCommand(cwd, { command: 'rev-parse', flags: ['HEAD'] });
      const preSwitchHead = readRevParseAnswer(preSwitchHeadResult.stdout);
      // The branch `HEAD` is on BEFORE the checkout — the source branch to return to when this switch
      // is later undone. `git checkout <input.branch>` below moves `HEAD` to the target branch, so
      // recording it now is the only chance to know where to go back to; a switch's conflict leaves
      // `HEAD` sitting on the target, and a plain `reset --hard <preSwitchHead>` there would move the
      // TARGET branch's ref onto the source tip (corrupting it and orphaning the target's own
      // commits). A detached `HEAD` reports the literal `HEAD` from `--abbrev-ref`, so none is
      // recorded; the undo then falls back to the in-place reset. That fallback is safe ONLY because a
      // switch never runs from a detached HEAD here (the working tree is always on the domain's
      // current branch) — a genuinely detached source would reintroduce the target-ref corruption
      // above, so this invariant, not the reset itself, is what makes the fallback correct.
      const sourceBranchResult = await runGitCommand(cwd, { command: 'rev-parse', flags: ['--abbrev-ref', 'HEAD'] });
      const sourceBranchName = readRevParseAnswer(sourceBranchResult.stdout);
      const sourceBranch = sourceBranchName.length > 0 && sourceBranchName !== 'HEAD' ? sourceBranchName : undefined;
      // preSwitchHead IS the pre-operation head (a switch never commits on the source
      // branch — the uncommitted work is are carried across by a stash instead), so it doubles as the
      // undo snapshot's `preOpHead`, recorded on BOTH the clean and conflicted paths below.
      //
      // Establish this switch's undo point in the same pin-then-snapshot order `merge` uses, so the
      // "a retained snapshot never exists without its backup ref" rule holds: PIN the backup ref at
      // `preSwitchHead` FIRST, and write the snapshot ONLY once that pin succeeded — a snapshot with no
      // backup ref would never be listed by ref-driven retention and would leak forever. Best-effort:
      // `preSwitchHead` is already reachable, so a failed pin means this switch records no undo point
      // (`undoPointEstablished` stays false, the snapshot and the prune below are skipped) but never
      // tears the switch down. The conflicted path re-pins the shelved edits and re-writes the snapshot
      // below, re-establishing the undo point even if this base pin failed; the clean path re-pins them
      // too, as a bare recovery handle when there is no undo point left to attach them to.
      let undoPointEstablished = false;
      const basePinned = await this.pinBackupRef(cwd, input.operationId, preSwitchHead);
      if (basePinned.success) {
        const snapshotWritten = await this.writeUndoSnapshot(
          input.operationId,
          preSwitchHead,
          input.branch,
          undefined,
          sourceBranch,
        );
        if (!snapshotWritten.success) {
          // The snapshot write failed after the base ref was pinned: delete that ref so neither half
          // of the undo point is left behind, then fail the switch exactly as before. Nothing has been
          // flushed, stashed or checked out yet, so the ref names nothing but `preSwitchHead` and
          // deleting it cannot lose work (`backupReferenceIsRedundant` is necessarily still true).
          await this.cleanupFailedOperationUndoPoint(cwd, input.operationId);
          return snapshotWritten;
        }
        undoPointEstablished = true;
      }

      // The flush covers only OPEN documents; the rest of the project's uncommitted work (a closed
      // document's last write-back, new or uploaded files, deletions) is in this same working tree.
      // Shelve ALL of it, together with what the user had staged, into a stash-shaped commit and put
      // it on the stash stack — exactly what `git stash push` would do, except that the index is
      // recorded as the user left it rather than with everything staged, so an undo can give the
      // staging back too. Otherwise `git checkout` either refuses (it would overwrite the work) or
      // carries it across unpinned.
      let work: WorkInProgress | null = null;
      if (input.stashLocal) {
        work = await captureWorkInProgress(cwd, preSwitchHead, input.flush);
        if (work) {
          await runGitCommand(cwd, {
            command: 'update-ref',
            flags: ['--create-reflog', '-m', 'Uncommitted work carried across a branch switch'],
            positionals: ['refs/stash', work.commit],
          });
          await runGitCommand(cwd, { command: 'reset', flags: ['--hard'] });
        }
      } else {
        for (const entry of input.flush) {
          await writeFile(path.join(cwd, entry.path), entry.content, 'utf8');
          await runGitCommand(cwd, { command: 'add', positionals: [entry.path] });
        }
      }
      const stashed = work !== null;

      await runGitCommand(cwd, { command: 'checkout', positionals: [input.branch] });

      // The stash commit capturing the shelved edits, resolved while `stash@{0}` still exists —
      // BEFORE the pop below either consumes it (clean) or leaves it in place (conflicted). It is the
      // branch switch's never-lose-work artifact, pinned under the backup ref on whichever path runs.
      let stashCommit: string | undefined;
      if (stashed) {
        const stashRevResult = await runGitCommand(cwd, { command: 'rev-parse', positionals: ['stash@{0}'] });
        stashCommit = readRevParseAnswer(stashRevResult.stdout);
        try {
          await runGitCommand(cwd, { command: 'stash', flags: ['pop'] });
          // The pop SUCCEEDED, so it consumed `stash@{0}`: the shelved edits now exist only as
          // uncommitted working-tree content plus the (still dangling) `stashCommit`. From this line
          // on, the backup ref — moved onto `stashCommit` below — is the sole durable handle on that
          // work, so no failure path may delete it. This is the tail whose historic loss was total:
          // any throw below reached the outer `catch`, which deleted the ref, and the worker's old
          // destructive per-job clean-start then wiped the popped edits from the tree as well.
          backupReferenceIsRedundant = false;
        } catch (error) {
          // A failed pop is a content conflict only if it left unmerged paths; otherwise it is a
          // genuine command failure. The stash commit (`stash@{0}`, kept by the failed pop) is the
          // "theirs" side for the binary classification, mirroring how a merge uses `MERGE_HEAD`.
          const conflicts = await readMergeConflicts(cwd, 'stash@{0}');
          if (conflicts.length === 0) {
            throw error;
          }

          // Capture every conflicting path's three-way stages BEFORE the reset/pin/drop — all run in
          // a `finally` so a capture failure can never leave the tree dirty or the stash mishandled.
          let captured: Result<void, GitCommandFailedError> = { success: true, value: undefined };
          // The pin's outcome is read AFTER the `finally`: it decides both the drop (below) and
          // whether this operation can safely report a conflict at all.
          let wipPin: Result<string, GitCommandFailedError> = {
            success: false,
            error: new GitCommandFailedError('The moved local edits could not be preserved.'),
          };
          try {
            captured = await this.captureConflictStages(cwd, input.operationId, conflicts);
          } finally {
            // Restore a clean checkout of the target branch (`reset --hard` leaves the same defined,
            // clean tree `merge --abort` does). It does NOT touch the stash stack, so `stash@{0}`
            // still resolves for the pin below.
            await runGitCommand(cwd, { command: 'reset', flags: ['--hard'] });

            // Never `stash drop` the shelved edits outright — that is the historic data-loss site.
            // Instead PIN them first (resolve `stash@{0}` and point the backup ref at it), and drop
            // the stack entry ONLY once the object is ref-pinned. Ordering is load-bearing: pin
            // succeeds → drop the now-redundant stack entry; pin fails → keep the stack entry so the
            // moved work is never lost, and let the operation fail below through the same failure
            // path a capture failure uses. The edits survive with zero editor dependence either way.
            wipPin = await this.pinWorkInProgress(cwd, input.operationId);
            if (wipPin.success) {
              // From here the backup ref is LOAD-BEARING: the stack entry it made redundant is about
              // to go, leaving the ref as the sole handle on the shelved edits. Marked BEFORE the
              // drop, so even a drop that throws out of this `finally` reaches the outer `catch` with
              // the ref already protected.
              backupReferenceIsRedundant = false;
              await runGitCommand(cwd, { command: 'stash', flags: ['drop'] });
            }
          }
          if (!captured.success) {
            // The capture failed after the reset restored a clean tree: this op is a FAILURE, so clear
            // its own orphaned snapshot/backup ref rather than leaving a half-recorded undo point
            // behind — but ONLY while doing so cannot lose work. When the pin above succeeded, the
            // stash stack entry was dropped and `refs/adc/undo/<operationId>` is the ONLY remaining
            // handle on the user's moved edits: deleting it here would make them unreachable and
            // gc-eligible, which is precisely the loss this feature exists to prevent. So leave BOTH
            // the ref and the snapshot naming its `wipCommit` in place and let retention reclaim them
            // later; a leaked undo point is cheap, a destroyed one is not.
            if (backupReferenceIsRedundant) await this.cleanupFailedOperationUndoPoint(cwd, input.operationId);
            return captured;
          }
          if (!wipPin.success) {
            // The shelved edits could not be pinned (the stack entry was kept, so the work survives
            // independently of any ref — `backupReferenceIsRedundant` is necessarily still true here),
            // but this op is a FAILURE: clear its own orphaned snapshot/backup ref. Guarded by the
            // same flag as every other cleanup site so the rule is enforced in one place.
            if (backupReferenceIsRedundant) await this.cleanupFailedOperationUndoPoint(cwd, input.operationId);
            return wipPin;
          }

          // Record the pinned commit as the snapshot's `wipCommit` so a later undo/recovery has the
          // handle, carrying the `sourceBranch` through so the undo returns to it. Best-effort: the
          // edits are already ref-pinned above, so a snapshot re-write failure never loses them and
          // must not fail the (correctly conflicted) operation. This pin+snapshot re-establishes a
          // complete undo point even if the base pin above had failed; if the write below fails too,
          // the pinned ref remains as a bare recovery handle, which is what the namespace's rule
          // allows for (see `BACKUP_REF_PREFIX`).
          //
          // `undoPointEstablished` tracks THIS write's outcome rather than being set blindly:
          // the flag means "this op has BOTH a backup ref AND a snapshot that matches it", and the
          // prune below acts on it. The ref now points at the pinned `wipCommit`; if the snapshot
          // naming it could not be written, this op has no coherent undo point, and pruning every
          // OTHER op's would leave the project with a ref whose snapshot is missing — zero usable
          // undo points, the exact case {@link pruneOtherBackupRefs} documents itself as guarding
          // against. Skipping the prune only leaks the other ops' undo points for retention to
          // reclaim later.
          const wipSnapshotWritten = await this.writeUndoSnapshot(
            input.operationId,
            preSwitchHead,
            input.branch,
            wipPin.value,
            sourceBranch,
          );
          undoPointEstablished = wipSnapshotWritten.success;

          // Only now has this switch established its durable undo point (its shelved edits pinned
          // under the backup ref): prune every OTHER project undo point. Deferred to here — never
          // before the fallible checkout/pop — so a switch that FAILS leaves the prior op's undo
          // point intact. Best-effort; never fails the (correctly conflicted) operation.
          if (undoPointEstablished) await this.pruneOtherBackupRefs(cwd, input.operationId);

          return { success: true, value: { status: 'conflicted', conflicts } };
        }
      }

      // A clean pop re-applied the shelved edits into the target working tree (they are also returned
      // in the change-set below, so the domain persists them). When something WAS shelved, the stash
      // commit (`stashCommit`) is the switch's moved work, and the successful pop has already consumed
      // the stash stack entry that held it — so `stashCommit` is now DANGLING, reachable only through
      // the working-tree copy, which is not durable (an undo's `checkout --force`, or the next edit,
      // replaces it). PIN the backup ref onto it (moving it off the base
      // `preSwitchHead`, which the source branch still holds anyway) so the moved work stays
      // recoverable from git independent of any editor — symmetric with the pull and conflicted-switch
      // paths, and closing the quiet clean-switch loss.
      //
      // The pin is UNCONDITIONAL on `undoPointEstablished`, deliberately. When the base pin failed
      // this op has no snapshot, and pinning here leaves a backup ref with none behind it — but that
      // one-directional state is exactly what the namespace's rule allows for (see
      // `BACKUP_REF_PREFIX`): a RECOVERY HANDLE, not an undo point. Refusing to pin would instead
      // leave the user's moved edits with NO git handle at all, which is unrecoverable — and a lost
      // undo point is always cheaper than lost work. The conflicted path above pins on exactly the
      // same terms. No snapshot is written to promote that handle into a full undo point: a failed
      // base pin means the ref database itself was misbehaving moments ago, and claiming an undo
      // point here would re-arm the prune below — deleting the PRIOR op's genuine, working undo point
      // on the strength of this degraded one. The handle keeps the work; the prior undo point keeps
      // working.
      //
      // Best-effort: the edits are already applied and reported, so a failed pin never fails a clean
      // switch; a switch that shelved nothing needs no pin at all (there is no dangling commit, and
      // the base pin already covers `preSwitchHead`).
      if (stashCommit !== undefined) {
        const pinned = await this.pinBackupRef(cwd, input.operationId, stashCommit);
        if (pinned.success && undoPointEstablished) {
          // Same rule as the pull's flush-commit upgrade: `undoPointEstablished` means "a backup ref
          // AND a snapshot that matches it", so it tracks this write's outcome instead of staying
          // blindly true. The ref has just moved onto `stashCommit`; a failed snapshot write leaves
          // ref and snapshot describing different commits, so the prune below is skipped rather than
          // deleting every OTHER op's undo point on the strength of an incoherent one — the ref stays
          // as a recovery handle either way.
          const upgraded = await this.writeUndoSnapshot(
            input.operationId,
            preSwitchHead,
            input.branch,
            stashCommit,
            sourceBranch,
          );
          undoPointEstablished = upgraded.success;
        }
      }

      // The carried work stays the user's own uncommitted work on the target branch, staged as it was.
      if (work) await reinstateStagedChanges(cwd, work, preSwitchHead);

      const postSwitchHeadResult = await runGitCommand(cwd, { command: 'rev-parse', flags: ['HEAD'] });
      const postSwitchHead = readRevParseAnswer(postSwitchHeadResult.stdout);

      // What changed for the project is ALL its content before (the shelved work's tree) against ALL of
      // it now: the target branch's own files, plus the user's edits merged into any file the branch
      // also changed. The carried work itself is not arriving — the project already holds it — so it
      // must not be reported (an untracked file reported as "added" made the reconciler warn that the
      // path was already occupied). Without carried work, the source tip is the "before".
      const contentBefore = work ? work.tree : await resolveTree(cwd, preSwitchHead);
      const changes = await computeMergeChanges(cwd, contentBefore, await readProjectContentTree(cwd));

      // The switch landed cleanly and every fallible step above (staging the re-applied edits, the
      // rev-parse, the change-set computation) has already succeeded: only NOW has this op
      // established its durable undo point (its shelved edits, if any, pinned above). Prune every
      // OTHER project undo point as the LAST effectful step before returning — deferred past every
      // step that can still throw, so a switch whose post-checkout tail FAILS never reaches this line
      // and leaves the prior op's undo point intact. Guarded on `undoPointEstablished` (a failed base
      // pin leaves this op no undo point to keep). Best-effort; never fails the switch (see
      // {@link pruneOtherBackupRefs}).
      if (undoPointEstablished) await this.pruneOtherBackupRefs(cwd, input.operationId);

      return { success: true, value: { status: 'switched', headCommit: postSwitchHead, changes } };
    } catch {
      // A genuine failure (never a conflict, which returns above): best-effort clear THIS op's own
      // orphaned undo artifacts — its conflict-stage snapshot and its backup ref — so a failed switch
      // leaves nothing for retention to mistake for a live undo point. The prune above never ran on
      // this path, so the PRIOR op's undo point is untouched.
      //
      // The cleanup is CONDITIONAL, and this is the line the historic data-loss bug lived on:
      // - Safe (`backupReferenceIsRedundant`): the failure happened early — before anything was
      //   stashed, or while the stash stack entry still holds the shelved edits (a failed checkout, a
      //   failed pop, a conflicted pop whose pin failed). The ref names nothing the repo does not
      //   already hold, so removing the half-recorded undo point loses nothing.
      // - Unsafe: the stash stack entry is gone — consumed by a successful pop, or dropped after the
      //   conflicted path pinned it — so the ref is the ONLY handle on the user's uncommitted work,
      //   and the working-tree copy is not durable (an undo or the next edit replaces it). Deleting
      //   the ref here would destroy the work outright, so LEAK it (and its snapshot)
      //   instead and let a later op's inline prune or the sweeper reclaim it.
      if (backupReferenceIsRedundant) await this.cleanupFailedOperationUndoPoint(cwd, input.operationId);
      return { success: false, error: new GitCommandFailedError('The branch switch could not be completed.') };
    }
  }

  /**
   * Completes a previously-aborted conflicted `PULL` by re-running it with every conflict's chosen
   * resolution, keeping the user's uncommitted work uncommitted exactly as {@link MergeConflictOps.merge}
   * does. Touches no network.
   *
   * A conflicted pull leaves the project exactly as it was, so the tree holds the user's uncommitted
   * work — including anything edited while the conflict waited. Ordering:
   *
   * 1. {@link recoverInterruptedGitState} (belt-and-braces: it only clears crashed git state, never
   *    content), then capture `preHead`.
   * 2. Shelve the uncommitted work into a {@link WorkInProgress} and MOVE the operation's backup ref
   *    onto it (updating the snapshot's `wipCommit` to match) BEFORE resetting the tree, so a crash
   *    from here on can never lose it and an abort restores what the user has now. A failed pin fails
   *    the resolve with the tree and index untouched.
   * 3. `git merge --no-edit <remote>`. When that reproduces the original conflict, each resolution
   *    is applied (`ours`/`theirs` via `git checkout --ours/--theirs` + `git add`, the deleted side via
   *    `git rm`, `merged` via the bytes {@link ConflictStageStore.readMerged} recorded) and the
   *    resolving merge commit is taken under {@link SERVICE_COMMIT_IDENTITY}; a path still unmerged
   *    returns `stillConflicted`. A clean merge (the remote resolved itself) needs nothing applied.
   * 4. Re-apply the shelved work. Paths where it overlaps the remote are resolved from the same
   *    choices, with "ours" meaning the user's own version (see `captureConflictStages`'s
   *    `'reapplied-work'`); a path the user was never asked about (it only became a conflict once an
   *    earlier resolution was committed) keeps the user's version — the incoming change is in the
   *    commit, so nothing is lost and the difference shows as an uncommitted change. The work stays
   *    uncommitted, with what was staged staged again.
   * 5. The change-set is ALL project content before (the shelved work's tree) against ALL of it after.
   *
   * Any failure — and `stillConflicted` — puts the project back exactly as it was before this call
   * (`HEAD` on `preHead`, the work uncommitted), so the awaiting operation stays untouched and
   * retryable.
   *
   * @param projectId - The project whose working tree to complete the merge in.
   * @param input - The branch, the operation id (keys the conflict-stage-store reads for a
   *   `merged` resolution), and every conflicting file's chosen resolution.
   * @returns A {@link GitResolveMergeOutcome}; a `GitCommandFailedError` (generic message) when the
   *   underlying git command fails, the work cannot be pinned, no conflict-stage store is configured
   *   for a `merged` resolution, or its recorded bytes are missing.
   */
  async resolveMerge(
    projectId: ProjectId,
    input: GitResolveMergeInput,
  ): Promise<Result<GitResolveMergeOutcome, GitCommandFailedError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);
    // Set once the tree has been emptied of the work; every exit from then on puts it back first.
    let shelved: { readonly head: string; readonly work: WorkInProgress | null } | null = null;

    try {
      await recoverInterruptedGitState(cwd);
      await recoverWorkOfInterruptedAttempt(cwd, input.operationId);

      const preHeadResult = await runGitCommand(cwd, { command: 'rev-parse', flags: ['HEAD'] });
      const preHead = readRevParseAnswer(preHeadResult.stdout);

      const work = await captureWorkInProgress(cwd, preHead, []);
      if (work) {
        const pinned = await this.pinBackupRef(cwd, input.operationId, work.commit);
        if (!pinned.success) {
          await runGitCommand(cwd, { command: 'read-tree', positionals: [work.indexTree] });
          return pinned;
        }
        await this.recordResolveWorkInProgress(input.operationId, work.commit);
      }
      shelved = { head: preHead, work };
      if (work) await runGitCommand(cwd, { command: 'reset', flags: ['--hard'], positionals: [preHead] });

      const remoteReference = `refs/remotes/origin/${input.branch}`;
      let reproducedConflict = false;
      try {
        await runGitCommand(cwd, {
          command: 'merge',
          flags: ['--no-edit'],
          positionals: [remoteReference],
          identity: SERVICE_COMMIT_IDENTITY,
        });
      } catch (error) {
        const conflicts = await readMergeConflicts(cwd);
        if (conflicts.length === 0) {
          // No unmerged paths → a genuine command failure (e.g. the tracking ref no longer exists).
          throw error;
        }
        reproducedConflict = true;
      }

      if (reproducedConflict) {
        const stillConflicted = await this.applyResolutionsOrAbort(cwd, input);
        if (stillConflicted) {
          await this.putWorkBack(cwd, preHead, work);
          shelved = null;
          return { success: true, value: stillConflicted };
        }

        await runGitCommand(cwd, { command: 'commit', flags: ['--no-edit'], identity: SERVICE_COMMIT_IDENTITY });
      }

      const headCommitResult = await runGitCommand(cwd, { command: 'rev-parse', flags: ['HEAD'] });
      const headCommit = readRevParseAnswer(headCommitResult.stdout);

      if (work) {
        const reapplyConflicts = await reapplyWorkInProgress(cwd, work);
        const unresolved = await this.applyReappliedWorkResolutions(cwd, input, reapplyConflicts);
        if (unresolved.length > 0) {
          await this.putWorkBack(cwd, preHead, work);
          shelved = null;
          return { success: true, value: { status: 'stillConflicted', conflicts: unresolved } };
        }
        await reinstateStagedChanges(cwd, work, preHead);
      }

      const contentBefore = work ? work.tree : await resolveTree(cwd, preHead);
      const changes = await computeMergeChanges(cwd, contentBefore, await readProjectContentTree(cwd));
      return { success: true, value: { status: 'resolved', headCommit, changes } };
    } catch {
      if (shelved !== null) {
        await this.putWorkBack(cwd, shelved.head, shelved.work).catch(() => undefined);
      }
      return { success: false, error: new GitCommandFailedError('The merge could not be completed.') };
    }
  }

  /**
   * Points the resolving pull's snapshot at the work a resolve run just pinned, so the operation's
   * undo point keeps naming the commit its backup ref holds (an abort or undo then restores what the
   * user had when they completed). Best-effort: the ref already holds the work, and an operation with
   * no snapshot (no store, or none recorded) has nothing to update.
   */
  private async recordResolveWorkInProgress(operationId: GitOperationId, workCommit: string): Promise<void> {
    if (!this.conflictStageStore) return;
    const snapshot = await this.conflictStageStore.readSnapshot(operationId);
    if (!snapshot.success || snapshot.value === null) return;
    await this.conflictStageStore.writeSnapshot(operationId, { ...snapshot.value, wipCommit: workCommit });
  }

  /**
   * Resolves the paths where re-applying the user's shelved work onto the completed merge conflicted.
   * Git puts the merged branch in stage 2 and the work in stage 3 here, so the user's choices map
   * swapped: `ours` ("yours") takes stage 3, `theirs` ("incoming") stage 2, and `merged` the recorded
   * bytes. A chosen side that deleted the file accepts the deletion. Every path is guarded with
   * {@link staysInsideWorkingTree} first.
   *
   * A path with no recorded choice is only acceptable when the user was never asked about it — it
   * became a conflict only once an earlier resolution was committed, so no stages were captured for
   * it — and then keeps the user's own version. A path the user WAS asked about (its stages are
   * recorded, or there is no store to tell) but that has no choice is a caller error, reported back
   * rather than decided here.
   *
   * @returns The asked-about paths left without a choice (nothing was applied for them); empty when
   *   every conflict was resolved.
   * @throws {Error} If a path escapes the tree, or a `merged` choice has no recorded bytes; the caller's
   *   failure path puts the project back as it was.
   * @throws {GitProcessError} If a `git` step fails.
   */
  private async applyReappliedWorkResolutions(
    cwd: string,
    input: GitResolveMergeInput,
    conflicts: readonly GitMergeConflictPath[],
  ): Promise<GitMergeConflictPath[]> {
    const unresolved: GitMergeConflictPath[] = [];
    for (const conflict of conflicts) {
      if (!staysInsideWorkingTree(cwd, conflict.path)) {
        throw new Error('A resolution path escapes the project working tree.');
      }
      const recorded = input.resolutions.find((resolution) => resolution.path === conflict.path)?.resolution;
      if (recorded === undefined && (await this.wasAskedAbout(input.operationId, conflict.path))) {
        unresolved.push(conflict);
        continue;
      }
      const choice = recorded ?? 'ours';
      if (choice === 'merged') {
        await this.writeMergedResolution(cwd, input.operationId, conflict.path);
        continue;
      }
      const stage = choice === 'ours' ? 3 : 2;
      const unmergedStages = await readUnmergedStages(cwd, conflict.path);
      if (unmergedStages.has(stage)) {
        await runGitCommand(cwd, {
          command: 'checkout',
          flags: [stage === 2 ? '--ours' : '--theirs'],
          positionals: [conflict.path],
        });
        await runGitCommand(cwd, { command: 'add', positionals: [conflict.path] });
      } else {
        await runGitCommand(cwd, { command: 'rm', flags: ['--quiet'], positionals: [conflict.path] });
      }
    }
    return unresolved;
  }

  /** Whether the user was shown `filePath` as a conflict of this operation (its stages were captured). */
  private async wasAskedAbout(operationId: GitOperationId, filePath: string): Promise<boolean> {
    if (!this.conflictStageStore) return true;
    const stages = await this.conflictStageStore.readStages(operationId, filePath);
    return !stages.success || stages.value !== null;
  }

  /**
   * Writes the hand-merged bytes recorded for `filePath` into the tree and stages them.
   *
   * @throws {Error} If no store is configured or no bytes were recorded for the path.
   */
  private async writeMergedResolution(cwd: string, operationId: GitOperationId, filePath: string): Promise<void> {
    if (!this.conflictStageStore) {
      throw new Error('No conflict stage store is configured to read the merged content from.');
    }
    const merged = await this.conflictStageStore.readMerged(operationId, filePath);
    if (!merged.success || merged.value === null) {
      throw new Error(`No merged content was recorded for '${filePath}'.`);
    }
    await writeFile(path.join(cwd, filePath), merged.value);
    await runGitCommand(cwd, { command: 'add', positionals: [filePath] });
  }

  /**
   * Applies every resolution onto the just-reproduced conflicted merge, then verifies no unmerged
   * path remains. Returns the `stillConflicted` outcome (after aborting) when one does; returns
   * null — meaning the caller should proceed straight to `git commit` — when every path is clean.
   *
   * Any throw while applying a resolution (or checking the remaining unmerged set) runs `git merge
   * --abort` before rethrowing, so {@link MergeConflictOps.resolveMerge}'s own `catch` always finds
   * a clean tree.
   *
   * @param cwd - The project's working tree.
   * @param input - The branch, operation id, and every conflicting file's chosen resolution.
   * @returns The `stillConflicted` outcome when a path remains unmerged; null when every path is
   *   clean and the caller should commit.
   */
  private async applyResolutionsOrAbort(
    cwd: string,
    input: GitResolveMergeInput,
  ): Promise<GitResolveMergeOutcome | null> {
    try {
      for (const resolution of input.resolutions) {
        // Guard the caller-supplied path before any write, exactly as the sibling write methods
        // (commit/amend/merge/checkout/discardChanges) do: the `merged` branch writes bytes to
        // `cwd/<path>` directly, so a `..` segment must never reach the filesystem. A throw here runs
        // the method's `git merge --abort` and surfaces as resolveMerge's generic failure.
        if (!staysInsideWorkingTree(cwd, resolution.path)) {
          throw new Error('A resolution path escapes the project working tree.');
        }
        if (resolution.resolution === 'merged') {
          await this.writeMergedResolution(cwd, input.operationId, resolution.path);
        } else {
          // The chosen side may be the one that DELETED the file (a modify/delete conflict), whose
          // stage is absent from the reproduced index — `git checkout --ours/--theirs` would fail
          // outright. Read which unmerged stages exist for the path and, when the chosen side's is
          // absent, honor the resolution as "accept the deletion" via `git rm` instead of a
          // checkout+add of a stage that is not there.
          const unmergedStages = await readUnmergedStages(cwd, resolution.path);
          const chosenStage = resolution.resolution === 'ours' ? 2 : 3;
          if (unmergedStages.has(chosenStage)) {
            await runGitCommand(cwd, {
              command: 'checkout',
              flags: [`--${resolution.resolution}`],
              positionals: [resolution.path],
            });
            await runGitCommand(cwd, { command: 'add', positionals: [resolution.path] });
          } else {
            await runGitCommand(cwd, { command: 'rm', positionals: [resolution.path] });
          }
        }
      }

      const remaining = await readMergeConflicts(cwd);
      if (remaining.length > 0) {
        await runGitCommand(cwd, { command: 'merge', flags: ['--abort'] });
        return { status: 'stillConflicted', conflicts: remaining };
      }
      return null;
    } catch (error) {
      await runGitCommand(cwd, { command: 'merge', flags: ['--abort'] }).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Restores the project to the EXACT state an operation's pre-operation undo snapshot records,
   * undoing a pull or switch — whether it left the project `AWAITING_CONFLICT` or already landed
   * cleanly. Touches no network.
   *
   * 1. `HEAD` goes back, KIND-AWARE, because a branch switch leaves `HEAD` on the TARGET branch while a
   *    pull stays on one branch. When the snapshot carries a `sourceBranch` other than the current one
   *    (a switch being undone), `git checkout --force <sourceBranch>` returns to it WITHOUT moving any
   *    other branch's ref — a `reset --hard <preOpHead>` there would move the TARGET branch's ref onto
   *    the source tip, corrupting it. Otherwise (a pull) `git reset --hard <preOpHead>` restores in
   *    place.
   * 2. When the snapshot pins the operation's uncommitted work (`wipCommit`), that work is put back as
   *    UNCOMMITTED changes exactly as it was — tracked modifications, deletions, untracked files, and
   *    what was staged (see {@link restoreWorkInProgress}). Files created since the operation that the
   *    snapshot knows nothing about are left alone, as git leaves untracked files; edits made since the
   *    operation to files it does know are replaced by the snapshot's version, as for any undo.
   * 3. The returned change-set is ALL project content before the restore against ALL of it after, so
   *    every restored uncommitted file whose content differs from what the project held is landed, and
   *    nothing that did not change is echoed back. For an operation that never landed anything
   *    (`input.landed === false`: one still awaiting conflict resolution), "before" is the content the
   *    snapshot pins rather than the tree, since the project's content never moved.
   *
   * The returned `branch` is the branch `HEAD` ends on, so the caller can set the repository link's
   * `currentBranch` back to it.
   *
   * @param projectId - The project whose working tree to restore.
   * @param input - The operation whose snapshot to restore to, and whether its change-set was landed.
   * @returns A {@link GitRestoreOutcome}; a `GitCommandFailedError` (generic message) when no
   *   conflict-stage store is configured, no snapshot is recorded for the operation, its recorded
   *   commit is no longer resolvable, or the underlying git command fails.
   */
  async restoreToSnapshot(
    projectId: ProjectId,
    input: GitRestoreToSnapshotInput,
  ): Promise<Result<GitRestoreOutcome, GitCommandFailedError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);

    if (!this.conflictStageStore) {
      return { success: false, error: new GitCommandFailedError('No conflict stage store is configured.') };
    }

    try {
      const snapshot = await this.conflictStageStore.readSnapshot(input.operationId);
      if (!snapshot.success) return snapshot;
      if (snapshot.value === null) {
        return {
          success: false,
          error: new GitCommandFailedError('No pre-operation snapshot is recorded for this operation.'),
        };
      }

      const currentBranchResult = await runGitCommand(cwd, { command: 'rev-parse', flags: ['--abbrev-ref', 'HEAD'] });
      const currentBranchName = readRevParseAnswer(currentBranchResult.stdout);

      const { sourceBranch, preOpHead, wipCommit } = snapshot.value;
      const pinnedContent = wipCommit ?? preOpHead;
      const contentBefore =
        input.landed === false ? await resolveTree(cwd, pinnedContent) : await readProjectContentTree(cwd);

      const revertsSwitch = sourceBranch !== undefined && sourceBranch !== currentBranchName;
      await (revertsSwitch
        ? runGitCommand(cwd, { command: 'checkout', flags: ['--force'], positionals: [sourceBranch] })
        : runGitCommand(cwd, { command: 'reset', flags: ['--hard'], positionals: [preOpHead] }));
      if (wipCommit !== undefined) await restoreWorkInProgress(cwd, wipCommit);

      const restoredBranch = revertsSwitch ? sourceBranch : currentBranchName;
      const changes = await computeMergeChanges(cwd, contentBefore, await readProjectContentTree(cwd));
      return { success: true, value: { headCommit: preOpHead, branch: restoredBranch, changes } };
    } catch {
      return { success: false, error: new GitCommandFailedError('The working tree could not be restored.') };
    }
  }
}
