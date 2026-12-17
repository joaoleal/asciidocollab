import path from 'node:path';
import {
  type AuthenticationFailedError,
  type ClonedRepository,
  type ConflictStageStore,
  type GitAmendError,
  type GitAmendInput,
  type GitBehindAhead,
  type GitBlameLine,
  type GitBranchList,
  type GitCheckoutInput,
  type GitCheckoutOutcome,
  type GitCloneInput,
  GitCommandFailedError,
  type GitCommandRunner,
  type GitIgnoreRules,
  type GitCommitInput,
  type GitIndexSnapshot,
  type GitCommitResult,
  type GitCreateBranchInput,
  type BranchExistsOnRemoteError,
  type GitCreatedBranch,
  type GitChangedFile,
  type GitDiffInput,
  type GitDiffResult,
  type GitFileVersions,
  type GitListChangedFilesInput,
  type GitReadFileVersionsInput,
  type GitContentState,
  type GitDiscardInput,
  type GitFetchInput,
  type GitFetchResult,
  type GitPublishedFetchResult,
  type GitInitializeError,
  type GitInitializeInput,
  type GitInitializeOutcome,
  type GitAttachError,
  type GitAttachInput,
  type GitAttachOutcome,
  type GitLogOptions,
  type GitLogPage,
  type GitMergeFileChange,
  type GitMergeInput,
  type GitMergeOutcome,
  type GitPreviewPullInput,
  type GitPreviewPullResult,
  type GitPreviewPushInput,
  type GitPreviewPushResult,
  type GitPushError,
  type GitPushInput,
  type GitPushResult,
  type GitRemoteAccessCheck,
  type GitRemoteBranchListing,
  type GitResolveMergeInput,
  type GitResolveMergeOutcome,
  type GitRestoreOutcome,
  type GitRestoreToSnapshotInput,
  type GitResolveSwitchInput,
  type GitInterruptedOperation,
  type GitOperationId,
  type ChangedSinceOperationError,
  type GitStatusOptions,
  type GitWorkingTreeStatus,
  type ProjectId,
  type ProjectRepository,
  type RepositoryTooLargeError,
  type RepositoryUnreachableError,
  type Result,
} from '@asciidocollab/domain';
import { BranchOps } from './branch-ops.js';
import { type HostAddressResolver } from './egress-allowlist.js';
import { RemoteEgressGuard, type UserDataCenterServerPolicy } from './remote-egress-guard.js';
import { FileDiffReads } from './file-diff-reads.js';
import { LocalReadOps } from './local-read-ops.js';
import { MergeConflictOps } from './merge-conflict-ops.js';
import { RemoteOps } from './remote-ops.js';
import { StagingOps } from './staging-ops.js';
import { managedGitignoreIsCurrent, writeManagedGitignore } from './managed-gitignore.js';
import { pathExists, resolveWorkingTreePath } from './working-tree.js';

export { deriveLfsEndpoint } from './lfs-endpoint.js';

/**
 * Real `GitCommandRunner` adapter: runs the actual `git` CLI, through {@link runGitCommand}'s
 * secure `execFile` wrapper, against each project's working tree at
 * `<storageRoot>/<projectId>/`, mapping raw git output to this port's domain-owned types.
 * Git-library types never cross this boundary — this class is the only place in git-worker that
 * shells out to `git` for the operations it implements.
 *
 * The implementation is split across cohesive, single-responsibility collaborators
 * ({@link RemoteOps}, {@link StagingOps}, {@link MergeConflictOps}, {@link BranchOps},
 * {@link LocalReadOps}); this class is the thin facade that constructs them and delegates each port
 * method to the right one, so the rest of the app depends only on the {@link GitCommandRunner} port.
 */
export class RealGitCommandRunner implements GitCommandRunner, GitIgnoreRules {
  private readonly storageRoot: string;
  private readonly projectRepository: ProjectRepository | undefined;
  private readonly remoteOps: RemoteOps;
  private readonly stagingOps: StagingOps;
  private readonly mergeConflictOps: MergeConflictOps;
  private readonly branchOps: BranchOps;
  private readonly localReadOps: LocalReadOps;
  private readonly fileDiffReads: FileDiffReads;

  /**
   * @param storageRoot - Root directory for per-project storage.
   * @param allowedHosts - The configured git network egress allowlist (`git.egress.allowedHosts`).
   *   Defaults to empty (deny-by-default) so a caller that omits it can never reach a remote.
   *   Every method that reaches a remote (clone, fetch, push, ...) validates that remote's URL
   *   against this allowlist before running any network `git` command.
   * @param resolveHost - Overrides the DNS resolution the egress check validates a remote host's
   *   address against. Defaults to real DNS resolution; only ever overridden by tests.
   * @param conflictStageStore - Off-working-tree store {@link merge}/{@link checkout} write the
   *   pre-operation undo snapshot and captured three-way conflict stages to. Optional so a test
   *   exercising unrelated behavior need not construct one; the composition root always supplies a
   *   real one rooted OUTSIDE every project's working tree. When omitted, `merge`/`checkout` skip
   *   the snapshot/stage capture entirely (their conflicted/clean outcomes are unaffected).
   * @param maxRepoSizeMB - Maximum repository size, in megabytes, {@link clone} enforces against the
   *   cloned working tree (`git.maxRepoSizeMB`). Defaults to the same 500 MB default as
   *   `apps/api`'s schema, so a test that omits it still exercises realistic behavior.
   * @param lfsThresholdBytes - File size, in bytes, at or above which {@link stage} tracks a path
   *   with Git LFS before staging it (`git.lfsThresholdBytes`). Defaults to the same 10 MiB default
   *   as `apps/api`'s schema.
   * @param projectRepository - Reads the project's persisted `gitIgnorePatterns` for the managed
   *   `.gitignore` {@link initializeAndPublish} writes. Optional so a test exercising unrelated
   *   behavior need not construct one; the composition root always supplies a real one. When
   *   omitted, those patterns are treated as unknown (never as empty) — see {@link RemoteOps}.
   * @param loopbackExemptHosts - Allowlisted hosts permitted to resolve to loopback, so a local
   *   development git server can stand in for a provider. Empty by default; the composition root
   *   refuses to start in production with any set.
   * @param userDataCenterServers - The administrator's policy for the Bitbucket Data Center server a
   *   connection names (the per-connection egress exemption). Omitted means switched off: such a
   *   server is then reached only when allowlisted.
   */
  constructor(
    storageRoot: string,
    allowedHosts: readonly string[] = [],
    resolveHost?: HostAddressResolver,
    conflictStageStore?: ConflictStageStore,
    maxRepoSizeMB: number = 500,
    lfsThresholdBytes: number = 10_485_760,
    projectRepository?: ProjectRepository,
    loopbackExemptHosts: readonly string[] = [],
    userDataCenterServers?: UserDataCenterServerPolicy,
  ) {
    this.storageRoot = storageRoot;
    this.projectRepository = projectRepository;
    const egressGuard = new RemoteEgressGuard({ allowedHosts, resolveHost, loopbackExemptHosts, userDataCenterServers });
    this.remoteOps = new RemoteOps(
      storageRoot,
      allowedHosts,
      resolveHost,
      maxRepoSizeMB,
      projectRepository,
      loopbackExemptHosts,
      egressGuard,
    );
    this.stagingOps = new StagingOps(storageRoot, lfsThresholdBytes);
    this.mergeConflictOps = new MergeConflictOps(storageRoot, conflictStageStore);
    this.branchOps = new BranchOps(storageRoot);
    this.localReadOps = new LocalReadOps(
      storageRoot,
      allowedHosts,
      resolveHost,
      loopbackExemptHosts,
      egressGuard,
      conflictStageStore,
    );
    this.fileDiffReads = new FileDiffReads(storageRoot);
  }

  /**
   * Gates a git network operation on the configured egress allowlist, rejecting before any `git`
   * process is spawned when the remote host is not allowed or resolves to a private/link-local
   * address. Delegates to {@link RemoteOps.assertRemoteAllowed}.
   *
   * @param remoteUrl - The remote URL the caller is about to contact.
   * @param serverUrl - The Bitbucket Data Center server the connection named, if any.
   * @returns Resolves if the remote is allowed to be contacted; otherwise rejects.
   */
  async assertRemoteAllowed(remoteUrl: string, serverUrl?: string | null): Promise<void> {
    await this.remoteOps.assertRemoteAllowed(remoteUrl, serverUrl);
  }

  /**
   * Tells whether the project's `.gitignore` holds the managed rules and the patterns its owner saved.
   *
   * @param projectId - The project whose working tree to look at.
   * @returns True when nothing needs writing: also for a project without a working tree, or whose
   *   patterns cannot be read.
   * @throws Never: a failed read counts as current.
   */
  async ignoreRulesAreCurrent(projectId: ProjectId): Promise<boolean> {
    const patterns = await this.readIgnorePatterns(projectId);
    if (patterns === undefined) return true;
    return managedGitignoreIsCurrent(resolveWorkingTreePath(this.storageRoot, projectId), patterns);
  }

  /**
   * Rewrites the managed sections of the project's `.gitignore` from the patterns its owner saved.
   *
   * @param projectId - The project whose working tree to write.
   * @returns Success once the file is current, or when there is no working tree or no known patterns;
   *   a `GitCommandFailedError` when the file could not be written.
   * @throws Never: a failed write is returned.
   */
  async writeIgnoreRules(projectId: ProjectId): Promise<Result<void, GitCommandFailedError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);
    const patterns = await this.readIgnorePatterns(projectId);
    if (patterns === undefined || !(await pathExists(path.join(cwd, '.git')))) return { success: true, value: undefined };
    try {
      await writeManagedGitignore(cwd, patterns);
      return { success: true, value: undefined };
    } catch {
      return { success: false, error: new GitCommandFailedError('The ignore rules could not be written.') };
    }
  }

  /** The project's saved ignore patterns, null when it has none, or undefined when they cannot be read. */
  private async readIgnorePatterns(projectId: ProjectId): Promise<string | null | undefined> {
    if (this.projectRepository === undefined) return undefined;
    const project = await this.projectRepository.findById(projectId).catch(() => null);
    return project === null ? undefined : project.gitIgnorePatterns;
  }

  /**
   * Reads the working tree's current branch and its pending (uncommitted) changes. Delegates to
   * {@link LocalReadOps.getStatus}.
   *
   * @param projectId - The project whose working tree to inspect.
   * @param options - Optional extras; `includeIgnored` also lists the ignored paths.
   * @returns The current branch and pending changes, or a `GitCommandFailedError` when the working
   *   tree cannot be read.
   */
  async getStatus(
    projectId: ProjectId,
    options?: GitStatusOptions,
  ): Promise<Result<GitWorkingTreeStatus, GitCommandFailedError>> {
    return this.localReadOps.getStatus(projectId, options);
  }

  /**
   * Verifies a remote can be reached and that `check.token` authenticates against it. Delegates to
   * {@link RemoteOps.checkRemoteAccess}.
   *
   * @param check - The remote URL and the plaintext token to check it with.
   * @returns Success once the remote is reachable and the token was accepted; a
   *   `RepositoryUnreachableError`/`AuthenticationFailedError` otherwise.
   */
  async checkRemoteAccess(
    check: GitRemoteAccessCheck,
  ): Promise<Result<void, RepositoryUnreachableError | AuthenticationFailedError>> {
    return this.remoteOps.checkRemoteAccess(check);
  }

  /**
   * Lists a remote's branches and default branch. Delegates to {@link RemoteOps.listRemoteBranches}.
   *
   * @param check - The remote URL and the plaintext token to list it with.
   * @returns The remote's branches and default branch, or the remote check's own refusal.
   */
  async listRemoteBranches(
    check: GitRemoteAccessCheck,
  ): Promise<Result<GitRemoteBranchListing, RepositoryUnreachableError | AuthenticationFailedError>> {
    return this.remoteOps.listRemoteBranches(check);
  }

  /**
   * Clones a remote's branch into a temporary scratch tree and returns every tracked file it
   * contains. Delegates to {@link RemoteOps.clone}.
   *
   * @param input - The remote URL, the plaintext token to authenticate with, and the branch to
   *   clone (defaults to the remote's default branch).
   * @returns The cloned repository's files and the branch/commit they were cloned at; a
   *   `RepositoryUnreachableError`/`AuthenticationFailedError`, a `RepositoryTooLargeError`, or a
   *   `GitCommandFailedError` on failure.
   */
  async clone(
    input: GitCloneInput,
  ): Promise<
    Result<
      ClonedRepository,
      RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError | RepositoryTooLargeError
    >
  > {
    return this.remoteOps.clone(input);
  }

  /**
   * Stages the given files for the next commit, routing any large file through Git LFS first.
   * Delegates to {@link StagingOps.stage}.
   *
   * @param projectId - The project whose working tree to stage files in.
   * @param paths - Workspace-relative POSIX paths of the files to stage.
   * @returns Success once staged; a `GitCommandFailedError` when the underlying git command fails.
   */
  async stage(projectId: ProjectId, paths: readonly string[]): Promise<Result<void, GitCommandFailedError>> {
    return this.stagingOps.stage(projectId, paths);
  }

  /**
   * Unstages the given files, leaving their working-tree contents untouched. Delegates to
   * {@link StagingOps.unstage}.
   *
   * @param projectId - The project whose working tree to unstage files in.
   * @param paths - Workspace-relative POSIX paths of the files to unstage.
   * @returns Success once unstaged; a `GitCommandFailedError` when the underlying git command fails.
   */
  async unstage(projectId: ProjectId, paths: readonly string[]): Promise<Result<void, GitCommandFailedError>> {
    return this.stagingOps.unstage(projectId, paths);
  }

  /**
   * Captures the index's exact bytes. Delegates to {@link StagingOps.captureIndex}.
   *
   * @param projectId - The project whose index to capture.
   * @returns The snapshot; a `GitCommandFailedError` when the index cannot be read.
   */
  async captureIndex(projectId: ProjectId): Promise<Result<GitIndexSnapshot, GitCommandFailedError>> {
    return this.stagingOps.captureIndex(projectId);
  }

  /**
   * Puts the index back exactly as captured. Delegates to {@link StagingOps.restoreIndex}.
   *
   * @param projectId - The project whose index to restore.
   * @param snapshot - What {@link RealGitCommandRunner.captureIndex} captured for this project.
   * @returns Success once restored; a `GitCommandFailedError` when the index cannot be written.
   */
  async restoreIndex(projectId: ProjectId, snapshot: GitIndexSnapshot): Promise<Result<void, GitCommandFailedError>> {
    return this.stagingOps.restoreIndex(projectId, snapshot);
  }

  /**
   * Records a commit of the currently staged index, first flushing live collaborative content into
   * the working tree. Delegates to {@link StagingOps.commit}.
   *
   * @param projectId - The project whose staged index to commit.
   * @param input - The message, author, and live-content flush list.
   * @returns The new commit on success; a `GitCommandFailedError` when a flush path is unsafe or the
   *   underlying git command fails.
   */
  async commit(projectId: ProjectId, input: GitCommitInput): Promise<Result<GitCommitResult, GitCommandFailedError>> {
    return this.stagingOps.commit(projectId, input);
  }

  /**
   * Amends the most-recent commit, refusing when it is already present on the remote-tracking
   * branch. Delegates to {@link StagingOps.amendCommit}.
   *
   * @param projectId - The project whose most-recent commit to amend.
   * @param input - The optional replacement message, the author, and the live-content flush list.
   * @returns The amended commit on success; a `CommitAlreadyPushedError` or a `GitCommandFailedError`
   *   on failure.
   */
  async amendCommit(projectId: ProjectId, input: GitAmendInput): Promise<Result<GitCommitResult, GitAmendError>> {
    return this.stagingOps.amendCommit(projectId, input);
  }

  /**
   * Pushes the project's current branch to its remote, authenticating out-of-band. Delegates to
   * {@link RemoteOps.push}.
   *
   * @param projectId - The project whose working tree to push from.
   * @param input - The remote URL, the plaintext token to authenticate with, and the branch to push.
   * @returns The remote branch's new tip commit on success; a `NonFastForwardError`,
   *   `RepositoryUnreachableError`, `AuthenticationFailedError`, or `GitCommandFailedError` on failure.
   */
  async push(projectId: ProjectId, input: GitPushInput): Promise<Result<GitPushResult, GitPushError>> {
    return this.remoteOps.push(projectId, input);
  }

  /**
   * Gives an existing project a working tree attached to a branch of an existing remote, leaving its
   * files as they are. Delegates to {@link RemoteOps.attachToRemote}.
   *
   * @param projectId - The project whose files the working tree is created around.
   * @param input - The remote URL, the credential, and the branch to track.
   * @returns The tracked branch and the remote tip it was attached at; the typed refusals
   *   {@link RemoteOps.attachToRemote} documents on failure.
   */
  async attachToRemote(projectId: ProjectId, input: GitAttachInput): Promise<Result<GitAttachOutcome, GitAttachError>> {
    return this.remoteOps.attachToRemote(projectId, input);
  }

  /**
   * Initializes git on a previously non-git project's working tree and publishes it to a fresh,
   * empty remote. Delegates to {@link RemoteOps.initializeAndPublish}.
   *
   * @param projectId - The project whose working tree to initialize and publish.
   * @param input - The remote URL, the plaintext token to authenticate with, and the branch to
   *   publish under (defaults to `'main'`).
   * @returns The initial commit's hash and the branch it was published under; a
   *   `RemoteAlreadyInitializedError`, `RepositoryUnreachableError`, `AuthenticationFailedError`, or
   *   `GitCommandFailedError` on failure.
   */
  async initializeAndPublish(
    projectId: ProjectId,
    input: GitInitializeInput,
  ): Promise<Result<GitInitializeOutcome, GitInitializeError>> {
    return this.remoteOps.initializeAndPublish(projectId, input);
  }

  /**
   * Fetches `input.branch` from the remote into the project's remote-tracking ref. Delegates to
   * {@link RemoteOps.fetch}.
   *
   * @param projectId - The project whose working tree's remote-tracking ref to update.
   * @param input - The remote URL, the plaintext token to authenticate with, and the branch to fetch.
   * @returns The remote-tracking ref's new tip on success; a `RepositoryUnreachableError`,
   *   `AuthenticationFailedError`, or `GitCommandFailedError` on failure.
   */
  async fetch(
    projectId: ProjectId,
    input: GitFetchInput,
  ): Promise<Result<GitFetchResult, RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError>> {
    return this.remoteOps.fetch(projectId, input);
  }

  /**
   * Fetches `input.branch` for a background status refresh, tolerating a branch the remote does not
   * have. Delegates to {@link RemoteOps.fetchIfPublished}.
   *
   * @param projectId - The project whose working tree's remote-tracking ref to update.
   * @param input - The remote URL, the plaintext token to authenticate with, and the branch to fetch.
   * @returns The remote-tracking ref's new tip, or null when the remote has no such branch; a
   *   `RepositoryUnreachableError`, `AuthenticationFailedError`, or `GitCommandFailedError` on failure.
   */
  async fetchIfPublished(
    projectId: ProjectId,
    input: GitFetchInput,
  ): Promise<
    Result<GitPublishedFetchResult, RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError>
  > {
    return this.remoteOps.fetchIfPublished(projectId, input);
  }

  /**
   * Downloads the Large File Storage objects a branch about to be checked out references, so the
   * switch's offline checkout smudges real content. Delegates to
   * {@link RemoteOps.fetchLargeFilesForBranch}.
   *
   * @param projectId - The project whose local LFS store to fill.
   * @param input - The remote URL, the credential, and the target branch.
   * @returns Success once every object is local (or none is needed); a typed failure otherwise.
   */
  async fetchLargeFilesForBranch(
    projectId: ProjectId,
    input: GitFetchInput,
  ): Promise<Result<void, RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError>> {
    return this.remoteOps.fetchLargeFilesForBranch(projectId, input);
  }

  /**
   * Compares a local branch against its already-fetched remote-tracking ref. Delegates to
   * {@link LocalReadOps.getBehindAhead}.
   *
   * @param projectId - The project whose working tree to compare.
   * @param branch - The local branch to compare against its remote-tracking ref.
   * @returns The `{ behind, ahead, published }` standing; a `GitCommandFailedError` when the
   *   underlying command fails or its output is unparseable.
   */
  async getBehindAhead(projectId: ProjectId, branch: string): Promise<Result<GitBehindAhead, GitCommandFailedError>> {
    return this.localReadOps.getBehindAhead(projectId, branch);
  }

  /**
   * Previews what a fetch-then-merge pull would bring in, without changing anything beyond the
   * remote-tracking ref. Delegates to {@link LocalReadOps.previewPull}.
   *
   * @param projectId - The project whose incoming changes to preview.
   * @param input - The remote URL, the plaintext token to authenticate with, and the branch to preview.
   * @returns The incoming commits (newest first) and the paths they touch; a
   *   `RepositoryUnreachableError`, `AuthenticationFailedError`, or `GitCommandFailedError` on failure.
   */
  async previewPull(
    projectId: ProjectId,
    input: GitPreviewPullInput,
  ): Promise<
    Result<GitPreviewPullResult, RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError>
  > {
    return this.localReadOps.previewPull(projectId, input);
  }

  /**
   * Previews what a push would send out, without changing anything. Delegates to
   * {@link LocalReadOps.previewPush}.
   *
   * @param projectId - The project whose outgoing changes to preview.
   * @param input - The branch to preview.
   * @returns The outgoing commits (newest first) and the paths they touch; a `GitCommandFailedError`
   *   when the underlying git command fails for a reason other than a missing remote-tracking ref.
   */
  async previewPush(
    projectId: ProjectId,
    input: GitPreviewPushInput,
  ): Promise<Result<GitPreviewPushResult, GitCommandFailedError>> {
    return this.localReadOps.previewPush(projectId, input);
  }

  /**
   * Runs a local three-way merge of the already-fetched remote-tracking ref into `input.branch`.
   * Delegates to {@link MergeConflictOps.merge}.
   *
   * @param projectId - The project whose working tree to merge into.
   * @param input - The branch to merge into, the live-content flush list, and the operation id the
   *   undo snapshot and any captured conflict stages are keyed by.
   * @returns A `GitMergeOutcome` — `merged` or `conflicted`; a `GitCommandFailedError` only when a
   *   git command itself fails, a flush path is unsafe, or the stage-store capture fails.
   */
  async merge(projectId: ProjectId, input: GitMergeInput): Promise<Result<GitMergeOutcome, GitCommandFailedError>> {
    return this.mergeConflictOps.merge(projectId, input);
  }

  /**
   * Lists the project's local branches and which one is currently checked out. Delegates to
   * {@link BranchOps.listBranches}.
   *
   * @param projectId - The project whose working tree to list branches for.
   * @returns The current branch and the names of the local and remote branches; a
   *   `GitCommandFailedError` when the underlying git command fails.
   */
  async listBranches(projectId: ProjectId): Promise<Result<GitBranchList, GitCommandFailedError>> {
    return this.branchOps.listBranches(projectId);
  }

  /**
   * Creates a new local branch from the current branch tip without switching to it. Delegates to
   * {@link BranchOps.createBranch}.
   *
   * @param projectId - The project whose working tree to create the branch in.
   * @param input - The new branch's name.
   * @returns The created branch on success; a `GitCommandFailedError` when the underlying git
   *   command fails, or a `BranchExistsOnRemoteError` when only the remote has that branch.
   */
  async createBranch(
    projectId: ProjectId,
    input: GitCreateBranchInput,
  ): Promise<Result<GitCreatedBranch, GitCommandFailedError | BranchExistsOnRemoteError>> {
    return this.branchOps.createBranch(projectId, input);
  }

  /**
   * Switches the project's working tree to another local branch, carrying in-progress live edits
   * across the switch. Delegates to {@link MergeConflictOps.checkout}.
   *
   * @param projectId - The project whose working tree to switch.
   * @param input - The target branch, the live-content flush list, whether to carry local edits,
   *   and the operation id the undo snapshot and any captured conflict stages are keyed by.
   * @returns A `GitCheckoutOutcome` — `switched` or `conflicted`; a `GitCommandFailedError` only
   *   when the underlying git command fails, a flush path is unsafe, or the stage-store capture fails.
   */
  async checkout(
    projectId: ProjectId,
    input: GitCheckoutInput,
  ): Promise<Result<GitCheckoutOutcome, GitCommandFailedError>> {
    return this.mergeConflictOps.checkout(projectId, input);
  }

  /**
   * Completes a previously-aborted conflicted pull by re-running the merge, applying each
   * resolution, and taking a resolving merge commit. Delegates to {@link MergeConflictOps.resolveMerge}.
   *
   * @param projectId - The project whose working tree to complete the merge in.
   * @param input - The branch, the operation id, and every conflicting file's chosen resolution.
   * @returns A `GitResolveMergeOutcome`; a `GitCommandFailedError` when the underlying git command
   *   fails, no conflict-stage store is configured for a `merged` resolution, or its bytes are missing.
   */
  async resolveMerge(
    projectId: ProjectId,
    input: GitResolveMergeInput,
  ): Promise<Result<GitResolveMergeOutcome, GitCommandFailedError>> {
    return this.mergeConflictOps.resolveMerge(projectId, input);
  }

  /**
   * Finishes or takes back what an earlier run of the operation left half-done. Delegates to
   * {@link MergeConflictOps.finishInterrupted}.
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
    return this.mergeConflictOps.finishInterrupted(projectId, operationId);
  }

  /**
   * Completes a conflicted branch switch with the choices made for its files. Delegates to
   * {@link MergeConflictOps.resolveSwitch}.
   *
   * @param projectId - The project whose switch to complete.
   * @param input - The operation and every conflict's chosen resolution.
   * @returns A `GitResolveMergeOutcome`; a `GitCommandFailedError` when a git command fails.
   */
  async resolveSwitch(
    projectId: ProjectId,
    input: GitResolveSwitchInput,
  ): Promise<Result<GitResolveMergeOutcome, GitCommandFailedError>> {
    return this.mergeConflictOps.resolveSwitch(projectId, input);
  }

  /**
   * Restores the working tree to an operation's pre-operation undo snapshot. Delegates to
   * {@link MergeConflictOps.restoreToSnapshot}.
   *
   * @param projectId - The project whose working tree to restore.
   * @param input - The operation whose snapshot to restore to.
   * @returns A `GitRestoreOutcome`; a `ChangedSinceOperationError` when work done since would be lost;
   *   a `GitCommandFailedError` when no store/snapshot is available,
   *   the recorded commit is unresolvable, or the underlying git command fails.
   */
  async restoreToSnapshot(
    projectId: ProjectId,
    input: GitRestoreToSnapshotInput,
  ): Promise<Result<GitRestoreOutcome, GitCommandFailedError | ChangedSinceOperationError>> {
    return this.mergeConflictOps.restoreToSnapshot(projectId, input);
  }

  /**
   * Reads one page of a project's commit history, newest first. Delegates to {@link LocalReadOps.log}.
   *
   * @param projectId - The project whose history to read.
   * @param options - Which page to read and how to narrow it.
   * @returns The page and the commit its walk started from; a `GitCommandFailedError` when the
   *   underlying git command fails for a reason other than an as-yet-commit-less repository.
   */
  async log(projectId: ProjectId, options: GitLogOptions): Promise<Result<GitLogPage, GitCommandFailedError>> {
    return this.localReadOps.log(projectId, options);
  }

  /**
   * Produces a unified diff — between two commits, of the uncommitted working changes, or of a live
   * editor override. Delegates to {@link LocalReadOps.diff}.
   *
   * @param projectId - The project whose working tree (and/or history) to diff.
   * @param input - What to diff — two commits, or the uncommitted working changes, optionally scoped
   *   to one file, optionally overriding that file's content with live text.
   * @returns The unified diff text (empty when there is no difference); a `GitCommandFailedError`
   *   when the underlying git command fails.
   */
  async diff(projectId: ProjectId, input: GitDiffInput): Promise<Result<GitDiffResult, GitCommandFailedError>> {
    return this.localReadOps.diff(projectId, input);
  }

  /**
   * Lists the files a commit, or the working tree, changed. Delegates to
   * {@link FileDiffReads.listChangedFiles}.
   *
   * @param projectId - The project whose repository to read.
   * @param input - The commit to list, or nothing for the working tree.
   * @returns The changed files in path order; a `GitCommandFailedError` when the commit is unknown
   *   or a git command fails.
   */
  async listChangedFiles(
    projectId: ProjectId,
    input: GitListChangedFilesInput,
  ): Promise<Result<GitChangedFile[], GitCommandFailedError>> {
    return this.fileDiffReads.listChangedFiles(projectId, input);
  }

  /**
   * Reads both full sides of one changed file. Delegates to {@link FileDiffReads.readFileVersions}.
   *
   * @param projectId - The project whose repository to read.
   * @param input - The commit (or working tree), the path and its pre-change path, and the size cap.
   * @returns Both sides; a `GitCommandFailedError` when a path leaves the working tree, the commit is
   *   unknown, or a git command fails.
   */
  async readFileVersions(
    projectId: ProjectId,
    input: GitReadFileVersionsInput,
  ): Promise<Result<GitFileVersions, GitCommandFailedError>> {
    return this.fileDiffReads.readFileVersions(projectId, input);
  }

  /**
   * Reads per-line authorship for a single project-relative file. Delegates to
   * {@link LocalReadOps.blame}.
   *
   * @param projectId - The project whose file to blame.
   * @param input - The project-relative file path, and the optional commit to blame it as of.
   * @returns Every line's authorship, in file order; a `GitCommandFailedError` when the underlying
   *   git command fails.
   */
  async blame(
    projectId: ProjectId,
    input: { readonly path: string; readonly ref?: string },
  ): Promise<Result<GitBlameLine[], GitCommandFailedError>> {
    return this.localReadOps.blame(projectId, input);
  }

  /**
   * Reads the checked-out commit and a digest of each given file. Delegates to
   * {@link LocalReadOps.readContentState}.
   *
   * @param projectId - The project whose working tree to read.
   * @param paths - The files to digest, project-relative.
   * @returns The state; a `GitCommandFailedError` when a path is unsafe or cannot be read.
   */
  async readContentState(
    projectId: ProjectId,
    paths: readonly string[],
  ): Promise<Result<GitContentState, GitCommandFailedError>> {
    return this.localReadOps.readContentState(projectId, paths);
  }

  /**
   * Restores the given files in the working tree, dropping their uncommitted changes, and returns
   * the resulting change-set. Delegates to {@link LocalReadOps.discardChanges}.
   *
   * @param projectId - The project whose working tree to restore.
   * @param input - The paths to restore, and, optionally, the commit to restore them from.
   * @returns The resulting change-set on success; a `GitCommandFailedError` when a path is unsafe or
   *   the underlying git command fails.
   */
  async discardChanges(
    projectId: ProjectId,
    input: GitDiscardInput,
  ): Promise<Result<GitMergeFileChange[], GitCommandFailedError>> {
    return this.localReadOps.discardChanges(projectId, input);
  }
}
