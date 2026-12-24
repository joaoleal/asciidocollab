import { UserId } from '../../value-objects/ids/user-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { GitRepository } from '../../entities/git-repository';
import { GitReadPort, GitRemotePort } from '../../ports/git/git-command-runner';
import { GitRepositoryRepository } from '../../ports/project/git-repository.repository';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { Logger } from '../../ports/observability/logger';
import { DomainError } from '../../errors/domain-error';
import { RepositoryNotConnectedError } from '../../errors/git/repository-not-connected';
import { PushChangedSinceApprovalError } from '../../errors/git/push-changed-since-approval';
import { requireGitRole } from './git-role-guard';
import { Result } from '../../types/result';
import { RequestContext } from '../../types/request-context';
import { serverUrlField } from './git-credential-identity';

/**
 * Everything `PushChangesUseCase.execute` needs to push a project's current branch to its remote.
 * Unlike `ConnectRepository`/`ImportRepository`, this use case never touches the credential store —
 * the caller (the git-worker run loop, for a `PUSH` `GitOperation`) has already loaded and decrypted
 * the stored credential by the time this runs, and hands the plaintext token straight through here.
 */
export interface PushChangesInput {
  /** The user who triggered the push. Must be at least an EDITOR on the project. */
  readonly actorId: UserId;
  /** The project whose current branch to push. */
  readonly projectId: ProjectId;
  /**
   * The plaintext access token to authenticate with. Passed straight through to
   * `GitCommandRunner.push` and never persisted or logged here.
   */
  readonly token: string;
  /**
   * The account username stored with the credential (a Bitbucket Data Center personal token's
   * owner), or null/omitted when there is none; ignored by providers that take no account username.
   */
  readonly accountUsername?: string | null;
  /**
   * The Bitbucket Data Center server base URL stored with the credential, or null/omitted when there
   * is none; forwarded so the runner may reach that user-named server.
   */
  readonly serverUrl?: string | null;
  /** Request origin, captured into audit metadata for a denial. */
  readonly context?: RequestContext;
  /**
   * For a push a person approved: the branch and the exact outgoing commits (newest first) they were
   * shown. The push runs only while both are still what it would send; omitted for a person's own push,
   * which sends whatever is outgoing.
   */
  readonly approved?: { readonly branch: string; readonly commits: readonly string[] };
}

/** What a successful push hands back. */
export interface PushChangesResult {
  /** The commit now at the tip of the remote branch, after the push landed. */
  readonly headCommit: string;
}

/**
 * Pushes a project's current branch to its remote.
 *
 * Push is an ASYNC LONG git action, unlike `StageChanges`/`CommitChanges` (synchronous short/whole-
 * project ops): it runs from the git-worker queue, which claims its `GitOperation` row as `RUNNING`
 * before this use case ever executes. That claimed row IS the project's single-flight guard for the
 * duration of the push — a `RUNNING` push already makes `StageChanges`/`CommitChanges`'s own
 * `withGuard` call return `GitOperationInProgressError` — so this use case takes NO guard of its
 * own, exactly as `ImportRepositoryUseCase` does not (the difference there is the route's
 * synchronous project allocation; here it is the queue claim).
 *
 * Still self-gates role (data-model.md lists push under EDITOR) as defense-in-depth: the route
 * gates before enqueuing, but project membership can change in the time between enqueue and the
 * worker actually claiming and running the operation.
 */
export class PushChangesUseCase {
  /**
   * @param projectMemberRepo - Resolves the actor's role for the authorization check.
   * @param auditLogRepo - Records the authorization denial.
   * @param gitRepositoryRepo - Loads the project's repository link and writes it back on success.
   * @param commandRunner - Runs the actual push, and lists what it would send for an approved one.
   * @param logger - Optional sink for best-effort audit-write failures.
   */
  constructor(
    private readonly projectMemberRepo: ProjectMemberRepository,
    private readonly auditLogRepo: AuditLogRepository,
    private readonly gitRepositoryRepo: GitRepositoryRepository,
    private readonly commandRunner: GitRemotePort & Pick<GitReadPort, 'previewPush'>,
    private readonly logger?: Logger,
  ) {}

  /**
   * Pushes `input.projectId`'s current branch to its remote, using `input.token` to authenticate.
   *
   * @param input - The acting user, the project, and the credential to push with.
   * @returns The remote branch's new tip commit on success; a typed refusal otherwise —
   *   {@link InsufficientRoleError} when the actor is not at least an EDITOR,
   *   {@link RepositoryNotConnectedError} when the project has no connected repository,
   *   `NonFastForwardError` when the remote has commits this branch does not,
   *   `RepositoryUnreachableError`/`AuthenticationFailedError` when the remote could not
   *   be reached or rejected the credential, or a `GitCommandFailedError` for any other
   *   failure. Every failure leaves the project's `GitRepository` link untouched.
   */
  async execute(input: PushChangesInput): Promise<Result<PushChangesResult, DomainError>> {
    const roleCheck = await requireGitRole(
      this.projectMemberRepo,
      this.auditLogRepo,
      {
        actorId: input.actorId,
        projectId: input.projectId,
        requiredRole: 'editor',
        context: input.context,
      },
      this.logger,
    );
    if (!roleCheck.success) return roleCheck;

    const gitRepository = await this.gitRepositoryRepo.findByProjectId(input.projectId);
    if (gitRepository === null) {
      return { success: false, error: new RepositoryNotConnectedError() };
    }

    if (input.approved !== undefined) {
      const unchanged = await this.stillApproved(input.projectId, gitRepository.currentBranch, input.approved);
      if (!unchanged.success) return unchanged;
    }

    const pushResult = await this.commandRunner.push(input.projectId, {
      remoteUrl: gitRepository.remoteUrl,
      token: input.token,
      username: gitRepository.provider.credentialUsername(input.accountUsername),
      ...serverUrlField(input.serverUrl),
      branch: gitRepository.currentBranch,
    });
    if (!pushResult.success) return pushResult;

    // Reuses the loaded row's own id, provider, remote URL, credential reference, branch, default
    // branch, and creation metadata — this write only completes the fields the push observed.
    const updatedRepository = new GitRepository(
      gitRepository.id,
      gitRepository.projectId,
      gitRepository.provider,
      gitRepository.remoteUrl,
      gitRepository.credentialReference,
      gitRepository.currentBranch,
      'UP_TO_DATE',
      gitRepository.defaultBranch,
      pushResult.value.headCommit,
      new Date(),
      gitRepository.createdAt,
      gitRepository.connectedByUserId,
    );
    await this.gitRepositoryRepo.save(updatedRepository);

    return { success: true, value: { headCommit: pushResult.value.headCommit } };
  }

  /**
   * Compares what a push would send now with what a person approved. Runs while the push's operation
   * holds the project, so nothing can commit or switch branch between this and the push.
   *
   * @param projectId - The project being pushed.
   * @param currentBranch - The branch the push would send.
   * @param approved - The branch and the outgoing commits, newest first, the person was shown.
   * @returns Success when both are unchanged; a {@link PushChangedSinceApprovalError} otherwise, or why
   *   the outgoing commits could not be read.
   */
  private async stillApproved(
    projectId: ProjectId,
    currentBranch: string,
    approved: NonNullable<PushChangesInput['approved']>,
  ): Promise<Result<void, DomainError>> {
    if (currentBranch !== approved.branch) return { success: false, error: new PushChangedSinceApprovalError() };
    const outgoing = await this.commandRunner.previewPush(projectId, { branch: currentBranch });
    if (!outgoing.success) return outgoing;
    const hashes = outgoing.value.outgoing.map(({ hash }) => hash);
    const same = hashes.length === approved.commits.length && hashes.every((hash, index) => hash === approved.commits[index]);
    return same ? { success: true, value: undefined } : { success: false, error: new PushChangedSinceApprovalError() };
  }
}
