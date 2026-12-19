import { GitOperationId } from '../../value-objects/ids/git-operation-id';
import { Result } from '../../types/result';
import { GitCommandFailedError } from '../../errors/git/git-command-failed';

/**
 * The three merge-base stages of one conflicting file, as captured (by the git adapter, via
 * `git show :1:/:2:/:3:<path>`) BEFORE the conflicted merge/checkout is aborted.
 */
export interface ConflictStages {
  /** `git show :1:<path>` bytes, or null when the file had no merge base (an add/add conflict). */
  readonly base: Buffer | null;
  /** `git show :2:<path>` bytes — this branch's ("ours") side, or null when "ours" deleted the file (a modify/delete conflict). */
  readonly ours: Buffer | null;
  /** `git show :3:<path>` bytes — the incoming ("theirs") side, or null when "theirs" deleted the file (a modify/delete conflict). */
  readonly theirs: Buffer | null;
  /** Whether the file is binary (no 3-way text view, and no `merged` resolution, for this file). */
  readonly isBinary: boolean;
}

/** How a pull or branch switch left the project, so that a later undo can tell whether anything happened since. */
export interface GitOperationOutcomeState {
  /** The commit `HEAD` ended on. */
  readonly headCommit: string;
  /** The tree of ALL the project's content the operation left, uncommitted work included. */
  readonly contentTree: string;
}

/** The pre-operation snapshot a later undo restores a project to. */
export interface ConflictUndoSnapshot {
  /** The local `HEAD` captured before the pull/switch began, before any of its work was shelved. */
  readonly preOpHead: string;
  /** The branch the operation ran on. */
  readonly branch: string;
  /**
   * The commit that durably captures the uncommitted/live edits the operation MOVED — the branch
   * switch's or the pull's shelved uncommitted work (a stash-shaped commit whose second parent records
   * the index) — pinned in git by the backup ref
   * `refs/adc/undo/<operationId>` so the moved work survives `git gc`/`git clean` and the
   * awaiting-conflict wait with zero dependence on any editor still holding it.
   *
   * OPTIONAL, and absent when the operation moved nothing (an empty flush) — and older snapshots
   * recorded before this field existed deserialize with it undefined, unchanged.
   */
  readonly wipCommit?: string;
  /**
   * The branch `HEAD` was on when a BRANCH_SWITCH began — the source branch to return to when the
   * switch is reverted. Its presence is what makes an undo revert a switch by checking the source
   * branch back out (leaving the target branch's ref untouched) rather than resetting the CURRENT
   * (target) branch's ref.
   *
   * OPTIONAL, and set ONLY by a switch that ran from a named branch: a pull stays on one branch and
   * never records it (so its undo keeps the reset path), a switch from a detached `HEAD` records
   * none (there is no branch to return to — the reset path is used), and older snapshots recorded
   * before this field existed deserialize with it undefined, unchanged.
   */
  readonly sourceBranch?: string;
  /**
   * The state the operation left the project in, recorded as it finished — never read back later, so
   * an edit made right after can not slip into it. An undo is refused unless the project is still in
   * exactly this state. Absent while the operation awaits conflict resolution, and on snapshots
   * recorded before this field existed (which an undo refuses: nothing can vouch for them). Completing a
   * conflict records it before touching the tree, so a completion that was cut short can be finished.
   */
  readonly result?: GitOperationOutcomeState;
  /**
   * True while the operation is rearranging the working tree. Found by the operation's next run, it says
   * the previous one was cut short and the tree has to be put back first.
   */
  readonly inProgress?: boolean;
  /**
   * The content of a result that was taken back again although part of it may have reached the project's
   * file tree and documents. Kept until the operation runs again, so that those can be put right.
   */
  readonly takenBackTree?: string;
  /** True once undoing the completed operation has begun; an undo that was cut short is then finished. */
  readonly undoing?: boolean;
  /** The files a discard is putting back, which must not come back as staged either. */
  readonly discardedPaths?: readonly string[];
}

/**
 * Off-working-tree blob store for a conflicted (or freshly-pulled/switched) operation's captured
 * three-way stages, per-file merged resolutions, and pre-operation undo snapshot.
 *
 * Written by the git adapter at conflict-detection time (and, for the snapshot, on every clean
 * pull/switch too) and by a later conflict-resolution use case; read on demand for the merge view
 * and by a later complete/undo use case. Deliberately a separate port from `GitCommandRunner`: its
 * reads/writes are pure filesystem blob I/O with no `git` involvement on the read path — see the
 * design doc this task implements for the full rationale.
 *
 * The concrete filesystem adapter (`apps/git-worker`) MUST be rooted OUTSIDE every project's
 * working tree (a sibling of the per-project working-tree roots) — a pull or branch switch shelves
 * ALL uncommitted working-tree content (an untracked directory inside the tree would be captured
 * and moved with it) and an import replaces the tree, either of which would disturb the very blobs
 * this store exists to preserve across the awaiting-conflict wait.
 */
export interface ConflictStageStore {
  /**
   * Records the pre-operation `HEAD`/branch so a later undo can restore it. Overwrites any prior
   * snapshot recorded for this operation.
   *
   * @param operationId - The pull/switch operation this snapshot belongs to.
   * @param snapshot - The pre-operation head commit and branch.
   * @returns Success once recorded; a `GitCommandFailedError` if the write fails.
   */
  writeSnapshot(
    operationId: GitOperationId,
    snapshot: ConflictUndoSnapshot,
  ): Promise<Result<void, GitCommandFailedError>>;

  /**
   * Materializes one conflicting file's captured three-way stages.
   *
   * @param operationId - The conflicted operation this file belongs to.
   * @param path - The conflicting file's workspace-relative path.
   * @param stages - The captured base/ours/theirs bytes and binary classification.
   * @returns Success once recorded; a `GitCommandFailedError` if the write fails.
   */
  writeStages(
    operationId: GitOperationId,
    path: string,
    stages: ConflictStages,
  ): Promise<Result<void, GitCommandFailedError>>;

  /**
   * Records the user-edited merged bytes for a `merged` resolution of one conflicting file.
   *
   * @param operationId - The conflicted operation this file belongs to.
   * @param path - The conflicting file's workspace-relative path.
   * @param content - The merged bytes to record.
   * @returns Success once recorded; a `GitCommandFailedError` if the write fails.
   */
  writeMerged(operationId: GitOperationId, path: string, content: Buffer): Promise<Result<void, GitCommandFailedError>>;

  /**
   * Reads back one file's captured stages, for the merge view.
   *
   * @param operationId - The conflicted operation this file belongs to.
   * @param path - The conflicting file's workspace-relative path.
   * @returns The captured stages; null when nothing was captured for that path; a
   *   `GitCommandFailedError` if the read fails.
   */
  readStages(
    operationId: GitOperationId,
    path: string,
  ): Promise<Result<ConflictStages | null, GitCommandFailedError>>;

  /**
   * Reads the merged bytes recorded for a `merged` resolution of one file.
   *
   * @param operationId - The conflicted operation this file belongs to.
   * @param path - The conflicting file's workspace-relative path.
   * @returns The recorded bytes; null when none were written; a `GitCommandFailedError` if the
   *   read fails.
   */
  readMerged(operationId: GitOperationId, path: string): Promise<Result<Buffer | null, GitCommandFailedError>>;

  /**
   * Reads the undo snapshot recorded for an operation.
   *
   * @param operationId - The pull/switch operation to read the snapshot for.
   * @returns The recorded snapshot; null when the operation has none (already undone, cleared, or
   *   swept); a `GitCommandFailedError` if the read fails.
   */
  readSnapshot(operationId: GitOperationId): Promise<Result<ConflictUndoSnapshot | null, GitCommandFailedError>>;

  /**
   * Removes everything recorded for an operation — its snapshot and every captured/merged file.
   * Called once a conflicted operation completes or is undone.
   *
   * @param operationId - The operation whose recorded state to remove.
   * @returns Success once removed (or if there was nothing to remove); a `GitCommandFailedError`
   *   if the removal fails.
   */
  clear(operationId: GitOperationId): Promise<Result<void, GitCommandFailedError>>;
}
