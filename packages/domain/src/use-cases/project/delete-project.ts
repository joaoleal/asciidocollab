import type { EndAgentGrant } from '../../services/end-agent-grant';
import { UserId } from '../../value-objects/ids/user-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { ProjectRepository } from '../../ports/project/project.repository';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { ProjectFileStore } from '../../ports/storage/project-file-store';
import { YjsStateStore } from '../../ports/storage/yjs-state-store';
import { PermissionDeniedError } from '../../errors/common/permission-denied';
import { ProjectNotFoundError } from '../../errors/project/project-not-found';
import { DomainError } from '../../errors/domain-error';
import { Result } from '../../types/result';
import { RequestContext } from '../../types/request-context';
import { recordAuthorizationDenial, recordAuditSuccess } from '../audit-recording';
import { Logger } from '../../ports/observability/logger';
import type { CollaborativeRoomCloser } from '../../ports/storage/collaborative-room-closer';
import type { PendingWebhookDeregistrationRepository } from '../../ports/git/pending-webhook-deregistration-repository';

/**
 * Permanently deletes a project and all its associated data.
 * Only members with the `owner` role may delete a project.
 */
export class DeleteProjectUseCase {
  /**
   * @param projectRepo - Reads and deletes the project.
   * @param projectMemberRepo - Checks the caller owns the project.
   * @param auditLogRepo - Records the deletion and refused attempts.
   * @param endAgentGrant - Takes the project out of every agent's grant before its rows are deleted.
   * @param fileStore - Removes the project's files, when wired.
   * @param yjsStateStore - Removes the project's collaborative state, when wired.
   * @param logger - Receives the non-fatal failures deletion carries on past.
   * @param webhookCleanup - Records a connected repository's provider webhook for the git worker to
   *   delete, before the deletion cascades away the rows it needs; omitted, no hook is cleaned up.
   * @param roomCloser - Disconnects the people who have the project open, when wired.
   * @param now - Reads the current time; overridden only by tests.
   */
  constructor(
    private readonly projectRepo: ProjectRepository,
    private readonly projectMemberRepo: ProjectMemberRepository,
    private readonly auditLogRepo: AuditLogRepository,
    private readonly endAgentGrant: EndAgentGrant,
    private readonly fileStore?: ProjectFileStore,
    private readonly yjsStateStore?: YjsStateStore,
    private readonly logger?: Logger,
    private readonly webhookCleanup?: Pick<PendingWebhookDeregistrationRepository, 'recordForProject'>,
    private readonly roomCloser?: CollaborativeRoomCloser,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Permanently deletes a project after verifying the actor holds the owner role. */
  async execute(
    actorId: UserId,
    projectId: ProjectId,
    context?: RequestContext,
  ): Promise<Result<void, DomainError>> {
    const project = await this.projectRepo.findById(projectId);
    if (!project) {
      return { success: false, error: new ProjectNotFoundError(projectId.value) };
    }

    const callerMembership = await this.projectMemberRepo.findByCompositeKey(projectId, actorId);
    if (callerMembership?.role.value !== 'owner') {
      await recordAuthorizationDenial(this.auditLogRepo, {
        actorId,
        projectId,
        resourceType: 'Project',
        resourceId: projectId.value,
        reason: 'not_authorized',
        context,
      }, this.logger);
      return { success: false, error: new PermissionDeniedError() };
    }

    await recordAuditSuccess(this.auditLogRepo, {
      actorId,
      projectId,
      action: 'project.deleted',
      resourceType: 'Project',
      resourceId: projectId.value,
      context,
    }, this.logger);

    await this.recordWebhookCleanup(projectId);
    await this.endAgentGrant.removeProject(projectId, { actorId, ...(context === undefined ? {} : { context }) });
    await this.projectRepo.delete(projectId);
    void this.disconnectEveryone(projectId);

    if (this.fileStore) {
      await this.fileStore.removeProject(projectId);
    }
    if (this.yjsStateStore) {
      await this.yjsStateStore.deleteAllForProject(projectId);
    }

    return { success: true, value: undefined };
  }

  /**
   * Best-effort and not waited for: a collaboration server that is down or slow must not hold up the
   * deletion. Nothing anyone still types can come back, because their documents no longer exist.
   */
  private async disconnectEveryone(projectId: ProjectId): Promise<void> {
    if (this.roomCloser === undefined) return;
    const failure = await this.roomCloser.closeProject(projectId).then(
      (closed) => (closed.success ? null : closed.error),
      (error: unknown) => error,
    );
    if (failure === null) return;
    this.logger?.warn('Could not disconnect people from the deleted project', {
      projectId: projectId.value,
      error: failure instanceof Error ? failure.message : 'unknown',
    });
  }

  /**
   * Best-effort: a provider hook left behind only delivers to a webhook this server no longer knows
   * (and is refused), so a failure here never blocks the deletion — it is logged and dropped.
   */
  private async recordWebhookCleanup(projectId: ProjectId): Promise<void> {
    if (this.webhookCleanup === undefined) return;
    try {
      await this.webhookCleanup.recordForProject(projectId, this.now());
    } catch (error) {
      this.logger?.warn('Could not record the project webhook for deregistration', {
        projectId: projectId.value,
        error: error instanceof Error ? error.name : 'unknown',
      });
    }
  }
}
