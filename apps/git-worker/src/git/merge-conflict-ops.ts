import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ChangedSinceOperationError,
  GitCommandFailedError,
  LandingUnfinishedError,
  RepositoryHasReservedNamesError,
  type ConflictStageStore,
  type ConflictUndoSnapshot,
  type GitCheckoutInput,
  type GitCheckoutOutcome,
  type GitInterruptedOperation,
  type GitMergeInput,
  type GitMergeOutcome,
  type GitOperationId,
  type GitOperationOutcomeState,
  type GitResolveMergeInput,
  type GitResolveMergeOutcome,
  type GitResolveSwitchInput,
  type GitRestoreOutcome,
  type GitRestoreToSnapshotInput,
  type ProjectId,
  type Result,
} from '@asciidocollab/domain';
import { BACKUP_REF_PREFIX, deleteBackupReferenceAndClearSnapshot, listBackupReferenceOperationIds } from './backup-references.js';
import { ConflictNotRecordedError } from './combined-merge.js';
import { readProjectContentTree, resolveTree } from './content-trees.js';
import {
  checkOutBranch,
  ensureLocalBranch,
  readCurrentBranch,
  readRevParseAnswer,
  refuseReservedNames,
  refuseReservedNamesOnBranch,
  staysInsideWorkingTree,
} from './git-command-helpers.js';
import { describeChangesSince } from './later-work.js';
import { computeMergeChanges } from './merge-changes.js';
import {
  finishOrAsk,
  priorStateOf,
  resumeInterrupted,
  rollBack,
  takeResultBack,
  type FinishedOperation,
  type IncomingSide,
  type InterruptedOperation,
  type OperationContext,
} from './operation-landing.js';
import { runGitCommand } from './run-git-command.js';
import {
  captureWorkInProgress,
  clearShelvedWork,
  reapplyWorkInProgress,
  recoverWorkOfInterruptedAttempt,
  reinstateStagedChanges,
  restoreWorkInProgress,
  type WorkInProgress,
} from './work-in-progress.js';
import { hasUnmergedEntries, recoverInterruptedGitState, resolveWorkingTreePath, stageFlushedFiles } from './working-tree.js';
import { confirmClaim } from '../claim.js';

/** Said when a conflict's sides could not be kept, which leaves nothing to resolve it from. */
const CONFLICT_NOT_RECORDED_MESSAGE = 'The conflict could not be recorded.';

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
   * @param inProgress - Whether the operation is about to rearrange the working tree; the next write
   *   without it, or the recorded outcome, says that it is done.
   * @returns Success (a no-op) when no store is configured, or once recorded; a
   *   `GitCommandFailedError` when the store's write fails.
   */
  private async writeUndoSnapshot(
    operationId: GitOperationId,
    preOpHead: string,
    branch: string,
    wipCommit?: string,
    sourceBranch?: string,
    inProgress = false,
  ): Promise<Result<void, GitCommandFailedError>> {
    if (!this.conflictStageStore) return { success: true, value: undefined };

    const written = await this.conflictStageStore.writeSnapshot(operationId, {
      preOpHead,
      branch,
      ...(wipCommit === undefined ? {} : { wipCommit }),
      ...(sourceBranch === undefined ? {} : { sourceBranch }),
      ...(inProgress ? { inProgress } : {}),
    });
    if (!written.success) {
      return { success: false, error: new GitCommandFailedError('The pre-operation snapshot could not be recorded.') };
    }
    return { success: true, value: undefined };
  }

  /**
   * Records on the operation's undo snapshot how the operation left the project (see
   * {@link ConflictUndoSnapshot.result}). Best-effort: without the record a later undo is refused
   * rather than risked, which is never a reason to fail the operation itself.
   */
  private async recordOutcome(operationId: GitOperationId, result: GitOperationOutcomeState): Promise<void> {
    if (!this.conflictStageStore) return;
    const snapshot = await this.conflictStageStore.readSnapshot(operationId);
    if (!snapshot.success || snapshot.value === null) return;
    await this.conflictStageStore.writeSnapshot(operationId, { ...priorStateOf(snapshot.value), result });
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
   * 3. `git merge --no-edit refs/remotes/origin/<branch>` runs on the clean `HEAD`.
   * 4. On a clean merge the shelved work is re-applied with the three-way merge `git stash apply`
   *    performs; it stays uncommitted on top of the merge, with what was staged staged again.
   * 5. When either step conflicts, the project is put back exactly as it was ({@link putWorkBack}:
   *    `HEAD` on `preOpHead`, the work uncommitted, staging intact), so nothing the project holds moves
   *    while the user resolves. The conflicts are then worked out by merging everything the project
   *    holds with the remote at once ({@link finishOrAsk}), so every colliding file is reported
   *    together, with the user's complete present version as "ours". Should the uncommitted work have
   *    settled all of them already, the pull lands.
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
      const resumed = await this.resume(projectId, input.operationId);
      if (resumed) return { success: true, value: { status: 'merged', headCommit: resumed.headCommit, changes: resumed.changes } };

      // Before anything is written: what would land inside `.git` or `.collab` is refused outright.
      await refuseReservedNames(cwd, `refs/remotes/origin/${input.branch}`);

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

      const remoteReference = `refs/remotes/origin/${input.branch}`;
      const work = await captureWorkInProgress(cwd, preOpHead, input.flush, remoteReference);
      if (work) {
        // Pinned UNCONDITIONALLY, even with no undo point to attach it to: the reset below discards the
        // tree's copy of the work, and without this ref nothing durable would hold it.
        const pinned = await this.pinBackupRef(cwd, input.operationId, work.commit);
        if (!pinned.success) {
          // Neither the tree nor what is staged was touched: fail with nothing moved.
          await this.cleanupFailedOperationUndoPoint(cwd, input.operationId);
          return pinned;
        }
      }
      if (undoPointEstablished) {
        // The ref now names the work (if any); the snapshot must as well, or the two describe different
        // commits and this op holds no coherent undo point (so no prune). Marked as in progress, so that
        // a run after a crash knows the tree may be half-way.
        const upgraded = await this.writeUndoSnapshot(
          input.operationId, preOpHead, input.branch, work?.commit, undefined, true,
        );
        undoPointEstablished = upgraded.success;
      }
      shelved = { head: preOpHead, work };
      if (work) await clearShelvedWork(cwd, preOpHead, work);

      try {
        // A non-fast-forward merge records a merge commit: the pulling user's, like any commit they make.
        await runGitCommand(cwd, {
          command: 'merge',
          flags: ['--no-edit', '--no-overwrite-ignore'],
          positionals: [remoteReference],
          identity: input.author,
        });
      } catch (error) {
        // No unmerged paths → a genuine command failure (e.g. the ref does not exist).
        if (!(await hasUnmergedEntries(cwd))) throw error;
        await runGitCommand(cwd, { command: 'merge', flags: ['--abort'] });
        await this.putWorkBack(cwd, preOpHead, work);
        shelved = null;
        return await this.pausePull(projectId, input);
      }

      const postMergeHeadResult = await runGitCommand(cwd, { command: 'rev-parse', flags: ['HEAD'] });
      const postMergeHead = readRevParseAnswer(postMergeHeadResult.stdout);

      if (work) {
        if (!(await reapplyWorkInProgress(cwd, work))) {
          // The remote and the user's uncommitted work changed the same lines: a real conflict. This
          // discards the half-applied tree and the merge.
          await this.putWorkBack(cwd, preOpHead, work);
          shelved = null;
          return await this.pausePull(projectId, input);
        }
        await reinstateStagedChanges(cwd, work.indexTree, preOpHead);
      }

      const contentBefore = work ? work.tree : await resolveTree(cwd, preOpHead);
      const contentTree = await readProjectContentTree(cwd, [contentBefore]);
      const changes = await computeMergeChanges(cwd, contentBefore, contentTree);

      // Every fallible step has succeeded: only NOW prune every OTHER project undo point, as the last
      // effectful step, so a pull whose tail fails leaves the prior op's undo point intact.
      if (undoPointEstablished) {
        await this.recordOutcome(input.operationId, { headCommit: postMergeHead, contentTree });
        await this.pruneOtherBackupRefs(cwd, input.operationId);
      }

      return { success: true, value: { status: 'merged', headCommit: postMergeHead, changes } };
    } catch (error) {
      // Thrown before anything was written or pinned.
      if (error instanceof RepositoryHasReservedNamesError) return { success: false, error };
      // The project is half-way between two states, with what it takes to get out of there recorded.
      if (error instanceof LandingUnfinishedError) return { success: false, error };
      // A genuine failure (never a conflict, which returns above). Put the user's work back first; the
      // op's own half-recorded undo point is cleared only once the work is back in the tree (or was
      // never taken out of it) — before that the backup ref is its only handle, so it stays, and running
      // the operation again puts the work back from it.
      if (shelved !== null) {
        try {
          await this.putWorkBack(cwd, shelved.head, shelved.work);
          shelved = null;
        } catch {
          return { success: false, error: new LandingUnfinishedError() };
        }
      }
      await this.cleanupFailedOperationUndoPoint(cwd, input.operationId);
      return { success: false, error: new GitCommandFailedError('The merge could not be completed.') };
    }
  }

  /**
   * Finishes or takes back what an earlier run of the operation left half-done, for a caller about to run
   * it. See `GitMutationPort.finishInterrupted` for the contract.
   *
   * @param projectId - The project the operation belongs to.
   * @param operationId - The operation about to run.
   * @returns What became of it, or null when there is nothing to pick up; a `GitCommandFailedError` when the
   *   project could not be brought into either state.
   */
  async finishInterrupted(
    projectId: ProjectId,
    operationId: GitOperationId,
  ): Promise<Result<GitInterruptedOperation | null, GitCommandFailedError>> {
    try {
      const pickedUp = await this.pickUp(projectId, operationId);
      if (pickedUp?.status !== 'finished') return { success: true, value: pickedUp };
      const { status, headCommit, changes } = pickedUp;
      return { success: true, value: { status, headCommit, changes } };
    } catch {
      return { success: false, error: new GitCommandFailedError('An interrupted operation could not be recovered.') };
    }
  }

  /** The outcome of an earlier run of the same operation that had finished in git, or null when it runs now. */
  private async resume(projectId: ProjectId, operationId: GitOperationId): Promise<FinishedOperation | null> {
    const pickedUp = await this.pickUp(projectId, operationId);
    return pickedUp?.status === 'finished' ? pickedUp : null;
  }

  /** Picks up what an earlier run of the same operation left half-done because it failed or its worker died. */
  private async pickUp(projectId: ProjectId, operationId: GitOperationId): Promise<InterruptedOperation | null> {
    const context = this.contextFor(projectId, operationId);
    const snapshot = await this.conflictStageStore?.readSnapshot(operationId);
    if (snapshot?.success && snapshot.value !== null) return resumeInterrupted(context);
    await recoverWorkOfInterruptedAttempt(context.cwd, operationId);
    return null;
  }

  /** Reports a pull's conflicts with the project back as it was, or lands it when none is left to ask about. */
  private async pausePull(
    projectId: ProjectId,
    input: GitMergeInput,
  ): Promise<Result<GitMergeOutcome, GitCommandFailedError>> {
    const context = this.contextFor(projectId, input.operationId);
    try {
      const finished = await finishOrAsk(context, { kind: 'pull', branch: input.branch, author: input.author }, []);
      if (!('open' in finished)) {
        await this.pruneOtherBackupRefs(context.cwd, input.operationId);
        return { success: true, value: { status: 'merged', headCommit: finished.headCommit, changes: finished.changes } };
      }
      if (finished.undoPointRecorded) await this.pruneOtherBackupRefs(context.cwd, input.operationId);
      return { success: true, value: { status: 'conflicted', conflicts: finished.open } };
    } catch (error) {
      if (!(error instanceof ConflictNotRecordedError)) throw error;
      // The work is back in the tree, so the op's own undo point is redundant.
      await this.cleanupFailedOperationUndoPoint(context.cwd, input.operationId);
      return { success: false, error: new GitCommandFailedError(CONFLICT_NOT_RECORDED_MESSAGE) };
    }
  }

  /**
   * Switches the project's working tree to another local branch, carrying in-progress live edits
   * across the switch. Touches no network — a purely LOCAL operation, like {@link MergeConflictOps.merge},
   * with no egress and no credential. Follows the port's `checkout` adapter contract exactly, atomically:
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
   * 4. The target branch is checked out ({@link checkOutBranch}). A failure here — for example an unknown
   *    target branch — throws and becomes a generic `GitCommandFailedError`.
   * 5. When step 3 shelved work, `git stash pop` re-applies the shelved edits. A non-zero exit is EXPECTED
   *    when the edits collide with the target branch and is NOT an error: the project is put back
   *    exactly as it was ({@link rollBack}: on the source branch, the work uncommitted, staging intact),
   *    so nobody works on a half-switched project while the conflict waits, and the colliding files are
   *    reported with their three-way sides recorded ({@link finishOrAsk}; "ours" is the target branch,
   *    "theirs" the user's work). Completing it ({@link MergeConflictOps.resolveSwitch}) does the whole
   *    switch again with the answers. If the sides can not be recorded the operation fails.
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
    // Set once the tree may no longer be as it was found, so that a failure puts it back.
    let found: ConflictUndoSnapshot | null = null;

    try {
      const resumed = await this.resume(projectId, input.operationId);
      if (resumed) return { success: true, value: { status: 'switched', headCommit: resumed.headCommit, changes: resumed.changes } };

      // Before anything is written: a branch that would land inside `.git` or `.collab` is refused.
      await refuseReservedNamesOnBranch(cwd, input.branch);
      // A branch only the remote has gets its local counterpart first: everything below works with that.
      await ensureLocalBranch(cwd, input.branch);

      const preSwitchHeadResult = await runGitCommand(cwd, { command: 'rev-parse', flags: ['HEAD'] });
      const preSwitchHead = readRevParseAnswer(preSwitchHeadResult.stdout);
      // The branch `HEAD` is on BEFORE the checkout — the source branch to return to when this switch
      // is later undone. `git checkout <input.branch>` below moves `HEAD` to the target branch, so
      // recording it now is the only chance to know where to go back to; a switch's conflict leaves
      // `HEAD` sitting on the target, and a plain `reset --hard <preSwitchHead>` there would move the
      // TARGET branch's ref onto the source tip (corrupting it and orphaning the target's own
      // commits). A detached `HEAD` is on no branch, so none is
      // recorded; the undo then falls back to the in-place reset. That fallback is safe ONLY because a
      // switch never runs from a detached HEAD here (the working tree is always on the domain's
      // current branch) — a genuinely detached source would reintroduce the target-ref corruption
      // above, so this invariant, not the reset itself, is what makes the fallback correct.
      const sourceBranch = (await readCurrentBranch(cwd)) ?? undefined;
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
        work = await captureWorkInProgress(cwd, preSwitchHead, input.flush, `refs/heads/${input.branch}`);
        found = {
          preOpHead: preSwitchHead,
          branch: input.branch,
          ...(work === null ? {} : { wipCommit: work.commit }),
          ...(sourceBranch === undefined ? {} : { sourceBranch }),
        };
        // Pinned before the tree is touched, so a run after a crash finds the work. Best-effort: the
        // stash entry below holds it too.
        const pinned = work ? await this.pinBackupRef(cwd, input.operationId, work.commit) : basePinned;
        if (undoPointEstablished) {
          const upgraded =
            pinned.success &&
            (await this.writeUndoSnapshot(input.operationId, preSwitchHead, input.branch, work?.commit, sourceBranch, true));
          undoPointEstablished = upgraded !== false && upgraded.success;
        }
        if (work) {
          await runGitCommand(cwd, {
            command: 'update-ref',
            flags: ['--create-reflog', '-m', 'Uncommitted work carried across a branch switch'],
            positionals: ['refs/stash', work.commit],
          });
          await clearShelvedWork(cwd, preSwitchHead, work);
        }
      } else {
        for (const entry of input.flush) {
          await confirmClaim();
          await writeFile(path.join(cwd, entry.path), entry.content, 'utf8');
        }
        await stageFlushedFiles(cwd, input.flush.map((entry) => entry.path));
      }
      const stashed = work !== null;

      await checkOutBranch(cwd, input.branch);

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
          // genuine command failure.
          if (!(await hasUnmergedEntries(cwd))) throw error;
          // While the user resolves, the project stays exactly as it was: on the source branch, with the
          // work in place. The failed pop kept its stash entry, which goes only once the work is back.
          await rollBack(this.contextFor(projectId, input.operationId), found ?? { preOpHead: preSwitchHead, branch: input.branch });
          found = null;
          return await this.pauseSwitch(projectId, input);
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
            // Still in progress: what the switch changed is recorded only at the end.
            true,
          );
          undoPointEstablished = upgraded.success;
        }
      }

      // The carried work stays the user's own uncommitted work on the target branch, staged as it was.
      if (work) await reinstateStagedChanges(cwd, work.indexTree, preSwitchHead);

      const postSwitchHeadResult = await runGitCommand(cwd, { command: 'rev-parse', flags: ['HEAD'] });
      const postSwitchHead = readRevParseAnswer(postSwitchHeadResult.stdout);

      // What changed for the project is ALL its content before (the shelved work's tree) against ALL of
      // it now: the target branch's own files, plus the user's edits merged into any file the branch
      // also changed. The carried work itself is not arriving — the project already holds it — so it
      // must not be reported (an untracked file reported as "added" made the reconciler warn that the
      // path was already occupied). Without carried work, the source tip is the "before".
      const contentBefore = work ? work.tree : await resolveTree(cwd, preSwitchHead);
      const contentTree = await readProjectContentTree(cwd, [contentBefore]);
      const changes = await computeMergeChanges(cwd, contentBefore, contentTree);

      // The switch landed cleanly and every fallible step above (staging the re-applied edits, the
      // rev-parse, the change-set computation) has already succeeded: only NOW has this op
      // established its durable undo point (its shelved edits, if any, pinned above). Prune every
      // OTHER project undo point as the LAST effectful step before returning — deferred past every
      // step that can still throw, so a switch whose post-checkout tail FAILS never reaches this line
      // and leaves the prior op's undo point intact. Guarded on `undoPointEstablished` (a failed base
      // pin leaves this op no undo point to keep). Best-effort; never fails the switch (see
      // {@link pruneOtherBackupRefs}).
      if (undoPointEstablished) {
        await this.recordOutcome(input.operationId, { headCommit: postSwitchHead, contentTree });
        await this.pruneOtherBackupRefs(cwd, input.operationId);
      }

      return { success: true, value: { status: 'switched', headCommit: postSwitchHead, changes } };
    } catch (error) {
      // Thrown before anything was written or pinned.
      if (error instanceof RepositoryHasReservedNamesError) return { success: false, error };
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
      // Before either, the project goes back to how the switch found it. Should that fail too, nothing is
      // cleaned up: the ref and snapshot are then the way back, which running the operation again takes.
      const restored = found === null || (await rollBack(this.contextFor(projectId, input.operationId), found).then(() => true, () => false));
      if (!restored) return { success: false, error: new LandingUnfinishedError() };
      if (backupReferenceIsRedundant) await this.cleanupFailedOperationUndoPoint(cwd, input.operationId);
      return { success: false, error: new GitCommandFailedError('The branch switch could not be completed.') };
    }
  }

  /** Reports a switch's conflicts with the project back on its source branch, or lands it when none is left. */
  private async pauseSwitch(
    projectId: ProjectId,
    input: GitCheckoutInput,
  ): Promise<Result<GitCheckoutOutcome, GitCommandFailedError>> {
    const context = this.contextFor(projectId, input.operationId);
    try {
      const finished = await finishOrAsk(context, { kind: 'switch', branch: input.branch }, []);
      if (!('open' in finished)) {
        await this.pruneOtherBackupRefs(context.cwd, input.operationId);
        return { success: true, value: { status: 'switched', headCommit: finished.headCommit, changes: finished.changes } };
      }
      if (finished.undoPointRecorded) await this.pruneOtherBackupRefs(context.cwd, input.operationId);
      return { success: true, value: { status: 'conflicted', conflicts: finished.open } };
    } catch (error) {
      if (error instanceof LandingUnfinishedError) return { success: false, error };
      const message =
        error instanceof ConflictNotRecordedError ? CONFLICT_NOT_RECORDED_MESSAGE : 'The branch switch could not be completed.';
      return { success: false, error: new GitCommandFailedError(message) };
    }
  }

  /**
   * Completes a conflicted `PULL` with the choices made for its files. Touches no network.
   *
   * The paused project is exactly as it was, so its tree holds the user's uncommitted work, including
   * anything edited while the conflict waited. All of it is combined with the remote in one merge in
   * git's object database, the answers are applied, and only a complete result reaches the tree (see
   * {@link finishOrAsk}): the merge commit under `input.author`, with the uncommitted work still
   * uncommitted on top. An answer counts only for the text it was given for. When somebody edited the
   * file since, or an edit made meanwhile collides as well, `stillConflicted` names the files to ask
   * about (again) with their present sides recorded, and the project stays untouched.
   *
   * A completion cut short earlier is picked up first (see {@link resumeInterrupted}).
   *
   * @param projectId - The project whose working tree to complete the merge in.
   * @param input - The branch, the operation, the choices, and who completes it.
   * @returns A {@link GitResolveMergeOutcome}; a `GitCommandFailedError` (generic message) when a git
   *   command fails, the work can not be pinned, or a hand-merged text is missing.
   */
  async resolveMerge(
    projectId: ProjectId,
    input: GitResolveMergeInput,
  ): Promise<Result<GitResolveMergeOutcome, GitCommandFailedError>> {
    return this.complete(
      projectId,
      input,
      async () => ({ kind: 'pull', branch: input.branch, author: input.author }),
      'The merge could not be completed.',
    );
  }

  /**
   * Completes a conflicted `BRANCH_SWITCH` with the choices made for its files, the same way
   * {@link MergeConflictOps.resolveMerge} completes a pull: the project ends on the target branch with
   * all of its uncommitted work re-applied, still uncommitted, and the change-set is everything that
   * differs from before, not just the files that were in conflict.
   *
   * @param projectId - The project whose switch to complete.
   * @param input - The operation and the choices.
   * @returns As {@link MergeConflictOps.resolveMerge}; also a `GitCommandFailedError` when no snapshot
   *   names the target branch.
   */
  async resolveSwitch(
    projectId: ProjectId,
    input: GitResolveSwitchInput,
  ): Promise<Result<GitResolveMergeOutcome, GitCommandFailedError>> {
    return this.complete(
      projectId,
      input,
      async () => {
        const snapshot = await this.conflictStageStore?.readSnapshot(input.operationId);
        if (!snapshot?.success || snapshot.value === null) throw new Error('No snapshot names the target branch.');
        return { kind: 'switch', branch: snapshot.value.branch };
      },
      'The branch switch could not be completed.',
    );
  }

  private async complete(
    projectId: ProjectId,
    input: GitResolveSwitchInput,
    readIncoming: () => Promise<IncomingSide>,
    failureMessage: string,
  ): Promise<Result<GitResolveMergeOutcome, GitCommandFailedError>> {
    const context = this.contextFor(projectId, input.operationId);
    try {
      await recoverInterruptedGitState(context.cwd);
      const pickedUp = await resumeInterrupted(context);
      const finished =
        pickedUp?.status === 'finished' ? pickedUp : await finishOrAsk(context, await readIncoming(), input.resolutions);
      if ('open' in finished) return { success: true, value: { status: 'stillConflicted', conflicts: finished.open } };
      const { headCommit, branch, changes } = finished;
      return { success: true, value: { status: 'resolved', headCommit, branch, changes } };
    } catch {
      // With a result still recorded, the project is half-way between two states.
      const snapshot = await this.conflictStageStore?.readSnapshot(input.operationId);
      if (snapshot?.success && snapshot.value?.result !== undefined) return { success: false, error: new LandingUnfinishedError() };
      return { success: false, error: new GitCommandFailedError(failureMessage) };
    }
  }

  private contextFor(projectId: ProjectId, operationId: GitOperationId): OperationContext {
    return { cwd: resolveWorkingTreePath(this.storageRoot, projectId), operationId, store: this.conflictStageStore };
  }

  /**
   * Restores the project to the state an operation's pre-operation undo snapshot records, undoing a
   * pull or switch — whether it already completed or is still `AWAITING_CONFLICT`. Touches no network,
   * and never throws away work done since:
   *
   * - A COMPLETED operation is undone only while the branch, `HEAD` and all project content are exactly
   *   what the operation left ({@link ConflictUndoSnapshot.result}); anything else is refused, before
   *   anything is touched, with what happened since. That the undo began is recorded on the snapshot
   *   first, so one that was cut short can be run again: it finishes and reports the same change-set.
   * - An ABANDONED one (`input.landed === false`) always goes through: see {@link MergeConflictOps.abandon}
   *   for how work done while it was paused is kept.
   *
   * The restore itself ({@link rollBack}) is KIND-AWARE, because a branch switch leaves `HEAD` on the
   * TARGET branch while a pull stays on one branch. When the snapshot carries a `sourceBranch` (a switch
   * being undone), `HEAD` returns to it WITHOUT moving any branch's ref; otherwise (a pull) the branch
   * goes back to `preOpHead`. The operation's shelved uncommitted work (`wipCommit`) comes back as
   * UNCOMMITTED changes exactly as it was — tracked modifications, deletions, untracked files, and what
   * was staged. The change-set is ALL project content before the restore against ALL of it after.
   *
   * @param projectId - The project whose working tree to restore.
   * @param input - The operation whose snapshot to restore to, and whether it completed.
   * @returns A {@link GitRestoreOutcome}, whose `branch` is the branch `HEAD` ends on; a
   *   `ChangedSinceOperationError` when work done since would be lost; a `GitCommandFailedError`
   *   (generic message) when no conflict-stage store is configured, no snapshot is recorded for the
   *   operation, its recorded commit is no longer resolvable, or the underlying git command fails; a
   *   `LandingUnfinishedError` when a completed operation is half undone and this has to run again.
   */
  async restoreToSnapshot(
    projectId: ProjectId,
    input: GitRestoreToSnapshotInput,
  ): Promise<Result<GitRestoreOutcome, GitCommandFailedError | ChangedSinceOperationError>> {
    if (!this.conflictStageStore) {
      return { success: false, error: new GitCommandFailedError('No conflict stage store is configured.') };
    }

    try {
      const stored = await this.conflictStageStore.readSnapshot(input.operationId);
      if (!stored.success) return stored;
      if (stored.value === null) {
        return {
          success: false,
          error: new GitCommandFailedError('No pre-operation snapshot is recorded for this operation.'),
        };
      }
      const snapshot = stored.value;
      if (input.landed !== false) return await this.undoCompleted(this.contextFor(projectId, input.operationId), snapshot);
      return await this.abandon(this.contextFor(projectId, input.operationId), snapshot);
    } catch {
      return { success: false, error: new GitCommandFailedError('The working tree could not be restored.') };
    }
  }

  /**
   * Undoes an operation that completed, refusing when anything happened since it did. One that had begun
   * already is finished: what differs from the operation's result then is that undo's own doing, or an edit
   * made meanwhile, which stays.
   */
  private async undoCompleted(
    context: OperationContext,
    snapshot: ConflictUndoSnapshot,
  ): Promise<Result<GitRestoreOutcome, GitCommandFailedError | ChangedSinceOperationError>> {
    const { cwd, operationId, store } = context;
    const { preOpHead, sourceBranch, wipCommit, result } = snapshot;
    if (result === undefined) return { success: false, error: ChangedSinceOperationError.because('unknown') };
    const restoredBranch = sourceBranch ?? snapshot.branch;

    const branch = (await readCurrentBranch(cwd)) ?? 'HEAD';
    const headCommit = await readHeadCommit(cwd);
    // A recorded tree that can no longer be read still says, by its name, that something is different.
    const contentTree = await readProjectContentTree(cwd, [result.contentTree]).catch(() => readProjectContentTree(cwd));
    const isUndisturbed =
      snapshot.undoing === true
        ? [snapshot.branch, restoredBranch].includes(branch) && [result.headCommit, preOpHead].includes(headCommit)
        : branch === snapshot.branch && headCommit === result.headCommit && contentTree === result.contentTree;
    if (!isUndisturbed) {
      const branchChanged = branch !== snapshot.branch;
      const since = await describeChangesSince(cwd, { result, branchChanged, headCommit, contentTree });
      return { success: false, error: new ChangedSinceOperationError(since) };
    }

    // Whatever can be found missing has to be before the first file changes.
    await resolveTree(cwd, wipCommit ?? preOpHead);
    const undoing = { ...snapshot, undoing: true };
    const recorded = await store?.writeSnapshot(operationId, undoing);
    if (recorded && !recorded.success) return recorded;
    try {
      await rollBack(context, snapshot, undoing);
      const changes = await computeMergeChanges(cwd, result.contentTree, await readProjectContentTree(cwd, [result.contentTree]));
      return { success: true, value: { headCommit: preOpHead, branch: restoredBranch, changes } };
    } catch {
      return { success: false, error: new LandingUnfinishedError() };
    }
  }

  /**
   * Abandons a pull or switch paused on conflicts. Pausing left the project as it was, so its tree holds
   * the user's work plus whatever anyone did since: there is nothing to restore, and resetting could only
   * lose that. Only a completion that was cut short, or whose files could not be landed in the project,
   * moved anything. That is taken back, again keeping every file somebody edited since, and what moved
   * is reported, because some of it may have reached the documents.
   */
  private async abandon(
    context: OperationContext,
    snapshot: ConflictUndoSnapshot,
  ): Promise<Result<GitRestoreOutcome, GitCommandFailedError | ChangedSinceOperationError>> {
    const { preOpHead, result } = snapshot;
    await recoverInterruptedGitState(context.cwd);
    const restored = { headCommit: preOpHead, branch: snapshot.sourceBranch ?? snapshot.branch };
    if (snapshot.takenBackTree !== undefined) {
      const pickedUp = await resumeInterrupted(context);
      return { success: true, value: { ...restored, changes: pickedUp?.changes ?? [] } };
    }
    if (result === undefined && snapshot.inProgress !== true) return { success: true, value: { ...restored, changes: [] } };

    const headCommit = await readHeadCommit(context.cwd);
    if (headCommit !== preOpHead && result !== undefined && headCommit !== result.headCommit) {
      return this.undoCompleted(context, snapshot);
    }
    if (result !== undefined) {
      return { success: true, value: { ...restored, changes: await takeResultBack(context, snapshot, result) } };
    }
    await rollBack(context, snapshot);
    return { success: true, value: { ...restored, changes: [] } };
  }
}

/** The commit `HEAD` is on. */
async function readHeadCommit(cwd: string): Promise<string> {
  const { stdout } = await runGitCommand(cwd, { command: 'rev-parse', flags: ['HEAD'] });
  return readRevParseAnswer(stdout);
}
