import { ProjectId } from '../../value-objects/ids/project-id';
import { ChangedSinceOperationError } from '../../errors/git/changed-since-operation';
import { GitCommandFailedError } from '../../errors/git/git-command-failed';
import { BranchExistsOnRemoteError } from '../../errors/git/branch-exists-on-remote';
import { WorkingTreeMissingError } from '../../errors/git/working-tree-missing';
import { RepositoryUnreachableError } from '../../errors/git/repository-unreachable';
import { AuthenticationFailedError } from '../../errors/git/authentication-failed';
import { RepositoryTooLargeError } from '../../errors/git/repository-too-large';
import { Result } from '../../types/result';
import { GitOperationId } from '../../value-objects/ids/git-operation-id';
import type {
  GitWorkingTreeStatus,
  GitStatusOptions,
  GitRemoteAccessCheck,
  GitRemoteBranchListing,
  GitCloneInput,
  ClonedRepository,
  GitCommitInput,
  GitCommitResult,
  GitIndexSnapshot,
  GitAmendInput,
  GitAmendError,
  GitPushInput,
  GitPushResult,
  GitPushError,
  GitInitializeInput,
  GitInitializeOutcome,
  GitInitializeError,
  GitAttachInput,
  GitAttachOutcome,
  GitAttachError,
  GitFetchInput,
  GitFetchResult,
  GitPublishedFetchResult,
  GitBehindAhead,
  GitLogOptions,
  GitLogPage,
  GitDiffInput,
  GitDiffResult,
  GitListChangedFilesInput,
  GitChangedFile,
  GitReadFileVersionsInput,
  GitFileVersions,
  GitPreviewPullInput,
  GitPreviewPullResult,
  GitPreviewPushInput,
  GitPreviewPushResult,
  GitBlameLine,
  GitMergeInput,
  GitMergeOutcome,
  GitMergeFileChange,
  GitCreateBranchInput,
  GitCreatedBranch,
  GitBranchList,
  GitCheckoutInput,
  GitCheckoutOutcome,
  GitResolveMergeInput,
  GitResolveMergeOutcome,
  GitRestoreToSnapshotInput,
  GitResolveSwitchInput,
  GitInterruptedOperation,
  GitRestoreOutcome,
  GitContentState,
  GitDiscardInput,
} from './git-command-types';

export type {
  GitWorkingTreeStatus,
  GitIgnoredListing,
  GitStatusOptions,
  GitPendingChange,
  GitPendingChangeType,
  GitPendingChangeState,
  GitRemoteAccessCheck,
  GitRemoteBranchListing,
  GitCloneInput,
  ClonedFileEntry,
  ClonedRepository,
  GitSkippedEntry,
  GitSkippedEntryKind,
  GitCommitAuthor,
  GitCommitFlushEntry,
  GitCommitInput,
  GitCommitResult,
  GitIndexSnapshot,
  GitPushInput,
  GitPushResult,
  GitPushError,
  GitInitializeInput,
  GitInitializeOutcome,
  GitInitializeError,
  GitAttachInput,
  GitAttachOutcome,
  GitAttachError,
  GitFetchInput,
  GitFetchResult,
  GitPublishedFetchResult,
  GitBehindAhead,
  GitMergeInput,
  GitMergeFileChange,
  GitMergeConflictPath,
  GitMergeOutcome,
  GitCheckoutInput,
  GitCheckoutOutcome,
  GitBranchList,
  GitCreateBranchInput,
  GitCreatedBranch,
  GitConflictResolutionChoice,
  GitResolveMergeInput,
  GitResolveMergeOutcome,
  GitRestoreToSnapshotInput,
  GitResolveSwitchInput,
  GitFinishedOperation,
  GitInterruptedOperation,
  GitRestoreOutcome,
  GitLogEntry,
  GitLogOptions,
  GitLogPage,
  GitDiffInput,
  GitDiffResult,
  GitListChangedFilesInput,
  GitChangedFile,
  GitFileVersion,
  GitReadFileVersionsInput,
  GitFileVersions,
  GitPreviewPullInput,
  GitPreviewPullResult,
  GitPreviewPushInput,
  GitPreviewPushResult,
  GitBlameLine,
  GitContentState,
  GitDiscardInput,
  GitAmendInput,
  GitAmendError,
} from './git-command-types';

/**
 * Read-only slice of the git port: status, history, diffs, previews, blame, branch
 * listing, and the remote reachability/auth check — every operation that inspects a
 * project's working tree or a remote without mutating either.
 */
export interface GitReadPort {
  /**
   * Reads the working tree's current branch and its pending (uncommitted) changes. Renames and
   * copies are detected and reported with the path they came from, and an untracked directory is
   * listed file by file rather than as one directory entry.
   *
   * @param projectId - The project whose working tree to inspect.
   * @param options - Optional extras to include; `includeIgnored` also lists the ignored paths.
   * @returns The current branch and pending changes; a `WorkingTreeMissingError` when the project
   *   has no git working tree at all (it must be re-attached), or a `GitCommandFailedError` when
   *   the working tree cannot be read.
   */
  getStatus(
    projectId: ProjectId,
    options?: GitStatusOptions,
  ): Promise<Result<GitWorkingTreeStatus, GitCommandFailedError | WorkingTreeMissingError>>;

  /**
   * Verifies that a remote can be reached and that the given token authenticates against it,
   * without cloning or otherwise materializing a working tree. This is the connectivity/auth check
   * `ConnectRepository` (and other remote-connecting use cases) runs before a credential is ever
   * stored, so a bad remote URL or a rejected token is never persisted.
   *
   * @param check - The remote URL and the plaintext token to check it with.
   * @returns Success once the remote is reachable and the token was accepted; a
   *   `RepositoryUnreachableError` when the remote itself could not be reached, or an
   *   `AuthenticationFailedError` when it was reached but rejected the token.
   */
  checkRemoteAccess(
    check: GitRemoteAccessCheck,
  ): Promise<Result<void, RepositoryUnreachableError | AuthenticationFailedError>>;

  /**
   * Asks the remote whether the token may push, without pushing anything: a dry-run push of a
   * throwaway commit, which makes the host check write permission (on smart HTTP, its
   * `git-receive-pack` service) and stops before any object is sent. Run after
   * {@link checkRemoteAccess} succeeded, so a refusal here means "may read, may not write".
   *
   * @param check - The remote URL and the plaintext token to check it with.
   * @returns Success when the host would accept a push; a `RemoteAccessDeniedError` when it refuses
   *   the token write access; or a `RepositoryUnreachableError`/`AuthenticationFailedError` when
   *   the probe could not tell, which callers treat as no answer rather than a refusal.
   */
  checkPushAccess(
    check: GitRemoteAccessCheck,
  ): Promise<Result<void, RepositoryUnreachableError | AuthenticationFailedError>>;

  /**
   * Lists a remote's branches and its default branch, authenticating with the given token — the
   * same reachability/authentication probe as {@link checkRemoteAccess}, under the same egress
   * rules, but reading the advertised refs instead of discarding them. Materializes no working
   * tree. Lets a form offer the remote's real branches (and flag a bad token) before anything is
   * submitted.
   *
   * @param check - The remote URL and the plaintext token to list it with.
   * @returns The remote's branches and default branch; or the same refusals
   *   {@link checkRemoteAccess} returns, including their narrower kinds (host not allowed,
   *   repository not found, access denied).
   */
  listRemoteBranches(
    check: GitRemoteAccessCheck,
  ): Promise<Result<GitRemoteBranchListing, RepositoryUnreachableError | AuthenticationFailedError>>;

  /**
   * Compares a local branch against its already-fetched remote-tracking ref — a pure local
   * comparison that touches no network. Callers run {@link fetch} first when the remote-tracking
   * ref needs to be current.
   *
   * A branch with no remote-tracking ref (created locally and never pushed) is not an error: it is
   * reported `published: false`, `behind: 0`, and `ahead` = the commits no remote-tracking ref
   * contains — exactly what a first push would publish.
   *
   * @param projectId - The project whose working tree to compare.
   * @param branch - The local branch to compare against its remote-tracking ref.
   * @returns How many commits each side has that the other lacks, and whether the branch is
   *   published; a `GitCommandFailedError` when the underlying git command fails (for example, the
   *   working tree or the local branch does not exist).
   */
  getBehindAhead(projectId: ProjectId, branch: string): Promise<Result<GitBehindAhead, GitCommandFailedError>>;

  /**
   * Reads one page of a project's commit history, newest first. With `path`, restricts to the
   * commits that touched that single repository-relative file; without it, the whole project's
   * history. A purely local read — no network.
   *
   * Adapter contract: a single bounded `git log` walk — `--max-count=<limit>` and `--skip=<skip>`,
   * a machine-readable NUL-delimited format, no per-commit follow-up git call and no `--follow` —
   * started from `anchor` (or from `HEAD`, resolved first and reported back as the page's anchor).
   * The anchor and `path` are positionals after `--end-of-options`; the two text filters are bound
   * to their option (`--grep=<text>`, `--author=<text>`) and matched as fixed strings, ignoring
   * case. Memory is bounded by `limit`, never by the history's length. An empty repository is an
   * empty page with a null anchor, not an error.
   *
   * @param projectId - The project whose history to read.
   * @param options - Which page to read and how to narrow it.
   * @returns The page; a `GitCommandFailedError` when the underlying git command fails (including
   *   an anchor that names no commit in the repository).
   */
  log(projectId: ProjectId, options: GitLogOptions): Promise<Result<GitLogPage, GitCommandFailedError>>;

  /**
   * Produces a unified diff. With `from` and `to`, diffs between those two commits; with neither, diffs the
   * uncommitted working changes against HEAD. `path`, when set, scopes the diff to that single project-relative
   * file (passed as a positional after `--end-of-options`). `currentContent` (uncommitted mode only) replaces
   * that one file's working-tree content with the given live text before diffing. A purely local read — no network.
   *
   * Adapter contract (implemented later in the worker): commit-vs-commit → `git diff <from> <to> [-- <path>]`;
   * uncommitted → `git diff HEAD [-- <path>]`; when `currentContent` is present, diff HEAD's blob of that path
   * against the supplied live text (e.g. via a temp file / `git diff --no-index`, worker's choice) so no stale
   * working-tree copy is read. An empty diff is an empty string, not an error..
   *
   * @param projectId - The project whose working tree (and/or history) to diff.
   * @param input - What to diff — two commits, or the uncommitted working changes, optionally scoped to one
   *   file, optionally overriding that file's content with live text.
   * @returns The unified diff text; a `GitCommandFailedError` when the underlying git command fails.
   */
  diff(projectId: ProjectId, input: GitDiffInput): Promise<Result<GitDiffResult, GitCommandFailedError>>;

  /**
   * Lists the files one commit changed against its first parent (a root commit against nothing), or —
   * with no `commit` — the files the uncommitted working tree changed against HEAD, untracked files
   * included as added. Renames and copies are detected. A purely local read — no network.
   *
   * @param projectId - The project whose repository to read.
   * @param input - The commit to list, or nothing for the working tree.
   * @returns The changed files in path order; a `GitCommandFailedError` when the commit does not
   *   exist or the underlying git command fails.
   */
  listChangedFiles(
    projectId: ProjectId,
    input: GitListChangedFilesInput,
  ): Promise<Result<GitChangedFile[], GitCommandFailedError>>;

  /**
   * Reads both sides of one changed file in full — before and after one commit, or HEAD and the
   * working-tree file — classifying each as absent, text, binary, or larger than `maxBytes`, so a
   * diff viewer can align and highlight the two documents itself. Never reads a side's bytes when
   * its size alone already exceeds the cap. A purely local read — no network.
   *
   * @param projectId - The project whose repository to read.
   * @param input - The commit (or working tree), the path and its pre-change path, and the size cap.
   * @returns Both sides; a `GitCommandFailedError` when the commit does not exist, the path leaves
   *   the working tree, or the underlying git command fails.
   */
  readFileVersions(
    projectId: ProjectId,
    input: GitReadFileVersionsInput,
  ): Promise<Result<GitFileVersions, GitCommandFailedError>>;

  /**
   * Previews what a {@link fetch}-then-merge pull would bring in, without changing anything beyond
   * the remote-tracking ref {@link fetch} itself already updates: fetches `input.branch` from the
   * remote (the same fetch {@link fetch} performs, authenticating out-of-band with `input.token`),
   * then reads the commits and touched paths between the local branch and that freshly-fetched ref.
   * A LIVE network read — the fetch is real, so the preview reflects the remote's current state —
   * but never merges, commits, or flushes anything.
   *
   * Adapter contract (implemented later in the worker): fetch exactly as {@link fetch} does, then
   * `git log`/`git diff --name-only` over `HEAD..<the freshly-fetched remote-tracking ref>`, in the
   * same `-z`/`%H%x00%ae%x00%aI%x00%s` format {@link log} uses.
   *
   * @param projectId - The project whose incoming changes to preview.
   * @param input - The remote URL, the plaintext token to authenticate with, and the branch to preview.
   * @returns The incoming commits (newest first) and the paths they touch; a
   *   `RepositoryUnreachableError`/`AuthenticationFailedError` on the same terms as {@link fetch}, or
   *   a `GitCommandFailedError` for any other failure.
   */
  previewPull(
    projectId: ProjectId,
    input: GitPreviewPullInput,
  ): Promise<
    Result<GitPreviewPullResult, GitCommandFailedError | RepositoryUnreachableError | AuthenticationFailedError>
  >;

  /**
   * Previews what a push would send out, without changing anything: reads the commits and touched
   * paths between the already-fetched remote-tracking ref and the local branch. Purely local — no
   * network, no credential; a caller wanting a fresh comparison against the remote should
   * {@link fetch} first.
   *
   * Adapter contract (implemented later in the worker): `git log`/`git diff --name-only` over
   * `<remote-tracking ref>..HEAD`. When the branch has no remote-tracking ref yet (never fetched or
   * pushed), degrades gracefully to an empty result (`{incoming: [], changedPaths: []}`-shaped, here
   * `{outgoing: [], changedPaths: []}`) rather than failing — there is nothing yet to compare
   * against, which is not itself an error.
   *
   * @param projectId - The project whose outgoing changes to preview.
   * @param input - The branch to preview.
   * @returns The outgoing commits (newest first) and the paths they touch; a `GitCommandFailedError`
   *   when the underlying git command fails for a reason other than a missing remote-tracking ref.
   */
  previewPush(
    projectId: ProjectId,
    input: GitPreviewPushInput,
  ): Promise<Result<GitPreviewPushResult, GitCommandFailedError>>;

  /**
   * Reads per-line authorship for a single project-relative file: for each line, the commit that last modified it,
   * its author email and date, and the line text. With `ref`, blames the file as of that commit; without it, the
   * current working-tree file. A purely local read — no network.
   *
   * Adapter contract (implemented later in the worker): run `git blame` in a machine-readable form (e.g.
   * `--porcelain`) for the file, passing the file path (and `ref` when set) as positionals after
   * `--end-of-options`; parse each line's commit hash, author email, author time, and text. Returns the lines in
   * file order (line 1 first).
   *
   * @param projectId - The project whose file to blame.
   * @param input - The project-relative file path, and the optional commit to blame it as of.
   * @param input.path - The project-relative file path to blame.
   * @param input.ref - The commit to blame the file as of; the current working-tree file when omitted.
   * @returns Every line's authorship, in file order; a `GitCommandFailedError` when the underlying git command
   *   fails (for example, the path does not exist at the given ref).
   */
  blame(
    projectId: ProjectId,
    input: { readonly path: string; readonly ref?: string },
  ): Promise<Result<GitBlameLine[], GitCommandFailedError>>;

  /**
   * Lists every local branch in the project's working tree, which one is currently checked out, and the
   * remote's branches the project has no local counterpart of. Reads the working tree's refs only.
   *
   * @param projectId - The project whose working tree to list branches for.
   * @returns The current branch and the names of the local and remote branches; a
   *   `GitCommandFailedError` when the underlying git command fails.
   */
  listBranches(projectId: ProjectId): Promise<Result<GitBranchList, GitCommandFailedError>>;

  /**
   * Reads the exact state of the given working-tree files: the checked-out commit and a digest of
   * each file's current bytes. What lets a destructive action prove that nothing changed since the
   * user was shown what it would throw away.
   *
   * @param projectId - The project whose working tree to read.
   * @param paths - Project-relative paths (no leading slash) of the files to digest.
   * @returns The state on success; a `GitCommandFailedError` when a path leaves the working tree or
   *   a file or the repository cannot be read.
   */
  readContentState(projectId: ProjectId, paths: readonly string[]): Promise<Result<GitContentState, GitCommandFailedError>>;
}

/**
 * Local-mutation slice of the git port: staging, committing, merging, branching,
 * checkout, conflict resolution, and working-tree restore/discard — every operation
 * that changes a project's own working tree or index without touching the network.
 */
export interface GitMutationPort {
  /**
   * Stages the given files for the next commit (the real adapter runs `git add -- <paths>` inside
   * the project's sandboxed working tree).
   *
   * @param projectId - The project whose working tree to stage files in.
   * @param paths - Workspace-relative POSIX paths, no leading slash, of the files to stage.
   * @returns Success once the files are staged; a `GitCommandFailedError` when the underlying git
   *   command fails (for example, a path does not exist in the working tree).
   */
  stage(projectId: ProjectId, paths: readonly string[]): Promise<Result<void, GitCommandFailedError>>;

  /**
   * Unstages the given files, leaving their working-tree contents untouched (the real adapter runs
   * `git reset -- <paths>` inside the project's sandboxed working tree).
   *
   * @param projectId - The project whose working tree to unstage files in.
   * @param paths - Workspace-relative POSIX paths, no leading slash, of the files to unstage.
   * @returns Success once the files are unstaged; a `GitCommandFailedError` when the underlying git
   *   command fails.
   */
  unstage(projectId: ProjectId, paths: readonly string[]): Promise<Result<void, GitCommandFailedError>>;

  /**
   * Captures the project's index exactly as it stands, so a later {@link GitMutationPort.restoreIndex}
   * can undo every stage a failed commit made on the way.
   *
   * @param projectId - The project whose index to capture.
   * @returns The snapshot; a `GitCommandFailedError` when the index cannot be read.
   */
  captureIndex(projectId: ProjectId): Promise<Result<GitIndexSnapshot, GitCommandFailedError>>;

  /**
   * Puts the project's index back exactly as {@link GitMutationPort.captureIndex} found it, leaving
   * the working tree untouched — a repository that had no index is left with none.
   *
   * @param projectId - The project whose index to restore.
   * @param snapshot - What {@link GitMutationPort.captureIndex} captured for this project.
   * @returns Success once restored; a `GitCommandFailedError` when the index cannot be written.
   */
  restoreIndex(projectId: ProjectId, snapshot: GitIndexSnapshot): Promise<Result<void, GitCommandFailedError>>;

  /**
   * Records a commit of the currently staged index — a whole-project mutating action.
   *
   * Adapter contract (the real adapter must implement exactly this ordering, so the commit
   * captures live collaborative content rather than stale staged bytes):
   *
   * 1. For EACH `input.flush` entry, in order: write its `content` to the working-tree file at its
   *    `path`, THEN run `git add -- <path>` to re-stage it. Re-adding is mandatory: the file was
   *    already staged, so its live text only reaches the commit if the index is refreshed after the
   *    write. A naive flush-then-commit that writes the files but skips the `git add` would commit
   *    the STALE bytes the index captured when the file was first staged — the exact stale-content
   *    bug this flush exists to prevent.
   * 2. Run `git commit` with `input.message` and `input.author` as the author/committer. This
   *    commits the INDEX, which means: only staged files are committed (staged-only); a staged file
   *    absent from `flush` keeps the version already in its index; and unstaged/untracked files —
   *    never written and never added here — stay out of the commit entirely.
   *
   * The runner does not decide what to flush or which files are staged; the caller resolves that and
   * hands over a fully-formed `flush` list. The runner only writes those bytes, re-stages them, and
   * commits.
   *
   * @param projectId - The project whose staged index to commit.
   * @param input - The message, author, and the live-content flush list described above.
   * @returns The new commit on success; a `GitCommandFailedError` when the underlying git
   *   command (write, add, or commit) fails.
   */
  commit(projectId: ProjectId, input: GitCommitInput): Promise<Result<GitCommitResult, GitCommandFailedError>>;

  /**
   * Amends the most-recent commit — folding the currently-staged changes (with any live text supplied via
   * `flush`) into it and, when `message` is given, replacing its message. A purely local operation — no network.
   *
   * Adapter contract (implemented later in the worker): first verify the current HEAD is NOT already present on
   * the remote-tracking branch; if it is, make no change and return {@link CommitAlreadyPushedError}. Otherwise
   * flush the supplied live content over the staged files, then `git commit --amend` (keeping the existing
   * message when `message` is absent, `--message` it when present) with the given author identity. Returns the
   * amended commit's new hash/message/authored date.
   *
   * @param projectId - The project whose most-recent commit to amend.
   * @param input - The optional replacement message, the author, and the live-content flush list.
   * @returns The amended commit on success; a {@link CommitAlreadyPushedError} when the current commit is
   *   already present on the remote-tracking branch, or a `GitCommandFailedError` for any other failure.
   */
  amendCommit(projectId: ProjectId, input: GitAmendInput): Promise<Result<GitCommitResult, GitAmendError>>;

  /**
   * Runs a local three-way merge of the already-fetched remote-tracking ref into `input.branch`.
   * Touches no network — callers run {@link fetch} first so the remote-tracking ref is current.
   *
   * Adapter contract, matching {@link commit}: for EACH `input.flush` entry, in order, write its
   * `content` to the working-tree file at its `path` and `git add` it BEFORE the merge runs, so the
   * merge's local side reflects live collaborative content rather than stale working-tree bytes.
   *
   * @param projectId - The project whose working tree to merge into.
   * @param input - The branch to merge into and the live-content flush list described above.
   * @returns A {@link GitMergeOutcome} — `merged` with the resulting changes (empty when already up
   *   to date) or `conflicted` with the files left in conflict; a conflict is an expected outcome,
   *   never an error. Returns a `GitCommandFailedError` only when the underlying git command itself
   *   fails.
   */
  merge(projectId: ProjectId, input: GitMergeInput): Promise<Result<GitMergeOutcome, GitCommandFailedError>>;

  /**
   * Creates a new local branch from the working tree's current branch tip (the real adapter runs
   * `git branch <name>` inside the project's sandboxed working tree). This does not check the new
   * branch out — it only creates the ref; switching to it is a separate, later operation.
   *
   * @param projectId - The project whose working tree to create the branch in.
   * @param input - The new branch's name.
   * @returns The created branch on success; a `GitCommandFailedError` when the underlying git
   *   command fails (for example, a branch by that name already exists, or the name is not a
   *   valid git ref name), or a `BranchExistsOnRemoteError` when only the remote has that branch.
   */
  createBranch(
    projectId: ProjectId,
    input: GitCreateBranchInput,
  ): Promise<Result<GitCreatedBranch, GitCommandFailedError | BranchExistsOnRemoteError>>;

  /**
   * Switches the project's working tree to another local branch, landing that branch's content and
   * carrying in-progress live edits across the switch. Touches no network — a purely LOCAL operation,
   * like {@link merge}: no egress, no credential.
   *
   * Adapter contract (the real adapter must implement exactly this ordering, atomically):
   *
   * 1. For EACH `input.flush` entry, in order: write its `content` to the working-tree file at its
   *    `path` and `git add` it, materializing the current live collaborative edits as uncommitted
   *    working-tree state — the same flush contract and ordering as {@link commit} and {@link merge}.
   * 2. When `input.stashLocal` is true, `git stash push` to shelve those flushed edits so the switch
   *    can carry them onto the target branch. A no-op on a clean tree (nothing to shelve).
   * 3. `git checkout <input.branch>` to switch the working tree to the target branch.
   * 4. When step 2 stashed anything, `git stash pop` to re-apply the shelved edits onto the target
   *    branch. A pop that leaves conflict markers is the `conflicted` outcome carrying those conflict
   *    paths, with the project put back on its source branch exactly as it was — an EXPECTED
   *    outcome, NEVER a `Result` error (mirrors {@link GitMergeOutcome}).
   * 5. On a clean switch, compute `changes` as the delta between the editors' pre-switch flushed state
   *    and the post-switch working tree, so the re-applied live edits are INCLUDED in `changes`, each
   *    carrying its `Buffer` content per {@link GitMergeFileChange}. `{status: 'switched', changes: []}`
   *    when the resulting tree is identical to the pre-switch flushed state.
   *
   * The runner does not decide what to flush or whether to stash; the caller resolves that and hands
   * over a fully-formed {@link GitCheckoutInput}.
   *
   * @param projectId - The project whose working tree to switch.
   * @param input - The target branch, the live-content flush list, and whether to carry local edits.
   * @returns A {@link GitCheckoutOutcome} — `switched` with the resulting changes (empty when the tree
   *   is unchanged) or `conflicted` with the files the stash-pop left in conflict; a conflict is an
   *   expected outcome, never an error. Returns a `GitCommandFailedError` only when the underlying git
   *   command itself fails (for example, the target branch does not exist).
   */
  checkout(projectId: ProjectId, input: GitCheckoutInput): Promise<Result<GitCheckoutOutcome, GitCommandFailedError>>;

  /**
   * Picks up what an earlier run of the same operation left half-done because its process died. Called
   * before an operation runs, since a run that fails early would otherwise leave that state behind.
   *
   * Adapter contract: an operation whose result is already known is finished; any other is taken back, so
   * that the project is as it was before and the operation can run from the start. Edits made in the
   * meantime are kept either way. Does nothing for an operation that runs for the first time. Until the
   * operation runs again, calling this again answers the same, because landing the answer may fail too.
   *
   * @param projectId - The project the operation belongs to.
   * @param operationId - The operation about to run.
   * @returns The operation finished or taken back, or null when there was nothing to pick up; a
   *   `GitCommandFailedError` when the project could not be brought into either state.
   */
  finishInterrupted(
    projectId: ProjectId,
    operationId: GitOperationId,
  ): Promise<Result<GitInterruptedOperation | null, GitCommandFailedError>>;

  /**
   * Completes a conflicted `PULL`: merges everything the project holds now with the remote, applies each
   * file's chosen resolution, and takes the merge commit. Files that were not in conflict come in too,
   * and uncommitted work stays uncommitted. Touches no network.
   *
   * Adapter contract: nothing in the project changes before the complete result is known and recorded,
   * so a failure leaves it as it was and one cut short can be finished by calling this again. A choice
   * counts only for the content it was made for: when a file changed since, or an edit made meanwhile
   * collides, the outcome is `stillConflicted`.
   *
   * @param projectId - The project whose working tree to complete the merge in.
   * @param input - The branch, the operation id (keys the `ConflictStageStore`), and every
   *   conflict's chosen resolution.
   * @returns A {@link GitResolveMergeOutcome}; a `GitCommandFailedError` only when a git command
   *   itself fails, or the `ConflictStageStore` read for a `merged` resolution fails.
   */
  resolveMerge(
    projectId: ProjectId,
    input: GitResolveMergeInput,
  ): Promise<Result<GitResolveMergeOutcome, GitCommandFailedError>>;

  /**
   * Completes a conflicted `BRANCH_SWITCH` under the same contract as {@link resolveMerge}: the project
   * ends on the target branch with all of its uncommitted work re-applied, and nothing is committed.
   *
   * @param projectId - The project whose switch to complete.
   * @param input - The operation and every conflict's chosen resolution.
   * @returns A {@link GitResolveMergeOutcome}, whose commit is the target branch's; a
   *   `GitCommandFailedError` when a git command fails or the operation has no snapshot.
   */
  resolveSwitch(
    projectId: ProjectId,
    input: GitResolveSwitchInput,
  ): Promise<Result<GitResolveMergeOutcome, GitCommandFailedError>>;

  /**
   * Restores the project to the EXACT state an operation's pre-operation undo snapshot records,
   * undoing a pull or switch — whether it left the project `AWAITING_CONFLICT` or already landed
   * cleanly. Touches no network — a purely LOCAL operation, like {@link merge}.
   *
   * Adapter contract: read the snapshot from the `ConflictStageStore` by `input.operationId`; put
   * `HEAD` back on the prior commit and branch (without moving any other branch's ref); then, when
   * the snapshot pins the operation's uncommitted work (`wipCommit`), put that work back in the
   * working tree as UNCOMMITTED changes — tracked modifications, deletions and untracked files
   * exactly as they were, and the index (what was staged) as it was. Return the reversal change-set
   * the caller lands into docs/live editors, which includes every restored uncommitted file whose
   * content differs from what the project held.
   *
   * Never lose later work: a completed operation is refused, before anything is touched, unless
   * `HEAD`, the branch and the content are exactly what the snapshot's `result` records. An abandoned
   * one ({@link GitRestoreToSnapshotInput.landed} false) keeps whatever changed while it was paused.
   *
   * @param projectId - The project whose working tree to restore.
   * @param input - The operation whose snapshot to restore to.
   * @returns A {@link GitRestoreOutcome}; a `ChangedSinceOperationError` when work done since would be
   *   lost; a `GitCommandFailedError` when no snapshot is recorded for the operation, its recorded commit is no longer resolvable, or the underlying git command
   *   fails.
   */
  restoreToSnapshot(
    projectId: ProjectId,
    input: GitRestoreToSnapshotInput,
  ): Promise<Result<GitRestoreOutcome, GitCommandFailedError | ChangedSinceOperationError>>;

  /**
   * Restores the given files in the working tree — dropping their uncommitted changes back to HEAD, or, with
   * `fromCommit`, to their content at that commit — and returns the resulting change-set for the caller to land
   * into the project. A purely local operation — no network.
   *
   * Adapter contract (implemented later in the worker): for a plain discard, restore each tracked path from HEAD
   * (`git checkout HEAD -- <path>` / `git restore`), and remove an untracked path (a `removed` change); with
   * `fromCommit`, restore each path from that commit (`git checkout <fromCommit> -- <path>`) and refuse a path that
   * commit does not have: a restore never deletes. A path inside `.git` or `.collab` is refused too. Paths are positionals
   * after `--end-of-options`. Return each restored file as a `modified` (or `added`, if it was absent) change
   * carrying its now-current bytes and mime type, and each discarded untracked file as a `removed` change — the
   * change-set the reconciler applies. All-or-nothing: on any failure, leave the working tree as it was and return
   * a `GitCommandFailedError`.
   *
   * @param projectId - The project whose working tree to restore.
   * @param input - The paths to restore, and, optionally, the commit to restore them from.
   * @returns The resulting change-set on success; a `GitCommandFailedError` when the underlying git command fails.
   */
  discardChanges(
    projectId: ProjectId,
    input: GitDiscardInput,
  ): Promise<Result<GitMergeFileChange[], GitCommandFailedError>>;
}

/**
 * Network slice of the git port: clone, push, initialize-and-publish, and fetch — every
 * operation that reaches a remote, authenticating out-of-band with a plaintext token.
 */
export interface GitRemotePort {
  /**
   * Clones a remote's branch (its default branch when none is given) and returns every tracked
   * file it contains. Used by `ImportRepository` to materialize a brand-new project from an
   * external remote.
   *
   * The clone is validated in isolation (size ceiling, LFS, symlink-escape checks) and only then
   * ADOPTED as `input.projectId`'s own working tree — `.git` and all — so every later git
   * operation (status, commit, push, pull, branch) runs against a real repository at the cloned
   * HEAD, with `origin`/`refs/remotes/origin/<branch>` already set up by the clone itself (the
   * behind-ahead read is therefore correct the moment the import completes). A clone that fails any
   * check adopts nothing and leaves no working tree behind. Translating the returned entries into
   * the project's `FileNode`/`Document`/`Asset` rows and content-store bytes remains the caller's
   * job — separate from, and in addition to, the git working tree this call establishes.
   *
   * @param input - The project to materialize, the remote URL, the plaintext token to authenticate
   *   with, and the branch to clone (defaults to the remote's default branch).
   * @returns The cloned repository's files and the branch/commit they were cloned at; a
   *   `RepositoryUnreachableError`/`AuthenticationFailedError` on the same terms as
   *   {@link checkRemoteAccess}, a `RepositoryTooLargeError` when the cloned working tree exceeds
   *   the configured size ceiling, or a `GitCommandFailedError` for any other failure.
   */
  clone(
    input: GitCloneInput,
  ): Promise<
    Result<
      ClonedRepository,
      RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError | RepositoryTooLargeError
    >
  >;

  /**
   * Pushes the project's current branch to its remote (the real adapter runs `git push` inside the
   * project's sandboxed working tree, authenticating out-of-band with `input.token` — never via
   * argv, the same convention {@link clone} and {@link checkRemoteAccess} follow).
   *
   * Adapter contract: a push git rejects as non-fast-forward (`! [rejected] ... (non-fast-forward)`
   * / `(fetch first)` — the remote has commits this branch does not) is classified into
   * {@link NonFastForwardError}, distinct from the remote being unreachable at all
   * ({@link RepositoryUnreachableError}) or rejecting the credential ({@link AuthenticationFailedError}).
   *
   * @param projectId - The project whose working tree to push from.
   * @param input - The remote URL, the plaintext token to authenticate with, and the branch to push.
   * @returns The remote branch's new tip commit on success; a {@link NonFastForwardError} when the
   *   remote has commits this branch does not, a {@link RepositoryUnreachableError}/
   *   {@link AuthenticationFailedError} on the same terms as {@link checkRemoteAccess}, or a
   *   {@link GitCommandFailedError} for any other failure.
   */
  push(projectId: ProjectId, input: GitPushInput): Promise<Result<GitPushResult, GitPushError>>;

  /**
   * Initializes git on an existing (previously non-git) project's real working tree and publishes
   * it to a fresh, empty remote, atomically: the whole init → remote-add → initial-commit → push
   * sequence is one adapter call so the all-or-nothing boundary between "not published" and
   * "published" stays in a single place, rather than being split across several port calls a
   * use case would otherwise have to sequence and unwind itself.
   *
   * Adapter contract (the real adapter must implement exactly this ordering):
   *
   * 1. FIRST verify the remote has no commits at all (e.g. `git ls-remote <remoteUrl>`, authenticated
   *    out-of-band with `input.token`). If it reports ANY ref/commit, do NOTHING else — no local
   *    `git init`, no working-tree mutation — and return {@link RemoteAlreadyInitializedError}. A
   *    non-empty remote must never be overwritten; the caller is expected to guide the user to
   *    import/pull that remote's existing history instead.
   *    The one exception is a remote holding exactly what this call would publish, left by a run that
   *    stopped right after its push: that run is completed.
   * 2. Otherwise: `git init` the project's own working tree when it has no repository. One that is
   *    there already (disconnecting a project leaves its history in place) is kept and published.
   * 3. Commit every file the branch does not hold yet, authored by `input.author`.
   * 4. `git push` the branch `input.branch` (defaulting to the project's current branch, or `'main'`
   *    when it has none), authenticating out-of-band with `input.token` — never via argv, config, or
   *    logs, the same convention {@link clone} and {@link push} follow.
   * 5. Point `origin` at `input.remoteUrl` (the URL alone, never a credential).
   *
   * On ANY failure from step 2 on, the adapter puts the repository back as it found it: it removes one
   * it created, and NEVER one that was there before, whose commits may exist nowhere else.
   *
   * @param projectId - The project whose working tree to initialize and publish.
   * @param input - The remote URL, the plaintext token to authenticate with, the branch to publish
   *   under, and the commit's author.
   * @returns The published commit's hash and the branch it was published under; a
   *   {@link RemoteAlreadyInitializedError} when the remote already has commits, a
   *   {@link RepositoryUnreachableError}/{@link AuthenticationFailedError} on the same terms as
   *   {@link checkRemoteAccess}, or a {@link GitCommandFailedError} for any other failure.
   */
  initializeAndPublish(
    projectId: ProjectId,
    input: GitInitializeInput,
  ): Promise<Result<GitInitializeOutcome, GitInitializeError>>;

  /**
   * Gives an existing project a git working tree attached to a branch of an existing remote, without
   * changing any of the project's files: the repository is created (or, for a project that was
   * connected before, re-pointed at the new remote), the branch is fetched, and the local branch is
   * set to the remote's tip with the index reset to its tree — so the project's current files read
   * as uncommitted changes against that branch, ready to be reviewed, committed and pushed. A branch
   * the remote does not have (an empty repository, or a new branch) starts unborn, every file
   * untracked. The project's `.gitignore` is left as it is; platform-internal files never show up
   * as changes whatever it says. Authenticates out-of-band with `input.token`, the same convention {@link clone} and
   * {@link push} follow.
   *
   * On failure, a repository this call created is removed again, so the project is left exactly as
   * it was.
   *
   * @param projectId - The project whose files the working tree is created around.
   * @param input - The remote URL, the credential, and the branch to track.
   * @returns The tracked branch and the remote tip it was attached at; a
   *   {@link RepositoryUnreachableError}/{@link AuthenticationFailedError} on the same terms as
   *   {@link checkRemoteAccess}, or a {@link GitCommandFailedError} for any other failure.
   */
  attachToRemote(projectId: ProjectId, input: GitAttachInput): Promise<Result<GitAttachOutcome, GitAttachError>>;

  /**
   * Fetches a remote branch, updating only the local remote-tracking ref (`origin/<branch>`) — the
   * working tree and the local branch are never touched. Authenticates out-of-band with
   * `input.token`, the same convention {@link clone} and {@link push} follow.
   *
   * @param projectId - The project whose working tree's remote-tracking ref to update.
   * @param input - The remote URL, the plaintext token to authenticate with, and the branch to fetch.
   * @returns The remote-tracking ref's new tip commit on success; a
   *   `RepositoryUnreachableError`/`AuthenticationFailedError` on the same terms as
   *   {@link checkRemoteAccess}, or a `GitCommandFailedError` for any other failure.
   */
  fetch(
    projectId: ProjectId,
    input: GitFetchInput,
  ): Promise<Result<GitFetchResult, RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError>>;

  /**
   * {@link fetch}, for a background status refresh: updates the tracking refs of every branch of the
   * remote, so that branches other people created can be switched to, and tolerates a branch the remote
   * does not have. Where {@link fetch} fails (a pull has nothing to merge from), this succeeds with a null
   * `remoteHead`; tracking refs of branches the remote no longer has are removed. So a branch created
   * locally and never pushed — or deleted on the remote since — reads as unpublished rather than as a
   * failed refresh. Reachability and credential failures are reported exactly as {@link fetch} reports them.
   *
   * @param projectId - The project whose working tree's remote-tracking ref to update.
   * @param input - The remote URL, the plaintext token to authenticate with, and the branch to fetch.
   * @returns The remote-tracking ref's new tip, or null when the remote has no such branch; a
   *   `RepositoryUnreachableError`/`AuthenticationFailedError` on the same terms as
   *   {@link checkRemoteAccess}, or a `GitCommandFailedError` for any other failure.
   */
  fetchIfPublished(
    projectId: ProjectId,
    input: GitFetchInput,
  ): Promise<
    Result<GitPublishedFetchResult, RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError>
  >;
}

/**
 * Port for running scoped git actions against a project's sandboxed working tree.
 *
 * The real adapter (`apps/git-worker`) runs the actual `git` CLI via `execFile` inside a
 * sandboxed container; this interface is the hard boundary that keeps every git-library
 * type (e.g. `simple-git`) out of the domain. Every method returns either a domain-owned
 * type shaped to match its `packages/shared` DTO counterpart, or a `Result`-wrapped typed
 * error — never a raw git-library value.
 *
 * This is a foundational, deliberately minimal port: only the read-only status query
 * needed to unblock the earliest git use cases is defined here. Story tasks extend this
 * interface with the mutating and history/diff operations it will eventually cover
 * (clone, stage, commit, push, fetch, merge, branch, checkout, stash, log, diff, ...) as
 * each is built — add new methods here alongside a corresponding in-memory fake method.
 */
export interface GitCommandRunner extends GitReadPort, GitMutationPort, GitRemotePort {}
