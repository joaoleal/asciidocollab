import { UserId } from '../../value-objects/ids/user-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { GitCreatedBranch, GitMutationPort, GitReadPort } from '../../ports/git/git-command-runner';
import { GitRepositoryRepository } from '../../ports/project/git-repository.repository';
import { GitRepository } from '../../entities/git-repository';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { Logger } from '../../ports/observability/logger';
import { DomainError } from '../../errors/domain-error';
import { RepositoryNotConnectedError } from '../../errors/git/repository-not-connected';
import { ValidationError } from '../../errors/common/validation-error';
import { isGitBranchName } from '../../value-objects/git/git-branch-name';
import { requireGitRole } from './git-role-guard';
import { Result } from '../../types/result';
import { RequestContext } from '../../types/request-context';
import { recordAuditSuccess } from '../audit-recording';
import { AUDIT_GIT_BRANCH_CREATED } from '../../audit-actions';
import { serverUrlField } from './git-credential-identity';

/** Everything `CreateBranchUseCase.execute` needs to create a new branch. */
export interface CreateBranchInput {
  /** The user asking to create the branch. Must be at least an EDITOR on the project. */
  readonly actorId: UserId;
  /** The project to create the branch in. */
  readonly projectId: ProjectId;
  /** The new branch's name. Rejected if empty or not one git accepts. */
  readonly name: string;
  /** Request origin, captured into audit metadata for a denial. */
  readonly context?: RequestContext;
  /**
   * The project's decrypted credential, with which the remote is asked whether it already has a
   * branch of this name. Without it only what the last fetch saw is checked.
   */
  readonly remoteCredential?: CreateBranchRemoteCredential;
}

/** The decrypted credential a branch creation asks the remote with. Never stored, never logged. */
export interface CreateBranchRemoteCredential {
  /** The plaintext access token. */
  readonly token: string;
  /** The account username stored with the token, or null when there is none. */
  readonly accountUsername?: string | null;
  /** The Bitbucket Data Center server the connection names, or null for every other provider. */
  readonly serverUrl?: string | null;
}

/** What a successful branch creation hands back. */
export interface CreateBranchResult {
  /** The branch that was created. */
  readonly branch: GitCreatedBranch;
}

/**
 * Creates a new branch from the working tree's current branch tip.
 *
 * A cheap, synchronous git action that creates a ref without touching working-tree content — it
 * does not take the project's single-flight guard (unlike a whole-project mutating action such as
 * committing or pushing). It self-gates role: the caller must be at least an EDITOR.
 *
 * A name the remote already has is refused, because the new branch would start from the wrong commit:
 * its first push is rejected and a pull would mix two unrelated branches. The remote is asked at
 * creation, so a branch nobody has fetched yet counts too; when it cannot be asked, what the last
 * fetch saw decides, and a push of such a branch is refused with the same error.
 */
export class CreateBranchUseCase {
  /**
   * @param projectMemberRepo - Resolves the actor's role for the authorization check.
   * @param auditLogRepo - Records the authorization denial.
   * @param gitRepositoryRepo - Confirms the project has a connected repository.
   * @param commandRunner - Creates the branch.
   * @param logger - Optional sink for best-effort audit-write failures.
   * @param remoteReader - Lists the remote's branches, under the egress and credential rules of the
   *   process that runs git. Without it only what the last fetch saw is checked.
   */
  constructor(
    private readonly projectMemberRepo: ProjectMemberRepository,
    private readonly auditLogRepo: AuditLogRepository,
    private readonly gitRepositoryRepo: GitRepositoryRepository,
    private readonly commandRunner: GitMutationPort,
    private readonly logger?: Logger,
    private readonly remoteReader?: Pick<GitReadPort, 'listRemoteBranches'>,
  ) {}

  /**
   * Creates a branch named `input.name` from the project's currently checked-out branch.
   *
   * @param input - The acting user, the project, and the new branch's name.
   * @returns The created branch on success; a typed refusal otherwise —
   *   {@link InsufficientRoleError} when the actor is not at least an EDITOR,
   *   {@link RepositoryNotConnectedError} when the project has no connected repository,
   *   {@link ValidationError} when the name is empty or not a branch name,
   *   {@link BranchExistsOnRemoteError} when the remote already has a branch of that name, or the
   *   {@link GitCommandFailedError} the underlying git command fails with.
   */
  async execute(input: CreateBranchInput): Promise<Result<CreateBranchResult, DomainError>> {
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

    const repository = await this.gitRepositoryRepo.findByProjectId(input.projectId);
    if (repository === null) {
      return { success: false, error: new RepositoryNotConnectedError() };
    }

    const name = input.name.trim();
    if (name === '') {
      return { success: false, error: new ValidationError('Branch name must not be empty') };
    }
    if (!isGitBranchName(name)) {
      return { success: false, error: new ValidationError('Invalid branch name') };
    }

    const remoteBranches = await this.listRemoteBranches(repository.remoteUrl, repository.provider, input.remoteCredential);
    const createResult = await this.commandRunner.createBranch(input.projectId, {
      name,
      ...(remoteBranches === null ? {} : { remoteBranches }),
    });
    if (!createResult.success) return createResult;

    await recordAuditSuccess(
      this.auditLogRepo,
      {
        actorId: input.actorId,
        projectId: input.projectId,
        action: AUDIT_GIT_BRANCH_CREATED,
        resourceType: 'Project',
        resourceId: input.projectId.value,
        metadata: { name },
        context: input.context,
      },
      this.logger,
    );

    return { success: true, value: { branch: createResult.value } };
  }

  /**
   * Asks the remote which branches it has now. An unreachable remote or a refused credential is no
   * reason to refuse a local branch, so either one leaves the decision to what the last fetch saw.
   */
  private async listRemoteBranches(
    remoteUrl: string,
    provider: GitRepository['provider'],
    credential: CreateBranchRemoteCredential | undefined,
  ): Promise<readonly string[] | null> {
    if (this.remoteReader === undefined || credential === undefined) return null;
    const listing = await this.remoteReader.listRemoteBranches({
      remoteUrl,
      token: credential.token,
      username: provider.credentialUsername(credential.accountUsername),
      ...serverUrlField(credential.serverUrl),
    });
    if (listing.success) return listing.value.branches;
    this.logger?.warn('Could not ask the remote for its branches before creating one', { reason: listing.error.name });
    return null;
  }
}
