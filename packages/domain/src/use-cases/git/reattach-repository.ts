import { UserId } from '../../value-objects/ids/user-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { GitRepository } from '../../entities/git-repository';
import { GitRepositoryRepository } from '../../ports/project/git-repository.repository';
import { GitReadPort, GitRemotePort } from '../../ports/git/git-command-runner';
import { GitOperationRepository } from '../../ports/git/git-operation-repository';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { Logger } from '../../ports/observability/logger';
import { DomainError } from '../../errors/domain-error';
import { RepositoryNotConnectedError } from '../../errors/git/repository-not-connected';
import { WorkingTreeMissingError } from '../../errors/git/working-tree-missing';
import { requireGitRole } from './git-role-guard';
import { serverUrlField } from './git-credential-identity';
import { Result } from '../../types/result';
import { RequestContext } from '../../types/request-context';
import { recordAuditSuccess } from '../audit-recording';
import { AUDIT_GIT_REPOSITORY_REATTACHED } from '../../audit-actions';

/** Everything `ReattachRepositoryUseCase.execute` needs to restore a project's working tree. */
export interface ReattachRepositoryInput {
  /** The user asking for the repair. Must be at least an EDITOR. */
  readonly actorId: UserId;
  /** The project whose working tree is re-attached. */
  readonly projectId: ProjectId;
  /** The stored credential's plaintext token, decrypted by the caller for this call only. */
  readonly token: string;
  /** The account username stored with the credential (a Data Center personal token's owner), if any. */
  readonly accountUsername?: string | null;
  /** The Bitbucket Data Center server the connection named, if any. */
  readonly serverUrl?: string | null;
  /** Request origin, captured into audit metadata. */
  readonly context?: RequestContext;
}

/** What a successful call reports. */
export interface ReattachRepositoryResult {
  /** True when a working tree was created; false when one was already there and nothing was done. */
  readonly reattached: boolean;
  /** The branch the working tree tracks. */
  readonly branch: string;
}

/**
 * Restores the git working tree of a project that is connected (it has a `GitRepository` link and a
 * stored credential) but has none on the worker — a connection made before connecting attached the
 * project's files to the remote, or lost worker storage. Every git read reports such a project as
 * {@link WorkingTreeMissingError}; this is the one-click repair the client offers for it.
 *
 * It attaches exactly as connecting does (`GitRemotePort.attachToRemote`): the project's files stay
 * as they are and read as changes against the branch the repository row records. It is idempotent: a
 * project whose working tree is present is left alone. EDITOR-gated, like the other actions that
 * reach the remote under the stored credential, and held under the project's single-flight guard so
 * it can never run beside a pull, a switch, or another repair.
 */
export class ReattachRepositoryUseCase {
  /**
   * @param gitRepositoryRepo - Reads the connected remote and the branch the project is on.
   * @param commandRunner - Detects the missing working tree and attaches a new one.
   * @param gitOperationRepo - Provides the project's single-flight guard.
   * @param projectMemberRepo - Resolves the actor's role for the EDITOR check.
   * @param auditLogRepo - Records an authorization denial and the re-attachment.
   * @param logger - Optional sink for best-effort audit-write failures.
   */
  constructor(
    private readonly gitRepositoryRepo: GitRepositoryRepository,
    private readonly commandRunner: Pick<GitReadPort, 'getStatus'> & Pick<GitRemotePort, 'attachToRemote'>,
    private readonly gitOperationRepo: Pick<GitOperationRepository, 'withGuard'>,
    private readonly projectMemberRepo: ProjectMemberRepository,
    private readonly auditLogRepo: AuditLogRepository,
    private readonly logger?: Logger,
  ) {}

  /**
   * Re-attaches the project's working tree when, and only when, it is missing.
   *
   * @param input - The acting user, the project, and the stored credential.
   * @returns Whether a working tree was created and the branch it tracks; otherwise an
   *   `InsufficientRoleError` below EDITOR, a {@link RepositoryNotConnectedError} when there is no
   *   connection to restore, a `GitOperationInProgressError` while another git action runs, the
   *   status read's own failure when it failed for another reason, or the attach's refusal (token
   *   rejected, remote unreachable, host not allowed).
   */
  async execute(input: ReattachRepositoryInput): Promise<Result<ReattachRepositoryResult, DomainError>> {
    const roleCheck = await requireGitRole(
      this.projectMemberRepo,
      this.auditLogRepo,
      { actorId: input.actorId, projectId: input.projectId, requiredRole: 'editor', context: input.context },
      this.logger,
    );
    if (!roleCheck.success) return roleCheck;

    const repository = await this.gitRepositoryRepo.findByProjectId(input.projectId);
    if (repository === null) {
      return { success: false, error: new RepositoryNotConnectedError() };
    }

    const guarded = await this.gitOperationRepo.withGuard(
      input.projectId,
      () => this.reattachWhileGuarded(input, repository),
      { purpose: 'REATTACH' },
    );
    return guarded.success ? guarded.value : guarded;
  }

  /** Re-checks the working tree under the guard (a concurrent repair may have just restored it) and attaches. */
  private async reattachWhileGuarded(
    input: ReattachRepositoryInput,
    repository: GitRepository,
  ): Promise<Result<ReattachRepositoryResult, DomainError>> {
    const status = await this.commandRunner.getStatus(input.projectId);
    if (status.success) {
      return { success: true, value: { reattached: false, branch: status.value.currentBranch } };
    }
    if (!(status.error instanceof WorkingTreeMissingError)) return status;

    const attached = await this.commandRunner.attachToRemote(input.projectId, {
      remoteUrl: repository.remoteUrl,
      token: input.token,
      username: repository.provider.credentialUsername(input.accountUsername ?? null),
      ...serverUrlField(input.serverUrl ?? null),
      branch: repository.currentBranch,
    });
    if (!attached.success) return attached;

    await recordAuditSuccess(
      this.auditLogRepo,
      {
        actorId: input.actorId,
        projectId: input.projectId,
        action: AUDIT_GIT_REPOSITORY_REATTACHED,
        resourceType: 'Project',
        resourceId: input.projectId.value,
        metadata: { provider: repository.provider.value, branch: attached.value.branch },
        context: input.context,
      },
      this.logger,
    );

    return { success: true, value: { reattached: true, branch: attached.value.branch } };
  }
}
