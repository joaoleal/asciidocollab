import { UserId } from '../../value-objects/ids/user-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { isCommitHash } from '../../value-objects/git/commit-hash';
import { GitReadPort } from '../../ports/git/git-command-runner';
import { GitRepositoryRepository } from '../../ports/project/git-repository.repository';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { CollaborativeWritebackFlusher } from '../../ports/storage/collaborative-writeback-flusher';
import { Logger } from '../../ports/observability/logger';
import { DomainError } from '../../errors/domain-error';
import { RepositoryNotConnectedError } from '../../errors/git/repository-not-connected';
import { ValidationError } from '../../errors/common/validation-error';
import { requireGitRole } from './git-role-guard';
import { DiscardPlan, DiscardScope, readDiscardPlan } from './discard-plan';
import { Result } from '../../types/result';
import { RequestContext } from '../../types/request-context';

/** Everything `PreviewDiscardUseCase.execute` needs. */
export interface PreviewDiscardInput extends DiscardScope {
  /** The user about to discard or restore. Must be at least an EDITOR on the project. */
  readonly actorId: UserId;
  /** The project whose uncommitted changes to list. */
  readonly projectId: ProjectId;
  /** Request origin, captured into audit metadata for a denial. */
  readonly context?: RequestContext;
}

/**
 * Lists exactly what a discard or restore would throw away, before anybody confirms it, together
 * with the fingerprint `DiscardChangesUseCase` demands back. Changes nothing and takes no guard: the
 * list is checked again, under the guard, when it is acted on.
 */
export class PreviewDiscardUseCase {
  /**
   * @param projectMemberRepo - Resolves the actor's role for the authorization check.
   * @param auditLogRepo - Records the authorization denial.
   * @param gitRepositoryRepo - Confirms the project has a connected repository.
   * @param commandRunner - Reads the pending changes and the state of the files they touch.
   * @param writebackFlusher - Lands the open documents' pending edits before the working tree is read.
   * @param logger - Optional sink for best-effort diagnostics.
   */
  constructor(
    private readonly projectMemberRepo: ProjectMemberRepository,
    private readonly auditLogRepo: AuditLogRepository,
    private readonly gitRepositoryRepo: GitRepositoryRepository,
    private readonly commandRunner: GitReadPort,
    private readonly writebackFlusher: CollaborativeWritebackFlusher,
    private readonly logger?: Logger,
  ) {}

  /**
   * Lists the changes at stake.
   *
   * @param input - The acting user, the project, and the file and commit when restoring one file.
   * @returns The complete list and its fingerprint; {@link InsufficientRoleError} when the actor is
   *   not at least an EDITOR, a {@link ValidationError} when the commit is not a bare hash,
   *   {@link RepositoryNotConnectedError} when there is no connected repository, a
   *   {@link ChangesNotSettledError} when recent edits could not be included, or the error the
   *   working-tree read failed with.
   */
  async execute(input: PreviewDiscardInput): Promise<Result<DiscardPlan, DomainError>> {
    const roleCheck = await requireGitRole(
      this.projectMemberRepo,
      this.auditLogRepo,
      { actorId: input.actorId, projectId: input.projectId, requiredRole: 'editor', context: input.context },
      this.logger,
    );
    if (!roleCheck.success) return roleCheck;

    if (input.restore !== undefined && !isCommitHash(input.restore.fromCommit)) {
      return { success: false, error: new ValidationError('The commit must be given as a commit hash.') };
    }

    const repository = await this.gitRepositoryRepo.findByProjectId(input.projectId);
    if (repository === null) return { success: false, error: new RepositoryNotConnectedError() };

    return readDiscardPlan(
      { commandRunner: this.commandRunner, writebackFlusher: this.writebackFlusher, logger: this.logger },
      input.projectId,
      { restore: input.restore },
    );
  }
}
