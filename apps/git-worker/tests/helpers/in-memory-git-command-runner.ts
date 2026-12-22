import type {
  AuthenticationFailedError,
  ClonedRepository,
  GitAmendError,
  GitAmendInput,
  GitBehindAhead,
  GitBlameLine,
  GitBranchList,
  GitCheckoutInput,
  GitCheckoutOutcome,
  GitCloneInput,
  GitCommandFailedError,
  GitCommandRunner,
  GitCommitResult,
  GitIndexSnapshot,
  GitCreateBranchInput,
  GitCreatedBranch,
  GitChangedFile,
  GitDiffResult,
  GitFileVersions,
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
  GitLogPage,
  GitMergeFileChange,
  GitMergeInput,
  GitMergeOutcome,
  GitPreviewPullInput,
  GitPreviewPushInput,
  GitPreviewPullResult,
  GitPreviewPushResult,
  GitPushError,
  GitPushInput,
  GitPushResult,
  GitRemoteAccessCheck,
  GitRemoteBranchListing,
  GitResolveMergeInput,
  GitResolveMergeOutcome,
  GitRestoreOutcome,
  GitRestoreToSnapshotInput,
  GitResolveSwitchInput,
  GitOperationId,
  GitInterruptedOperation,
  GitWorkingTreeStatus,
  ProjectId,
  RepositoryTooLargeError,
  RepositoryUnreachableError,
  Result,
} from '@asciidocollab/domain';
import { WorkingTreeMissingError } from '@asciidocollab/domain';

/** Every typed way {@link InMemoryGitCommandRunner.fetch} can be seeded to fail. */
type FetchError = RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError;

/**
 * A local, minimal in-memory `GitCommandRunner` fake for this app's tests, covering what
 * `ImportRepositoryUseCase` (`clone`), `PushChangesUseCase` (`push`), and `ConnectRepositoryUseCase`
 * (`checkRemoteAccess`) exercise. See `in-memory-git-operation-repository.ts`'s class docs for why
 * this app keeps its own fakes rather than reusing `packages/domain/tests`'.
 */
export class InMemoryGitCommandRunner implements GitCommandRunner {
  private readonly remoteAccessFailures = new Map<
    string,
    RepositoryUnreachableError | AuthenticationFailedError
  >();
  private readonly remoteBranchListings = new Map<string, GitRemoteBranchListing>();
  private readonly clonedRepositories = new Map<string, ClonedRepository>();
  private readonly cloneFailures = new Map<
    string,
    RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError | RepositoryTooLargeError
  >();
  private readonly pushResults = new Map<string, GitPushResult>();
  private readonly pushFailures = new Map<string, GitPushError>();
  private readonly initializeResults = new Map<string, GitInitializeOutcome>();
  private readonly initializeFailures = new Map<string, GitInitializeError>();
  private readonly fetchResults = new Map<string, GitFetchResult>();
  private readonly fetchFailures = new Map<string, FetchError>();
  private readonly unpublishedBranchProjects = new Set<string>();
  private readonly behindAheadResults = new Map<string, GitBehindAhead>();
  private readonly behindAheadFailures = new Map<string, GitCommandFailedError>();
  private readonly mergeResults = new Map<string, GitMergeOutcome>();
  private readonly mergeFailures = new Map<string, GitCommandFailedError>();
  private readonly checkoutResults = new Map<string, GitCheckoutOutcome>();
  private readonly checkoutFailures = new Map<string, GitCommandFailedError>();
  private readonly createBranchResults = new Map<string, GitCreatedBranch>();
  private readonly createBranchFailures = new Map<string, GitCommandFailedError>();
  private readonly listBranchesResults = new Map<string, GitBranchList>();
  private readonly listBranchesFailures = new Map<string, GitCommandFailedError>();
  private readonly resolveMergeResults = new Map<string, GitResolveMergeOutcome>();
  private readonly resolveMergeFailures = new Map<string, GitCommandFailedError>();
  private readonly restoreToSnapshotResults = new Map<string, GitRestoreOutcome>();
  private readonly restoreToSnapshotFailures = new Map<string, GitCommandFailedError>();
  private readonly discardChangesResults = new Map<string, GitMergeFileChange[]>();
  private readonly workingFiles = new Map<string, Map<string, string | null>>();
  private readonly headCommits = new Map<string, string | null>();
  private readonly discardChangesFailures = new Map<string, GitCommandFailedError>();
  private readonly amendCommitResults = new Map<string, GitCommitResult>();
  private readonly amendCommitFailures = new Map<string, GitAmendError>();

  /** Every call made to `checkRemoteAccess`, in call order, for asserting interactions. */
  readonly remoteAccessCalls: GitRemoteAccessCheck[] = [];

  /** Every call made to `listRemoteBranches`, in call order, for asserting interactions. */
  readonly remoteBranchListCalls: GitRemoteAccessCheck[] = [];

  /** Every call made to `clone`, in call order, for asserting interactions. */
  readonly cloneCalls: GitCloneInput[] = [];

  /** Every call made to `push`, in call order, for asserting interactions. */
  readonly pushCalls: { projectId: ProjectId; input: GitPushInput }[] = [];

  /** Every call made to `initializeAndPublish`, in call order, for asserting interactions. */
  readonly initializeAndPublishCalls: { projectId: ProjectId; input: GitInitializeInput }[] = [];

  /** Every call made to `fetch`, in call order, for asserting interactions. */
  readonly fetchCalls: { projectId: ProjectId; input: GitFetchInput }[] = [];

  /** Every call made to `fetchIfPublished`, in call order, for asserting interactions. */
  readonly fetchIfPublishedCalls: { projectId: ProjectId; input: GitFetchInput }[] = [];

  /** Every call made to `getBehindAhead`, in call order, for asserting interactions. */
  readonly getBehindAheadCalls: { projectId: ProjectId; branch: string }[] = [];

  /** Every call made to `merge`, in call order, for asserting interactions. */
  readonly mergeCalls: { projectId: ProjectId; input: GitMergeInput }[] = [];

  /** Every call made to `checkout`, in call order, for asserting interactions. */
  readonly checkoutCalls: { projectId: ProjectId; input: GitCheckoutInput }[] = [];

  /** Every call made to `createBranch`, in call order, for asserting interactions. */
  readonly createBranchCalls: { projectId: ProjectId; input: GitCreateBranchInput }[] = [];

  /** Every call made to `listBranches`, in call order, for asserting interactions. */
  readonly listBranchesCalls: ProjectId[] = [];

  /** Every call made to `resolveMerge`, in call order, for asserting interactions. */
  readonly resolveMergeCalls: { projectId: ProjectId; input: GitResolveMergeInput }[] = [];

  /** Every call made to `restoreToSnapshot`, in call order, for asserting interactions. */
  readonly restoreToSnapshotCalls: { projectId: ProjectId; input: GitRestoreToSnapshotInput }[] = [];

  /** Every call made to `discardChanges`, in call order, for asserting interactions. */
  readonly discardChangesCalls: { projectId: ProjectId; input: GitDiscardInput }[] = [];

  /** Every call made to `amendCommit`, in call order, for asserting interactions. */
  readonly amendCommitCalls: { projectId: ProjectId; input: GitAmendInput }[] = [];

  /** Every call made to `previewPull`, in call order, for asserting the credential it was handed. */
  readonly previewPullCalls: { projectId: ProjectId; input: GitPreviewPullInput }[] = [];

  private readonly previewPullResults = new Map<string, GitPreviewPullResult>();
  /** Every call made to `previewPush`, in call order. */
  readonly previewPushCalls: { projectId: ProjectId; input: GitPreviewPushInput }[] = [];
  private readonly previewPushResults = new Map<string, GitPreviewPushResult>();

  /** Configures `previewPull` to answer `result` for `projectId`. */
  seedPreviewPull(projectId: ProjectId, result: GitPreviewPullResult): void {
    this.previewPullResults.set(projectId.value, result);
  }

  /** Configures `checkRemoteAccess` to fail for a remote URL, taking priority over its default success. */
  seedRemoteAccessFailure(remoteUrl: string, error: RepositoryUnreachableError | AuthenticationFailedError): void {
    this.remoteAccessFailures.set(remoteUrl, error);
  }

  /** Configures `clone` to return `repository` for a remote URL; it holds no skipped entries unless given. */
  seedClone(remoteUrl: string, repository: Omit<ClonedRepository, 'skipped'> & Partial<Pick<ClonedRepository, 'skipped'>>): void {
    this.clonedRepositories.set(remoteUrl, { skipped: [], ...repository });
  }

  /** Configures `clone` to fail for a remote URL, taking priority over any seeded repository. */
  seedCloneFailure(
    remoteUrl: string,
    error: RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError | RepositoryTooLargeError,
  ): void {
    this.cloneFailures.set(remoteUrl, error);
  }

  /** Configures `push` to return `result` for a project. */
  seedPush(projectId: ProjectId, result: GitPushResult): void {
    this.pushResults.set(projectId.value, result);
  }

  /** Configures what `previewPush` says a push of a project would send. */
  seedPreviewPush(projectId: ProjectId, result: GitPreviewPushResult): void {
    this.previewPushResults.set(projectId.value, result);
  }

  /** Configures `push` to fail for a project, taking priority over any seeded result. */
  seedPushFailure(projectId: ProjectId, error: GitPushError): void {
    this.pushFailures.set(projectId.value, error);
  }

  /** Configures `initializeAndPublish` to return `outcome` for a project. */
  seedInitializeAndPublish(projectId: ProjectId, outcome: GitInitializeOutcome): void {
    this.initializeResults.set(projectId.value, outcome);
  }

  /** Configures `initializeAndPublish` to fail for a project, taking priority over any seeded outcome. */
  seedInitializeAndPublishFailure(projectId: ProjectId, error: GitInitializeError): void {
    this.initializeFailures.set(projectId.value, error);
  }

  /** Configures `fetch` to return `result` for a project. */
  seedFetch(projectId: ProjectId, result: GitFetchResult): void {
    this.fetchResults.set(projectId.value, result);
  }

  /** Configures `fetch` to fail for a project, taking priority over any seeded result. */
  seedFetchFailure(projectId: ProjectId, error: FetchError): void {
    this.fetchFailures.set(projectId.value, error);
  }

  /** Makes `fetchIfPublished` report that the remote has no counterpart of the fetched branch. */
  seedUnpublishedBranch(projectId: ProjectId): void {
    this.unpublishedBranchProjects.add(projectId.value);
  }

  /**
   * Configures `getBehindAhead` to return `result` for a project. `published` defaults to true, so a
   * seed need only spell it out for an unpublished branch.
   */
  seedBehindAhead(projectId: ProjectId, result: Omit<GitBehindAhead, 'published'> & { published?: boolean }): void {
    this.behindAheadResults.set(projectId.value, { published: true, ...result });
  }

  /** Configures `getBehindAhead` to fail for a project, taking priority over any seeded result. */
  seedBehindAheadFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.behindAheadFailures.set(projectId.value, error);
  }

  /** Configures `merge` to return `outcome` (merged or conflicted) for a project. */
  seedMerge(projectId: ProjectId, outcome: GitMergeOutcome): void {
    this.mergeResults.set(projectId.value, outcome);
  }

  /** Configures `merge` to fail for a project, taking priority over any seeded outcome. */
  seedMergeFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.mergeFailures.set(projectId.value, error);
  }

  /** Configures `checkout` to return `outcome` (switched or conflicted) for a project. */
  seedCheckout(projectId: ProjectId, outcome: GitCheckoutOutcome): void {
    this.checkoutResults.set(projectId.value, outcome);
  }

  /** Configures `checkout` to fail for a project, taking priority over any seeded outcome. */
  seedCheckoutFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.checkoutFailures.set(projectId.value, error);
  }

  /** Configures `createBranch` to return `result` for a project. */
  seedCreateBranch(projectId: ProjectId, result: GitCreatedBranch): void {
    this.createBranchResults.set(projectId.value, result);
  }

  /** Configures `createBranch` to fail for a project, taking priority over any seeded result. */
  seedCreateBranchFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.createBranchFailures.set(projectId.value, error);
  }

  /** Configures `listBranches` to return `result` for a project. */
  seedListBranches(projectId: ProjectId, result: GitBranchList): void {
    this.listBranchesResults.set(projectId.value, result);
  }

  /** Configures `listBranches` to fail for a project, taking priority over any seeded result. */
  seedListBranchesFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.listBranchesFailures.set(projectId.value, error);
  }

  /** Configures `resolveMerge` to return `outcome` (resolved or stillConflicted) for a project. */
  seedResolveMerge(projectId: ProjectId, outcome: GitResolveMergeOutcome): void {
    this.resolveMergeResults.set(projectId.value, outcome);
  }

  /** Configures `resolveMerge` to fail for a project, taking priority over any seeded outcome. */
  seedResolveMergeFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.resolveMergeFailures.set(projectId.value, error);
  }

  /** Configures `restoreToSnapshot` to return `outcome` for a project. */
  seedRestoreToSnapshot(projectId: ProjectId, outcome: GitRestoreOutcome): void {
    this.restoreToSnapshotResults.set(projectId.value, outcome);
  }

  /** Configures `restoreToSnapshot` to fail for a project, taking priority over any seeded outcome. */
  seedRestoreToSnapshotFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.restoreToSnapshotFailures.set(projectId.value, error);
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

  /** Configures `discardChanges` to return `changes` for a project. */
  seedDiscardChanges(projectId: ProjectId, changes: GitMergeFileChange[]): void {
    this.discardChangesResults.set(projectId.value, changes);
  }

  /** Configures `discardChanges` to fail for a project, taking priority over any seeded result. */
  seedDiscardChangesFailure(projectId: ProjectId, error: GitCommandFailedError): void {
    this.discardChangesFailures.set(projectId.value, error);
  }

  /** Configures `amendCommit` to return `result` for a project. */
  seedAmendCommit(projectId: ProjectId, result: GitCommitResult): void {
    this.amendCommitResults.set(projectId.value, result);
  }

  /** Configures `amendCommit` to fail for a project, taking priority over any seeded result. */
  seedAmendCommitFailure(projectId: ProjectId, error: GitAmendError): void {
    this.amendCommitFailures.set(projectId.value, error);
  }

  /** Projects whose working tree `getStatus` reports as missing (see {@link seedMissingWorkingTree}). */
  private readonly missingWorkingTrees = new Set<string>();

  /** Makes `getStatus` report the project's working tree as missing, as a pre-attach connection's is. */
  seedMissingWorkingTree(projectId: ProjectId): void {
    this.missingWorkingTrees.add(projectId.value);
  }

  /**
   * Reports a seeded missing working tree; otherwise a clean tree on `main`.
   */
  async getStatus(projectId: ProjectId): Promise<Result<GitWorkingTreeStatus, GitCommandFailedError | WorkingTreeMissingError>> {
    if (this.missingWorkingTrees.has(projectId.value)) return { success: false, error: new WorkingTreeMissingError() };
    return { success: true, value: { currentBranch: 'main', changes: [] } };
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
   * was seeded), unless a remote-access failure was seeded for it — the two probes share failures.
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

  async clone(
    input: GitCloneInput,
  ): Promise<
    Result<
      ClonedRepository,
      RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError | RepositoryTooLargeError
    >
  > {
    this.cloneCalls.push(input);

    const failure = this.cloneFailures.get(input.remoteUrl);
    if (failure) return { success: false, error: failure };

    const repository = this.clonedRepositories.get(input.remoteUrl);
    if (!repository) {
      throw new Error(`no clone result seeded for ${input.remoteUrl}`);
    }

    return { success: true, value: repository };
  }

  async stage(): Promise<Result<void, GitCommandFailedError>> {
    throw new Error('not used by these tests');
  }

  async unstage(): Promise<Result<void, GitCommandFailedError>> {
    throw new Error('not used by these tests');
  }

  async captureIndex(): Promise<Result<GitIndexSnapshot, GitCommandFailedError>> {
    throw new Error('not used by these tests');
  }

  async restoreIndex(): Promise<Result<void, GitCommandFailedError>> {
    throw new Error('not used by these tests');
  }

  async commit(): Promise<Result<GitCommitResult, GitCommandFailedError>> {
    throw new Error('not used by these tests');
  }

  async push(projectId: ProjectId, input: GitPushInput): Promise<Result<GitPushResult, GitPushError>> {
    this.pushCalls.push({ projectId, input });

    const failure = this.pushFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const result = this.pushResults.get(projectId.value);
    if (!result) {
      throw new Error(`no push result seeded for ${projectId.value}`);
    }

    return { success: true, value: result };
  }

  async initializeAndPublish(
    projectId: ProjectId,
    input: GitInitializeInput,
  ): Promise<Result<GitInitializeOutcome, GitInitializeError>> {
    this.initializeAndPublishCalls.push({ projectId, input });

    const failure = this.initializeFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const outcome = this.initializeResults.get(projectId.value);
    if (!outcome) {
      throw new Error(`no initializeAndPublish outcome seeded for ${projectId.value}`);
    }

    return { success: true, value: outcome };
  }

  /** Every call made to `attachToRemote`, in call order. */
  readonly attachToRemoteCalls: { projectId: ProjectId; input: GitAttachInput }[] = [];

  /** Records the call and attaches the project to the requested branch with no remote tip. */
  async attachToRemote(projectId: ProjectId, input: GitAttachInput): Promise<Result<GitAttachOutcome, GitAttachError>> {
    this.attachToRemoteCalls.push({ projectId, input });
    return { success: true, value: { branch: input.branch ?? 'main', remoteHead: null } };
  }

  async fetch(
    projectId: ProjectId,
    input: GitFetchInput,
  ): Promise<Result<GitFetchResult, FetchError>> {
    this.fetchCalls.push({ projectId, input });

    const failure = this.fetchFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const result = this.fetchResults.get(projectId.value);
    if (!result) {
      throw new Error(`no fetch result seeded for ${projectId.value}`);
    }

    return { success: true, value: result };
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

  /**
   * Answers from the same seeded remote state as `fetch`: the seeded failure, else a null
   * `remoteHead` for a project seeded via `seedUnpublishedBranch`, else the seeded fetch result.
   */
  async fetchIfPublished(
    projectId: ProjectId,
    input: GitFetchInput,
  ): Promise<Result<GitPublishedFetchResult, FetchError>> {
    this.fetchIfPublishedCalls.push({ projectId, input });

    const failure = this.fetchFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };
    if (this.unpublishedBranchProjects.has(projectId.value)) return { success: true, value: { remoteHead: null } };

    const result = this.fetchResults.get(projectId.value);
    if (!result) {
      throw new Error(`no fetch result seeded for ${projectId.value}`);
    }

    return { success: true, value: result };
  }

  async getBehindAhead(projectId: ProjectId, branch: string): Promise<Result<GitBehindAhead, GitCommandFailedError>> {
    this.getBehindAheadCalls.push({ projectId, branch });

    const failure = this.behindAheadFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const result = this.behindAheadResults.get(projectId.value);
    if (!result) {
      throw new Error(`no behind/ahead result seeded for ${projectId.value}`);
    }

    return { success: true, value: result };
  }

  async merge(projectId: ProjectId, input: GitMergeInput): Promise<Result<GitMergeOutcome, GitCommandFailedError>> {
    this.mergeCalls.push({ projectId, input });

    const failure = this.mergeFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const outcome = this.mergeResults.get(projectId.value);
    if (!outcome) {
      throw new Error(`no merge outcome seeded for ${projectId.value}`);
    }

    return { success: true, value: outcome };
  }

  async checkout(
    projectId: ProjectId,
    input: GitCheckoutInput,
  ): Promise<Result<GitCheckoutOutcome, GitCommandFailedError>> {
    this.checkoutCalls.push({ projectId, input });

    const failure = this.checkoutFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const outcome = this.checkoutResults.get(projectId.value);
    if (!outcome) {
      throw new Error(`no checkout outcome seeded for ${projectId.value}`);
    }

    return { success: true, value: outcome };
  }

  async createBranch(
    projectId: ProjectId,
    input: GitCreateBranchInput,
  ): Promise<Result<GitCreatedBranch, GitCommandFailedError>> {
    this.createBranchCalls.push({ projectId, input });

    const failure = this.createBranchFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const result = this.createBranchResults.get(projectId.value);
    if (!result) {
      throw new Error(`no createBranch result seeded for ${projectId.value}`);
    }

    return { success: true, value: result };
  }

  async listBranches(projectId: ProjectId): Promise<Result<GitBranchList, GitCommandFailedError>> {
    this.listBranchesCalls.push(projectId);

    const failure = this.listBranchesFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const result = this.listBranchesResults.get(projectId.value);
    if (!result) {
      throw new Error(`no listBranches result seeded for ${projectId.value}`);
    }

    return { success: true, value: result };
  }

  async resolveMerge(
    projectId: ProjectId,
    input: GitResolveMergeInput,
  ): Promise<Result<GitResolveMergeOutcome, GitCommandFailedError>> {
    this.resolveMergeCalls.push({ projectId, input });

    const failure = this.resolveMergeFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const outcome = this.resolveMergeResults.get(projectId.value);
    if (!outcome) {
      throw new Error(`no resolveMerge outcome seeded for ${projectId.value}`);
    }

    return { success: true, value: outcome };
  }

  async restoreToSnapshot(
    projectId: ProjectId,
    input: GitRestoreToSnapshotInput,
  ): Promise<Result<GitRestoreOutcome, GitCommandFailedError>> {
    this.restoreToSnapshotCalls.push({ projectId, input });

    const failure = this.restoreToSnapshotFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const outcome = this.restoreToSnapshotResults.get(projectId.value);
    if (!outcome) {
      throw new Error(`no restoreToSnapshot outcome seeded for ${projectId.value}`);
    }

    return { success: true, value: outcome };
  }

  async log(): Promise<Result<GitLogPage, GitCommandFailedError>> {
    throw new Error('not used by these tests');
  }

  async diff(): Promise<Result<GitDiffResult, GitCommandFailedError>> {
    throw new Error('not used by these tests');
  }

  async listChangedFiles(): Promise<Result<GitChangedFile[], GitCommandFailedError>> {
    throw new Error('not used by these tests');
  }

  async readFileVersions(): Promise<Result<GitFileVersions, GitCommandFailedError>> {
    throw new Error('not used by these tests');
  }

  async blame(): Promise<Result<GitBlameLine[], GitCommandFailedError>> {
    throw new Error('not used by these tests');
  }

  async discardChanges(
    projectId: ProjectId,
    input: GitDiscardInput,
  ): Promise<Result<GitMergeFileChange[], GitCommandFailedError>> {
    this.discardChangesCalls.push({ projectId, input });

    const failure = this.discardChangesFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const changes = this.discardChangesResults.get(projectId.value);
    if (!changes) {
      throw new Error(`no discardChanges result seeded for ${projectId.value}`);
    }

    return { success: true, value: changes };
  }

  async previewPull(
    projectId: ProjectId,
    input: GitPreviewPullInput,
  ): Promise<Result<GitPreviewPullResult, RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError>> {
    this.previewPullCalls.push({ projectId, input });
    const result = this.previewPullResults.get(projectId.value);
    if (!result) {
      throw new Error(`no previewPull result seeded for ${projectId.value}`);
    }
    return { success: true, value: result };
  }

  async previewPush(projectId: ProjectId, input: GitPreviewPushInput): Promise<Result<GitPreviewPushResult, GitCommandFailedError>> {
    this.previewPushCalls.push({ projectId, input });
    const result = this.previewPushResults.get(projectId.value);
    if (!result) {
      throw new Error(`no previewPush result seeded for ${projectId.value}`);
    }
    return { success: true, value: result };
  }

  async amendCommit(projectId: ProjectId, input: GitAmendInput): Promise<Result<GitCommitResult, GitAmendError>> {
    this.amendCommitCalls.push({ projectId, input });

    const failure = this.amendCommitFailures.get(projectId.value);
    if (failure) return { success: false, error: failure };

    const result = this.amendCommitResults.get(projectId.value);
    if (!result) {
      throw new Error(`no amendCommit result seeded for ${projectId.value}`);
    }

    return { success: true, value: result };
  }
}
