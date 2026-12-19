import { ProjectId } from '../../../src/value-objects/ids/project-id';
import type { ChangedSinceOperationError } from '../../../src/errors/git/changed-since-operation';
import { GitCommandFailedError } from '../../../src/errors/git/git-command-failed';
import { WorkingTreeMissingError } from '../../../src/errors/git/working-tree-missing';
import { RepositoryUnreachableError } from '../../../src/errors/git/repository-unreachable';
import { AuthenticationFailedError } from '../../../src/errors/git/authentication-failed';
import {
  ClonedRepository,
  GitAmendError,
  GitAmendInput,
  GitBehindAhead,
  GitBlameLine,
  GitBranchList,
  GitCheckoutInput,
  GitCheckoutOutcome,
  GitCloneInput,
  GitCommandRunner,
  GitCommitInput,
  GitCommitResult,
  GitIndexSnapshot,
  GitCreateBranchInput,
  GitCreatedBranch,
  GitDiffInput,
  GitDiffResult,
  GitChangedFile,
  GitFileVersions,
  GitListChangedFilesInput,
  GitReadFileVersionsInput,
  GitContentState,
  GitDiscardInput,
  GitFetchInput,
  GitFetchResult,
  GitPublishedFetchResult,
  GitInitializeError,
  GitInitializeInput,
  GitInitializeOutcome,
  GitAttachError,
  GitAttachInput,
  GitAttachOutcome,
  GitLogEntry,
  GitLogOptions,
  GitLogPage,
  GitMergeFileChange,
  GitMergeInput,
  GitMergeOutcome,
  GitPreviewPullInput,
  GitPreviewPullResult,
  GitPreviewPushInput,
  GitPreviewPushResult,
  GitPushError,
  GitPushInput,
  GitPushResult,
  GitRemoteAccessCheck,
  GitRemoteBranchListing,
  GitStatusOptions,
  GitResolveMergeInput,
  GitResolveMergeOutcome,
  GitRestoreOutcome,
  GitRestoreToSnapshotInput,
  GitResolveSwitchInput,
  GitInterruptedOperation,
  GitWorkingTreeStatus,
} from '../../../src/ports/git/git-command-runner';
import { GitOperationId } from '../../../src/value-objects/ids/git-operation-id';
import { Result } from '../../../src/types/result';

/** In-memory implementation of GitCommandRunner for use in tests. */
export class InMemoryGitCommandRunner implements GitCommandRunner {
  private readonly statuses = new Map<string, GitWorkingTreeStatus>();
  private readonly statusFailures = new Map<string, GitCommandFailedError | WorkingTreeMissingError>();
  private readonly remoteAccessFailures = new Map<
    string,
    RepositoryUnreachableError | AuthenticationFailedError
  >();
  private readonly remoteBranchListings = new Map<string, GitRemoteBranchListing>();
  private readonly clonedRepositories = new Map<string, ClonedRepository>();
  private readonly cloneFailures = new Map<
    string,
    RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError
  >();
  private readonly stageFailures = new Map<string, GitCommandFailedError>();
  private readonly unstageFailures = new Map<string, GitCommandFailedError>();
  private readonly captureIndexFailures = new Map<string, GitCommandFailedError>();
  private readonly restoreIndexFailures = new Map<string, GitCommandFailedError>();
  private readonly commitFailures = new Map<string, GitCommandFailedError>();
  private readonly commitResults = new Map<string, GitCommitResult>();
  private readonly amendCommitFailures = new Map<string, GitAmendError>();
  private readonly amendCommitResults = new Map<string, GitCommitResult>();
  private readonly pushFailures = new Map<string, GitPushError>();
  private readonly pushResults = new Map<string, GitPushResult>();
  private readonly initializeAndPublishFailures = new Map<string, GitInitializeError>();
  private readonly initializeAndPublishOutcomes = new Map<string, GitInitializeOutcome>();
  private readonly fetchFailures = new Map<
    string,
    RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError
  >();
  private readonly fetchResults = new Map<string, GitFetchResult>();
  private readonly unpublishedBranchProjects = new Set<string>();
  private readonly behindAheadFailures = new Map<string, GitCommandFailedError>();
  private readonly behindAheadResults = new Map<string, GitBehindAhead>();
  private readonly logFailures = new Map<string, GitCommandFailedError>();
  private readonly logResults = new Map<string, GitLogEntry[]>();
  private readonly diffFailures = new Map<string, GitCommandFailedError>();
  private readonly diffResults = new Map<string, GitDiffResult>();
  private readonly previewPullFailures = new Map<
    string,
    RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError
  >();
  private readonly previewPullResults = new Map<string, GitPreviewPullResult>();
  private readonly previewPushFailures = new Map<string, GitCommandFailedError>();
  private readonly previewPushResults = new Map<string, GitPreviewPushResult>();
  private readonly blameFailures = new Map<string, GitCommandFailedError>();
  private readonly blameResults = new Map<string, GitBlameLine[]>();
  private readonly mergeFailures = new Map<string, GitCommandFailedError>();
  private readonly mergeOutcomes = new Map<string, GitMergeOutcome>();
  private readonly createBranchFailures = new Map<string, GitCommandFailedError>();
  private readonly createBranchResults = new Map<string, GitCreatedBranch>();
  private readonly branchListFailures = new Map<string, GitCommandFailedError>();
  private readonly branchLists = new Map<string, GitBranchList>();
  private readonly checkoutFailures = new Map<string, GitCommandFailedError>();
  private readonly checkoutOutcomes = new Map<string, GitCheckoutOutcome>();
  private readonly resolveMergeFailures = new Map<string, GitCommandFailedError>();
  private readonly resolveMergeOutcomes = new Map<string, GitResolveMergeOutcome>();
  private readonly restoreToSnapshotFailures = new Map<string, GitCommandFailedError | ChangedSinceOperationError>();
  private readonly restoreToSnapshotOutcomes = new Map<string, GitRestoreOutcome>();
  private readonly workingFiles = new Map<string, Map<string, string | null>>();
  private readonly headCommits = new Map<string, string | null>();
  private readonly discardChangesFailures = new Map<string, GitCommandFailedError>();
  private readonly discardChangesResults = new Map<string, GitMergeFileChange[]>();

  /** Every call made to `getStatus`, in call order, for asserting use-case interactions. */
  readonly statusCalls: ProjectId[] = [];

  /** The options each `getStatus` call asked for, in call order (`includeIgnored` normalised to a boolean). */
  readonly statusOptionCalls: { includeIgnored: boolean }[] = [];

  /** Every call made to `checkRemoteAccess`, in call order, for asserting use-case interactions. */
  readonly remoteAccessCalls: GitRemoteAccessCheck[] = [];

  /** Every call made to `listRemoteBranches`, in call order, for asserting use-case interactions. */
  readonly remoteBranchListCalls: GitRemoteAccessCheck[] = [];

  /** Every call made to `clone`, in call order, for asserting use-case interactions. */
  readonly cloneCalls: GitCloneInput[] = [];

  /** Every call made to `stage`, in call order, for asserting use-case interactions. */
  readonly stageCalls: { projectId: ProjectId; paths: readonly string[] }[] = [];

  /** Every call made to `unstage`, in call order, for asserting use-case interactions. */
  readonly unstageCalls: { projectId: ProjectId; paths: readonly string[] }[] = [];

  /** Every snapshot `captureIndex` handed out, in call order. */
  readonly capturedIndexSnapshots: { projectId: ProjectId; snapshot: GitIndexSnapshot }[] = [];

  /** Every call made to `restoreIndex`, in call order, with the snapshot it was asked to restore. */
  readonly restoreIndexCalls: { projectId: ProjectId; snapshot: GitIndexSnapshot }[] = [];

  /** Every call made to `commit`, in call order, for asserting the flush list and author. */
  readonly commitCalls: { projectId: ProjectId; input: GitCommitInput }[] = [];

  /** Every call made to `amendCommit`, in call order, for asserting the flush list, author, and optional message. */
  readonly amendCommitCalls: { projectId: ProjectId; input: GitAmendInput }[] = [];

  /** Every call made to `push`, in call order, for asserting the remote URL, token, and branch pushed. */
  readonly pushCalls: { projectId: ProjectId; input: GitPushInput }[] = [];

  /** Every call made to `initializeAndPublish`, in call order, for asserting the remote URL, token, and branch published. */
  readonly initializeAndPublishCalls: { projectId: ProjectId; input: GitInitializeInput }[] = [];

  /** Every call made to `fetch`, in call order, for asserting the remote URL, token, and branch fetched. */
  readonly fetchCalls: { projectId: ProjectId; input: GitFetchInput }[] = [];

  /** Every call made to `fetchIfPublished`, in call order, for asserting the remote URL, token, and branch fetched. */
  readonly fetchIfPublishedCalls: { projectId: ProjectId; input: GitFetchInput }[] = [];

  /** Every call made to `getBehindAhead`, in call order, for asserting the branch compared. */
  readonly behindAheadCalls: { projectId: ProjectId; branch: string }[] = [];

  /** Every call made to `log`, in call order, for asserting the path/limit options. */
  readonly logCalls: { projectId: ProjectId; options: GitLogOptions }[] = [];

  /** Every call made to `diff`, in call order, for asserting the exact input passed. */
  readonly diffCalls: { projectId: ProjectId; input: GitDiffInput }[] = [];

  /** Every call made to `previewPull`, in call order, for asserting the remote URL, token, and branch previewed. */
  readonly previewPullCalls: { projectId: ProjectId; input: GitPreviewPullInput }[] = [];

  /** Every call made to `previewPush`, in call order, for asserting the branch previewed. */
  readonly previewPushCalls: { projectId: ProjectId; input: GitPreviewPushInput }[] = [];

  /** Every call made to `blame`, in call order, for asserting the exact path/ref passed. */
  readonly blameCalls: { projectId: ProjectId; input: { readonly path: string; readonly ref?: string } }[] = [];

  /** Every call made to `merge`, in call order, for asserting the flush list and branch merged. */
  readonly mergeCalls: { projectId: ProjectId; input: GitMergeInput }[] = [];

  /** Every call made to `createBranch`, in call order, for asserting the requested name. */
  readonly createBranchCalls: { projectId: ProjectId; input: GitCreateBranchInput }[] = [];

  /** Every call made to `listBranches`, in call order, for asserting use-case interactions. */
  readonly listBranchesCalls: ProjectId[] = [];

  /** Every call made to `checkout`, in call order, for asserting the flush list, branch, and stash flag. */
  readonly checkoutCalls: { projectId: ProjectId; input: GitCheckoutInput }[] = [];

  /** Every call made to `resolveMerge`, in call order, for asserting the branch and resolutions. */
  readonly resolveMergeCalls: { projectId: ProjectId; input: GitResolveMergeInput }[] = [];

  /** Every call made to `restoreToSnapshot`, in call order, for asserting the operation id. */
  readonly restoreToSnapshotCalls: { projectId: ProjectId; input: GitRestoreToSnapshotInput }[] = [];

  /** Every call made to `discardChanges`, in call order, for asserting the exact paths/fromCommit. */
  readonly discardChangesCalls: { projectId: ProjectId; input: GitDiscardInput }[] = [];

  /** Configures the status `getStatus` returns for a project. */
  seedStatus(projectId: ProjectId, status: GitWorkingTreeStatus): void {
    this.statuses.set(projectId.value, status);
  }

  /** Configures `getStatus` to fail for a project, taking priority over any seeded status. */
  seedStatusFailure(projectId: ProjectId, error: GitCommandFailedError | WorkingTreeMissingError): void {
    this.statusFailures.set(projectId.value, error);
  }

  /**
   * Returns the seeded status for the project, the seeded failure if one was
   * configured, or a generic `GitCommandFailedError` if nothing was seeded.
   */
  async getStatus(
    projectId: ProjectId,
    options?: GitStatusOptions,
  ): Promise<Result<GitWorkingTreeStatus, GitCommandFailedError | WorkingTreeMissingError>> {
    this.statusCalls.push(projectId);
    const includeIgnored = options?.includeIgnored === true;
    this.statusOptionCalls.push({ includeIgnored });

    const failure = this.statusFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const status = this.statuses.get(projectId.value);
    if (!status) {
      return { success: false, error: new GitCommandFailedError('No working tree status configured for this project') };
    }

    // Like the real adapter, the ignored listing is only produced when it was asked for.
    if (!includeIgnored) {
      return { success: true, value: { currentBranch: status.currentBranch, changes: status.changes } };
    }
    return { success: true, value: status };
  }

  /** Configures `checkRemoteAccess` to fail for a remote URL, taking priority over success. */
  seedRemoteAccessFailure(
    remoteUrl: string,
    error: RepositoryUnreachableError | AuthenticationFailedError,
  ): void {
    this.remoteAccessFailures.set(remoteUrl, error);
  }

  /**
   * Records the call and reports success, unless a failure was seeded for this remote URL via
   * `seedRemoteAccessFailure`.
   */
  async checkRemoteAccess(
    check: GitRemoteAccessCheck,
  ): Promise<Result<void, RepositoryUnreachableError | AuthenticationFailedError>> {
    this.remoteAccessCalls.push(check);

    const failure = this.remoteAccessFailures.get(check.remoteUrl);
    if (failure) return { success: false, error: failure };

    return { success: true, value: undefined };
  }

  /** Every call made to `checkPushAccess`, in call order. */
  readonly pushAccessCalls: GitRemoteAccessCheck[] = [];
  private readonly pushAccessFailures = new Map<string, RepositoryUnreachableError | AuthenticationFailedError>();

  /** Configures `checkPushAccess` to fail for a remote URL — a token that may read but not push, say. */
  seedPushAccessFailure(remoteUrl: string, error: RepositoryUnreachableError | AuthenticationFailedError): void {
    this.pushAccessFailures.set(remoteUrl, error);
  }

  /** Records the call and reports success, unless a failure was seeded via `seedPushAccessFailure`. */
  async checkPushAccess(
    check: GitRemoteAccessCheck,
  ): Promise<Result<void, RepositoryUnreachableError | AuthenticationFailedError>> {
    this.pushAccessCalls.push(check);
    const failure = this.pushAccessFailures.get(check.remoteUrl);
    return failure ? { success: false, error: failure } : { success: true, value: undefined };
  }

  /** Configures `listRemoteBranches` to report `listing` for a remote URL. */
  seedRemoteBranches(remoteUrl: string, listing: GitRemoteBranchListing): void {
    this.remoteBranchListings.set(remoteUrl, listing);
  }

  /**
   * Records the call and reports the listing seeded for this remote URL (an empty remote when none
   * was seeded), unless a failure was seeded for it via `seedRemoteAccessFailure` — the same probe
   * `checkRemoteAccess` runs, so the two share their failures.
   */
  async listRemoteBranches(
    check: GitRemoteAccessCheck,
  ): Promise<Result<GitRemoteBranchListing, RepositoryUnreachableError | AuthenticationFailedError>> {
    this.remoteBranchListCalls.push(check);

    const failure = this.remoteAccessFailures.get(check.remoteUrl);
    if (failure) return { success: false, error: failure };

    return {
      success: true,
      value: this.remoteBranchListings.get(check.remoteUrl) ?? { defaultBranch: null, branches: [] },
    };
  }

  /** Configures `clone` to return `repository` for a remote URL; it holds no skipped entries unless given. */
  seedClone(remoteUrl: string, repository: Omit<ClonedRepository, 'skipped'> & Partial<Pick<ClonedRepository, 'skipped'>>): void {
    this.clonedRepositories.set(remoteUrl, { skipped: [], ...repository });
  }

  /** Configures `clone` to fail for a remote URL, taking priority over any seeded repository. */
  seedCloneFailure(
    remoteUrl: string,
    error: RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError,
  ): void {
    this.cloneFailures.set(remoteUrl, error);
  }

  /**
   * Returns the seeded repository for the remote URL, the seeded failure if one was configured, or
   * a generic `GitCommandFailedError` if nothing was seeded.
   */
  async clone(
    input: GitCloneInput,
  ): Promise<Result<ClonedRepository, RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError>> {
    this.cloneCalls.push(input);

    const failure = this.cloneFailures.get(input.remoteUrl);
    if (failure) return { success: false, error: failure };

    const repository = this.clonedRepositories.get(input.remoteUrl);
    if (!repository) {
      return { success: false, error: new GitCommandFailedError('No clone result configured for this remote') };
    }

    return { success: true, value: repository };
  }

  /** Configures `stage` to fail for a project, taking priority over its default success. */
  seedStageFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.stageFailures.set(projectId.value, error);
  }

  /**
   * Records the call and reports success, unless a failure was seeded for this project via
   * `seedStageFailure`. Does not itself mutate any seeded `getStatus` result — seed the status a
   * test expects `getStatus` to return after staging via `seedStatus`.
   */
  async stage(projectId: ProjectId, paths: readonly string[]): Promise<Result<void, GitCommandFailedError>> {
    this.stageCalls.push({ projectId, paths });

    const failure = this.stageFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    return { success: true, value: undefined };
  }

  /** Configures `captureIndex` to fail for a project, taking priority over its default success. */
  seedCaptureIndexFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.captureIndexFailures.set(projectId.value, error);
  }

  /** Configures `restoreIndex` to fail for a project (the call is still recorded). */
  seedRestoreIndexFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.restoreIndexFailures.set(projectId.value, error);
  }

  /**
   * Hands out a fresh snapshot — distinct by identity, so a test can tell which one a later
   * `restoreIndex` was given — and records it, unless a failure was seeded for this project via
   * `seedCaptureIndexFailure`, in which case nothing is recorded.
   */
  async captureIndex(projectId: ProjectId): Promise<Result<GitIndexSnapshot, GitCommandFailedError>> {
    const failure = this.captureIndexFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };
    const snapshot: GitIndexSnapshot = { bytes: Uint8Array.of(this.capturedIndexSnapshots.length) };
    this.capturedIndexSnapshots.push({ projectId, snapshot });
    return { success: true, value: snapshot };
  }

  /**
   * Records the call and reports success, unless a failure was seeded for this project via
   * `seedRestoreIndexFailure`.
   */
  async restoreIndex(projectId: ProjectId, snapshot: GitIndexSnapshot): Promise<Result<void, GitCommandFailedError>> {
    this.restoreIndexCalls.push({ projectId, snapshot });
    const failure = this.restoreIndexFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };
    return { success: true, value: undefined };
  }

  /** Configures `unstage` to fail for a project, taking priority over its default success. */
  seedUnstageFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.unstageFailures.set(projectId.value, error);
  }

  /**
   * Records the call and reports success, unless a failure was seeded for this project via
   * `seedUnstageFailure`. Does not itself mutate any seeded `getStatus` result — seed the status a
   * test expects `getStatus` to return after unstaging via `seedStatus`.
   */
  async unstage(projectId: ProjectId, paths: readonly string[]): Promise<Result<void, GitCommandFailedError>> {
    this.unstageCalls.push({ projectId, paths });

    const failure = this.unstageFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    return { success: true, value: undefined };
  }

  /** Configures `commit` to fail for a project, taking priority over its default success. */
  seedCommitFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.commitFailures.set(projectId.value, error);
  }

  /** Configures the `GitCommitResult` `commit` returns for a project on success. */
  seedCommitResult(projectId: ProjectId, result: GitCommitResult): void {
    this.commitResults.set(projectId.value, result);
  }

  /**
   * Records the call — including the exact flush list and author, so a test can assert them — and
   * returns the seeded `GitCommitResult` (or a canned default), unless a failure was seeded for
   * this project via `seedCommitFailure`. Records no working-tree writes: the flush list is
   * captured verbatim for assertion only.
   */
  async commit(projectId: ProjectId, input: GitCommitInput): Promise<Result<GitCommitResult, GitCommandFailedError>> {
    this.commitCalls.push({ projectId, input });

    const failure = this.commitFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const seeded = this.commitResults.get(projectId.value);
    const result: GitCommitResult = seeded ?? {
      hash: '0000000000000000000000000000000000000000',
      message: input.message,
      authoredAt: new Date('2024-01-01T00:00:00.000Z'),
    };

    return { success: true, value: result };
  }

  /**
   * Configures `amendCommit` to fail for a project, taking priority over its default success — seed with a
   *  `CommitAlreadyPushedError` or a generic `GitCommandFailedError` to exercise each of `amendCommit`'s typed
   *  refusals.
   */
  seedAmendCommitFailure(projectId: ProjectId, error: GitAmendError): void {
    this.amendCommitFailures.set(projectId.value, error);
  }

  /** Configures the `GitCommitResult` `amendCommit` returns for a project on success. */
  seedAmendCommitResult(projectId: ProjectId, result: GitCommitResult): void {
    this.amendCommitResults.set(projectId.value, result);
  }

  /**
   * Records the call — including the exact flush list, author, and optional message, so a test can assert
   * them — and returns the seeded `GitCommitResult` (or a canned default), unless a failure was seeded for
   * this project via `seedAmendCommitFailure`. Records no working-tree writes: the flush list is captured
   * verbatim for assertion only.
   */
  async amendCommit(projectId: ProjectId, input: GitAmendInput): Promise<Result<GitCommitResult, GitAmendError>> {
    this.amendCommitCalls.push({ projectId, input });

    const failure = this.amendCommitFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const seeded = this.amendCommitResults.get(projectId.value);
    const result: GitCommitResult = seeded ?? {
      hash: '0000000000000000000000000000000000000000',
      message: input.message ?? 'the original commit message',
      authoredAt: new Date('2024-01-01T00:00:00.000Z'),
    };

    return { success: true, value: result };
  }

  /**
   * Configures `push` to fail for a project, taking priority over any seeded result — seed with a
   * `NonFastForwardError`, `RepositoryUnreachableError`, `AuthenticationFailedError`, or a generic
   * `GitCommandFailedError` to exercise each of `push`'s typed refusals.
   */
  seedPushFailure(projectId: ProjectId, error: GitPushError): void {
    this.pushFailures.set(projectId.value, error);
  }

  /** Configures the `GitPushResult` `push` returns for a project on success. */
  seedPush(projectId: ProjectId, result: GitPushResult): void {
    this.pushResults.set(projectId.value, result);
  }

  /**
   * Records the call — including the exact remote URL, token, and branch, so a test can assert
   * them — and returns the seeded `GitPushResult`, unless a failure was seeded for this project via
   * `seedPushFailure`, in which case that failure takes priority.
   */
  async push(projectId: ProjectId, input: GitPushInput): Promise<Result<GitPushResult, GitPushError>> {
    this.pushCalls.push({ projectId, input });

    const failure = this.pushFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const result = this.pushResults.get(projectId.value);
    if (!result) {
      return { success: false, error: new GitCommandFailedError('No push result configured for this project') };
    }

    return { success: true, value: result };
  }

  /** Configures the `GitInitializeOutcome` `initializeAndPublish` returns for a project on success. */
  seedInitializeAndPublish(projectId: ProjectId, outcome: GitInitializeOutcome): void {
    this.initializeAndPublishOutcomes.set(projectId.value, outcome);
  }

  /**
   * Configures `initializeAndPublish` to fail for a project, taking priority over any seeded
   * outcome — seed with a `RemoteAlreadyInitializedError`, `RepositoryUnreachableError`,
   * `AuthenticationFailedError`, or a generic `GitCommandFailedError` to exercise each of
   * `initializeAndPublish`'s typed refusals.
   */
  seedInitializeAndPublishFailure(projectId: ProjectId, error: GitInitializeError): void {
    this.initializeAndPublishFailures.set(projectId.value, error);
  }

  /**
   * Records the call — including the exact remote URL, token, and branch, so a test can assert
   * them — and returns the seeded `GitInitializeOutcome`, unless a failure was seeded for this
   * project via `seedInitializeAndPublishFailure`, in which case that failure takes priority.
   */
  async initializeAndPublish(
    projectId: ProjectId,
    input: GitInitializeInput,
  ): Promise<Result<GitInitializeOutcome, GitInitializeError>> {
    this.initializeAndPublishCalls.push({ projectId, input });

    const failure = this.initializeAndPublishFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const outcome = this.initializeAndPublishOutcomes.get(projectId.value);
    if (!outcome) {
      return {
        success: false,
        error: new GitCommandFailedError('No initialize-and-publish outcome configured for this project'),
      };
    }

    return { success: true, value: outcome };
  }

  /** Every call made to `attachToRemote`, in call order, for asserting the remote, credential and branch. */
  readonly attachToRemoteCalls: { projectId: ProjectId; input: GitAttachInput }[] = [];

  private readonly attachToRemoteFailures = new Map<string, GitAttachError>();

  /** Configures `attachToRemote` to fail for a project with one of its typed refusals. */
  seedAttachToRemoteFailure(projectId: ProjectId, error: GitAttachError): void {
    this.attachToRemoteFailures.set(projectId.value, error);
  }

  /**
   * Records the call and attaches the project to the requested branch with no remote tip (as an empty
   * remote would), unless a failure was seeded for the project.
   */
  async attachToRemote(projectId: ProjectId, input: GitAttachInput): Promise<Result<GitAttachOutcome, GitAttachError>> {
    this.attachToRemoteCalls.push({ projectId, input });
    const failure = this.attachToRemoteFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };
    return { success: true, value: { branch: input.branch ?? 'main', remoteHead: null } };
  }

  /** Configures the `GitFetchResult` `fetch` returns for a project on success. */
  seedFetch(projectId: ProjectId, result: GitFetchResult): void {
    this.fetchResults.set(projectId.value, result);
  }

  /**
   * Configures `fetch` to fail for a project, taking priority over any seeded result — seed with a
   * `RepositoryUnreachableError`, `AuthenticationFailedError`, or a generic `GitCommandFailedError`.
   */
  seedFetchFailure(
    projectId: ProjectId,
    error: RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError,
  ): void {
    this.fetchFailures.set(projectId.value, error);
  }

  /**
   * Records the call — including the exact remote URL, token, and branch, so a test can assert
   * them — and returns the seeded `GitFetchResult` (or a canned default), unless a failure was
   * seeded for this project via `seedFetchFailure`.
   */
  async fetch(
    projectId: ProjectId,
    input: GitFetchInput,
  ): Promise<Result<GitFetchResult, RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError>> {
    this.fetchCalls.push({ projectId, input });

    const failure = this.fetchFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const result = this.fetchResults.get(projectId.value) ?? { remoteHead: '0000000000000000000000000000000000000000' };

    return { success: true, value: result };
  }

  /**
   * Makes `fetchIfPublished` report that the remote has no counterpart of the fetched branch (a
   * branch created locally and never pushed): it then succeeds with a null `remoteHead`.
   */
  seedUnpublishedBranch(projectId: ProjectId): void {
    this.unpublishedBranchProjects.add(projectId.value);
  }

  /**
   * Records the call and answers from the same seeded remote state as `fetch` — the seeded failure,
   * else a null `remoteHead` for a project seeded via `seedUnpublishedBranch`, else the seeded
   * `GitFetchResult` (or the same canned default).
   */
  async fetchIfPublished(
    projectId: ProjectId,
    input: GitFetchInput,
  ): Promise<
    Result<GitPublishedFetchResult, RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError>
  > {
    this.fetchIfPublishedCalls.push({ projectId, input });

    const failure = this.fetchFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };
    if (this.unpublishedBranchProjects.has(projectId.value)) return { success: true, value: { remoteHead: null } };

    const result = this.fetchResults.get(projectId.value) ?? { remoteHead: '0000000000000000000000000000000000000000' };

    return { success: true, value: result };
  }

  /**
   * Configures the `GitBehindAhead` `getBehindAhead` returns for a project on success. `published`
   * defaults to true — the common case — so a seed need only spell it out for an unpublished branch.
   */
  seedBehindAhead(projectId: ProjectId, result: Omit<GitBehindAhead, 'published'> & { published?: boolean }): void {
    this.behindAheadResults.set(projectId.value, { published: true, ...result });
  }

  /** Configures `getBehindAhead` to fail for a project, taking priority over any seeded result. */
  seedBehindAheadFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.behindAheadFailures.set(projectId.value, error);
  }

  /**
   * Records the call — including the branch compared, so a test can assert it — and returns the
   * seeded `GitBehindAhead` (defaulting to a published `{behind: 0, ahead: 0}` when unseeded), unless a failure
   * was seeded for this project via `seedBehindAheadFailure`.
   */
  async getBehindAhead(projectId: ProjectId, branch: string): Promise<Result<GitBehindAhead, GitCommandFailedError>> {
    this.behindAheadCalls.push({ projectId, branch });

    const failure = this.behindAheadFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const result = this.behindAheadResults.get(projectId.value) ?? { behind: 0, ahead: 0, published: true };

    return { success: true, value: result };
  }

  /** Configures the `GitLogEntry[]` `log` returns for a project on success. */
  seedLog(projectId: ProjectId, entries: GitLogEntry[]): void {
    this.logResults.set(projectId.value, entries);
  }

  /** Configures `log` to fail for a project, taking priority over any seeded entries. */
  seedLogFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.logFailures.set(projectId.value, error);
  }

  /**
   * Records the call — including the exact options, so a test can assert them — and pages through
   * the seeded `GitLogEntry[]` (an empty history when unseeded) the way a bounded `git log` walk
   * would: `skip` entries passed over, then at most `limit` returned. The page's anchor is the
   * requested one, else the newest seeded entry's hash (null for an empty history). A failure
   * seeded via `seedLogFailure` takes priority. The text filters are recorded, not applied.
   */
  async log(projectId: ProjectId, options: GitLogOptions): Promise<Result<GitLogPage, GitCommandFailedError>> {
    this.logCalls.push({ projectId, options });

    const failure = this.logFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const entries = this.logResults.get(projectId.value) ?? [];
    const skip = options.skip ?? 0;
    const anchor = options.anchor ?? (entries.length > 0 ? entries[0].hash : null);

    return { success: true, value: { entries: entries.slice(skip, skip + options.limit), anchor } };
  }

  /** Configures the `GitDiffResult` `diff` returns for a project on success. */
  seedDiff(projectId: ProjectId, result: GitDiffResult): void {
    this.diffResults.set(projectId.value, result);
  }

  /** Configures `diff` to fail for a project, taking priority over any seeded result. */
  seedDiffFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.diffFailures.set(projectId.value, error);
  }

  /**
   * Records the call — including the exact input, so a test can assert `from`/`to`/`path`/
   * `currentContent` — and returns the seeded `GitDiffResult` (defaulting to an empty unified diff
   * when unseeded), unless a failure was seeded for this project via `seedDiffFailure`.
   */
  async diff(projectId: ProjectId, input: GitDiffInput): Promise<Result<GitDiffResult, GitCommandFailedError>> {
    this.diffCalls.push({ projectId, input });

    const failure = this.diffFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const result = this.diffResults.get(projectId.value) ?? { unified: '' };

    return { success: true, value: result };
  }

  private readonly changedFilesResults = new Map<string, GitChangedFile[]>();
  private readonly changedFilesFailures = new Map<string, GitCommandFailedError>();
  private readonly fileVersionsResults = new Map<string, GitFileVersions>();
  private readonly fileVersionsFailures = new Map<string, GitCommandFailedError>();

  /** Every call made to `listChangedFiles`, in call order. */
  readonly listChangedFilesCalls: { projectId: ProjectId; input: GitListChangedFilesInput }[] = [];

  /** Every call made to `readFileVersions`, in call order. */
  readonly readFileVersionsCalls: { projectId: ProjectId; input: GitReadFileVersionsInput }[] = [];

  /** Configures the files `listChangedFiles` returns for a project on success. */
  seedChangedFiles(projectId: ProjectId, files: GitChangedFile[]): void {
    this.changedFilesResults.set(projectId.value, files);
  }

  /** Configures `listChangedFiles` to fail for a project. */
  seedChangedFilesFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.changedFilesFailures.set(projectId.value, error);
  }

  /** Records the call and returns the seeded files (none when unseeded) or the seeded failure. */
  async listChangedFiles(
    projectId: ProjectId,
    input: GitListChangedFilesInput,
  ): Promise<Result<GitChangedFile[], GitCommandFailedError>> {
    this.listChangedFilesCalls.push({ projectId, input });
    const failure = this.changedFilesFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };
    return { success: true, value: this.changedFilesResults.get(projectId.value) ?? [] };
  }

  /** Configures the two sides `readFileVersions` returns for a project on success. */
  seedFileVersions(projectId: ProjectId, versions: GitFileVersions): void {
    this.fileVersionsResults.set(projectId.value, versions);
  }

  /** Configures `readFileVersions` to fail for a project. */
  seedFileVersionsFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.fileVersionsFailures.set(projectId.value, error);
  }

  /** Records the call and returns the seeded sides (both absent when unseeded) or the seeded failure. */
  async readFileVersions(
    projectId: ProjectId,
    input: GitReadFileVersionsInput,
  ): Promise<Result<GitFileVersions, GitCommandFailedError>> {
    this.readFileVersionsCalls.push({ projectId, input });
    const failure = this.fileVersionsFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };
    return {
      success: true,
      value: this.fileVersionsResults.get(projectId.value) ?? { old: { kind: 'absent' }, new: { kind: 'absent' } },
    };
  }

  /** Configures the `GitBlameLine[]` `blame` returns for a project on success. */
  seedBlame(projectId: ProjectId, lines: GitBlameLine[]): void {
    this.blameResults.set(projectId.value, lines);
  }

  /** Configures `blame` to fail for a project, taking priority over any seeded lines. */
  seedBlameFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.blameFailures.set(projectId.value, error);
  }

  /**
   * Records the call — including the exact `path`/`ref` options, so a test can assert them — and
   * returns the seeded `GitBlameLine[]` (defaulting to an empty blame when unseeded), unless a
   * failure was seeded for this project via `seedBlameFailure`.
   */
  async blame(
    projectId: ProjectId,
    input: { readonly path: string; readonly ref?: string },
  ): Promise<Result<GitBlameLine[], GitCommandFailedError>> {
    this.blameCalls.push({ projectId, input });

    const failure = this.blameFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const lines = this.blameResults.get(projectId.value) ?? [];

    return { success: true, value: lines };
  }

  /**
   * Configures the `GitMergeOutcome` `merge` returns for a project on success — a `merged` outcome
   * with its `changes`, or a `conflicted` outcome with its `conflicts`. A conflict is a seeded
   * happy-path outcome, not a failure — use `seedMergeFailure` only for an actual git command failure.
   */
  seedMerge(projectId: ProjectId, outcome: GitMergeOutcome): void {
    this.mergeOutcomes.set(projectId.value, outcome);
  }

  /** Configures `merge` to fail for a project, taking priority over any seeded outcome. */
  seedMergeFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.mergeFailures.set(projectId.value, error);
  }

  /**
   * Records the call — including the exact flush list and branch, so a test can assert them — and
   * returns the seeded `GitMergeOutcome` (defaulting to `{status: 'merged', changes: []}` when
   * unseeded), unless a failure was seeded for this project via `seedMergeFailure`. Records no
   * working-tree writes: the flush list is captured verbatim for assertion only.
   */
  async merge(projectId: ProjectId, input: GitMergeInput): Promise<Result<GitMergeOutcome, GitCommandFailedError>> {
    this.mergeCalls.push({ projectId, input });

    const failure = this.mergeFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const outcome: GitMergeOutcome = this.mergeOutcomes.get(projectId.value) ?? {
      status: 'merged',
      headCommit: '0000000000000000000000000000000000000000',
      changes: [],
    };

    return { success: true, value: outcome };
  }

  /** Configures the `GitCreatedBranch` `createBranch` returns for a project on success. */
  seedCreateBranch(projectId: ProjectId, result: GitCreatedBranch): void {
    this.createBranchResults.set(projectId.value, result);
  }

  /** Configures `createBranch` to fail for a project, taking priority over any seeded result. */
  seedCreateBranchFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.createBranchFailures.set(projectId.value, error);
  }

  /**
   * Records the call — including the exact requested name, so a test can assert it — and returns
   * the seeded `GitCreatedBranch` (defaulting to a branch named exactly as requested when
   * unseeded), unless a failure was seeded for this project via `seedCreateBranchFailure`.
   */
  async createBranch(
    projectId: ProjectId,
    input: GitCreateBranchInput,
  ): Promise<Result<GitCreatedBranch, GitCommandFailedError>> {
    this.createBranchCalls.push({ projectId, input });

    const failure = this.createBranchFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const result = this.createBranchResults.get(projectId.value) ?? { name: input.name };

    return { success: true, value: result };
  }

  /** Configures the `GitBranchList` `listBranches` returns for a project on success. */
  seedBranches(projectId: ProjectId, list: GitBranchList): void {
    this.branchLists.set(projectId.value, list);
  }

  /** Configures `listBranches` to fail for a project, taking priority over any seeded list. */
  seedBranchesFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.branchListFailures.set(projectId.value, error);
  }

  /**
   * Records the call and returns the seeded `GitBranchList` (defaulting to a single `main`
   * branch when unseeded), unless a failure was seeded for this project via `seedBranchesFailure`.
   */
  async listBranches(projectId: ProjectId): Promise<Result<GitBranchList, GitCommandFailedError>> {
    this.listBranchesCalls.push(projectId);

    const failure = this.branchListFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const list = this.branchLists.get(projectId.value) ?? { current: 'main', branches: ['main'], remoteBranches: [] };

    return { success: true, value: list };
  }

  /**
   * Configures the `GitCheckoutOutcome` `checkout` returns for a project on success — a `switched`
   * outcome with its `changes`, or a `conflicted` outcome with its `conflicts`. A conflict is a
   * seeded happy-path outcome, not a failure — use `seedCheckoutFailure` only for an actual git
   * command failure.
   */
  seedCheckout(projectId: ProjectId, outcome: GitCheckoutOutcome): void {
    this.checkoutOutcomes.set(projectId.value, outcome);
  }

  /** Configures `checkout` to fail for a project, taking priority over any seeded outcome. */
  seedCheckoutFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.checkoutFailures.set(projectId.value, error);
  }

  /**
   * Records the call — including the exact flush list, branch, and stash flag, so a test can assert
   * them — and returns the seeded `GitCheckoutOutcome` (defaulting to `{status: 'switched',
   * headCommit: '0'.repeat(40), branch: 'main', changes: []}` when unseeded), unless a failure was seeded for this
   * project via `seedCheckoutFailure`. Records no working-tree writes: the flush list is captured
   * verbatim for assertion only.
   */
  async checkout(projectId: ProjectId, input: GitCheckoutInput): Promise<Result<GitCheckoutOutcome, GitCommandFailedError>> {
    this.checkoutCalls.push({ projectId, input });

    const failure = this.checkoutFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const outcome: GitCheckoutOutcome = this.checkoutOutcomes.get(projectId.value) ?? {
      status: 'switched',
      headCommit: '0'.repeat(40),
      changes: [],
    };

    return { success: true, value: outcome };
  }

  /**
   * Configures the `GitResolveMergeOutcome` `resolveMerge` returns for a project on success — a
   * `resolved` outcome with its `changes`, or a `stillConflicted` outcome with its `conflicts`. A
   * `stillConflicted` result is a seeded happy-path outcome, not a failure — use
   * `seedResolveMergeFailure` only for an actual git command failure.
   */
  seedResolveMerge(projectId: ProjectId, outcome: GitResolveMergeOutcome): void {
    this.resolveMergeOutcomes.set(projectId.value, outcome);
  }

  /** Configures `resolveMerge` to fail for a project, taking priority over any seeded outcome. */
  seedResolveMergeFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.resolveMergeFailures.set(projectId.value, error);
  }

  /**
   * Records the call — including the exact branch and resolutions, so a test can assert them — and
   * returns the seeded `GitResolveMergeOutcome` (defaulting to `{status: 'resolved', headCommit:
   * '0'.repeat(40), branch: 'main', changes: []}` when unseeded), unless a failure was seeded for this project via
   * `seedResolveMergeFailure`.
   */
  async resolveMerge(
    projectId: ProjectId,
    input: GitResolveMergeInput,
  ): Promise<Result<GitResolveMergeOutcome, GitCommandFailedError>> {
    this.resolveMergeCalls.push({ projectId, input });

    const failure = this.resolveMergeFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const outcome: GitResolveMergeOutcome = this.resolveMergeOutcomes.get(projectId.value) ?? {
      status: 'resolved',
      headCommit: '0'.repeat(40),
      branch: 'main',
      changes: [],
    };

    return { success: true, value: outcome };
  }

  /** Every operation `finishInterrupted` was asked about, in call order. */
  readonly finishInterruptedCalls: { projectId: ProjectId; operationId: GitOperationId }[] = [];

  private readonly interruptedOutcomes = new Map<string, Result<GitInterruptedOperation | null, GitCommandFailedError>>();

  /** Configures what an earlier, interrupted run of a project's operation turns out to have left. */
  seedInterrupted(projectId: ProjectId, outcome: Result<GitInterruptedOperation | null, GitCommandFailedError>): void {
    this.interruptedOutcomes.set(projectId.value, outcome);
  }

  /** Records the call and answers as seeded, or that nothing was interrupted. */
  async finishInterrupted(
    projectId: ProjectId,
    operationId: GitOperationId,
  ): Promise<Result<GitInterruptedOperation | null, GitCommandFailedError>> {
    this.finishInterruptedCalls.push({ projectId, operationId });
    return this.interruptedOutcomes.get(projectId.value) ?? { success: true, value: null };
  }

  /** Every call made to `resolveSwitch`, in call order. */
  readonly resolveSwitchCalls: { projectId: ProjectId; input: GitResolveSwitchInput }[] = [];

  private readonly resolveSwitchOutcomes = new Map<string, Result<GitResolveMergeOutcome, GitCommandFailedError>>();

  /** Configures what `resolveSwitch` answers for a project, success or failure. */
  seedResolveSwitch(projectId: ProjectId, outcome: Result<GitResolveMergeOutcome, GitCommandFailedError>): void {
    this.resolveSwitchOutcomes.set(projectId.value, outcome);
  }

  /** Records the call and answers as seeded, or resolves onto `main` with no changes. */
  async resolveSwitch(
    projectId: ProjectId,
    input: GitResolveSwitchInput,
  ): Promise<Result<GitResolveMergeOutcome, GitCommandFailedError>> {
    this.resolveSwitchCalls.push({ projectId, input });
    return (
      this.resolveSwitchOutcomes.get(projectId.value) ?? {
        success: true,
        value: { status: 'resolved', headCommit: '0'.repeat(40), branch: 'main', changes: [] },
      }
    );
  }

  /** Configures the `GitRestoreOutcome` `restoreToSnapshot` returns for a project on success. */
  seedRestoreToSnapshot(projectId: ProjectId, outcome: GitRestoreOutcome): void {
    this.restoreToSnapshotOutcomes.set(projectId.value, outcome);
  }

  /** Configures `restoreToSnapshot` to fail for a project, taking priority over any seeded outcome. */
  seedRestoreToSnapshotFailure(projectId: ProjectId, error: GitCommandFailedError | ChangedSinceOperationError): void {
    this.restoreToSnapshotFailures.set(projectId.value, error);
  }

  /**
   * Records the call — including the exact operation id, so a test can assert it — and returns the
   * seeded `GitRestoreOutcome` (defaulting to `{headCommit: '0'.repeat(40), branch: 'main', changes:
   * []}` when unseeded), unless a failure was seeded for this project via
   * `seedRestoreToSnapshotFailure`.
   */
  async restoreToSnapshot(
    projectId: ProjectId,
    input: GitRestoreToSnapshotInput,
  ): Promise<Result<GitRestoreOutcome, GitCommandFailedError | ChangedSinceOperationError>> {
    this.restoreToSnapshotCalls.push({ projectId, input });

    const failure = this.restoreToSnapshotFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const outcome: GitRestoreOutcome = this.restoreToSnapshotOutcomes.get(projectId.value) ?? {
      headCommit: '0'.repeat(40),
      branch: 'main',
      changes: [],
    };

    return { success: true, value: outcome };
  }

  /** Configures the content `readContentState` digests for a path; an unseeded path is absent. */
  seedWorkingFile(projectId: ProjectId, path: string, content: string | null): void {
    const files = this.workingFiles.get(projectId.value) ?? new Map<string, string | null>();
    files.set(path, content);
    this.workingFiles.set(projectId.value, files);
  }

  /** Configures the checked-out commit `readContentState` reports for a project. */
  seedHeadCommit(projectId: ProjectId, headCommit: string | null): void {
    this.headCommits.set(projectId.value, headCommit);
  }

  /** Reports the seeded head commit and, as each path's digest, its seeded content. */
  async readContentState(
    projectId: ProjectId,
    paths: readonly string[],
  ): Promise<Result<GitContentState, GitCommandFailedError>> {
    const files = this.workingFiles.get(projectId.value);
    return {
      success: true,
      value: {
        headCommit: this.headCommits.get(projectId.value) ?? null,
        digests: new Map(paths.map((path) => [path, files?.get(path) ?? null])),
      },
    };
  }

  /** Configures the `GitMergeFileChange[]` `discardChanges` returns for a project on success. */
  seedDiscardChanges(projectId: ProjectId, changes: GitMergeFileChange[]): void {
    this.discardChangesResults.set(projectId.value, changes);
  }

  /** Configures `discardChanges` to fail for a project, taking priority over any seeded change-set. */
  seedDiscardChangesFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.discardChangesFailures.set(projectId.value, error);
  }

  /**
   * Records the call — including the exact paths/`fromCommit`, so a test can assert them — and
   * returns the seeded change-set (defaulting to an empty array when unseeded), unless a failure was
   * seeded for this project via `seedDiscardChangesFailure`.
   */
  async discardChanges(
    projectId: ProjectId,
    input: GitDiscardInput,
  ): Promise<Result<GitMergeFileChange[], GitCommandFailedError>> {
    this.discardChangesCalls.push({ projectId, input });

    const failure = this.discardChangesFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const changes = this.discardChangesResults.get(projectId.value) ?? [];

    return { success: true, value: changes };
  }

  /** Configures the `GitPreviewPullResult` `previewPull` returns for a project on success. */
  seedPreviewPull(projectId: ProjectId, result: GitPreviewPullResult): void {
    this.previewPullResults.set(projectId.value, result);
  }

  /**
   * Configures `previewPull` to fail for a project, taking priority over any seeded result — seed
   * with a `RepositoryUnreachableError`, `AuthenticationFailedError`, or a generic
   * `GitCommandFailedError`.
   */
  seedPreviewPullFailure(
    projectId: ProjectId,
    error: RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError,
  ): void {
    this.previewPullFailures.set(projectId.value, error);
  }

  /**
   * Records the call — including the exact remote URL, token, and branch, so a test can assert
   * them — and returns the seeded `GitPreviewPullResult` (defaulting to an empty preview when
   * unseeded), unless a failure was seeded for this project via `seedPreviewPullFailure`.
   */
  async previewPull(
    projectId: ProjectId,
    input: GitPreviewPullInput,
  ): Promise<
    Result<GitPreviewPullResult, RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError>
  > {
    this.previewPullCalls.push({ projectId, input });

    const failure = this.previewPullFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const result = this.previewPullResults.get(projectId.value) ?? { incoming: [], changedPaths: [] };

    return { success: true, value: result };
  }

  /** Configures the `GitPreviewPushResult` `previewPush` returns for a project on success. */
  seedPreviewPush(projectId: ProjectId, result: GitPreviewPushResult): void {
    this.previewPushResults.set(projectId.value, result);
  }

  /** Configures `previewPush` to fail for a project, taking priority over any seeded result. */
  seedPreviewPushFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.previewPushFailures.set(projectId.value, error);
  }

  /**
   * Records the call — including the exact branch, so a test can assert it — and returns the seeded
   * `GitPreviewPushResult` (defaulting to an empty preview when unseeded), unless a failure was
   * seeded for this project via `seedPreviewPushFailure`.
   */
  async previewPush(
    projectId: ProjectId,
    input: GitPreviewPushInput,
  ): Promise<Result<GitPreviewPushResult, GitCommandFailedError>> {
    this.previewPushCalls.push({ projectId, input });

    const failure = this.previewPushFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const result = this.previewPushResults.get(projectId.value) ?? { outgoing: [], changedPaths: [] };

    return { success: true, value: result };
  }
}
