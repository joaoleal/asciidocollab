import type { EndAgentGrant } from '../../services/end-agent-grant';
import { UserId } from '../../value-objects/ids/user-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { ProjectRepository } from '../../ports/project/project.repository';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { ProjectEventPublisher } from '../../ports/events/project-event-publisher';
import { Logger } from '../../ports/observability/logger';
import { PermissionDeniedError } from '../../errors/common/permission-denied';
import { ProjectNotFoundError } from '../../errors/project/project-not-found';
import { CannotRemoveLastOwnerError } from '../../errors/members/cannot-remove-last-owner';
import { MemberNotFoundError } from '../../errors/members/member-not-found';
import { DomainError } from '../../errors/domain-error';
import { Result } from '../../types/result';
import { RequestContext } from '../../types/request-context';
import { recordAuthorizationDenial, recordAuditSuccess } from '../audit-recording';

/**
 * Removes a member from a project.
 *
 * Authorization rules:
 * - Only owners may remove members.
 * - The last owner cannot be removed (CannotRemoveLastOwnerError).
 */
export class RemoveMemberUseCase {
  /**
   * @param projectRepo - Tells a missing project apart.
   * @param projectMemberRepo - The memberships checked and removed.
   * @param auditLogRepo - Records the removal and refused attempts.
   * @param endAgentGrant - Takes the project out of the member's agents' grants.
   * @param events - Tells the project's listeners that its members changed.
   * @param logger - Receives an audit write that failed, and a failed second pass over the member's agents.
   */
  constructor(
    private readonly projectRepo: ProjectRepository,
    private readonly projectMemberRepo: ProjectMemberRepository,
    private readonly auditLogRepo: AuditLogRepository,
    private readonly endAgentGrant: EndAgentGrant,
    private readonly events: ProjectEventPublisher,
    private readonly logger?: Logger,
  ) {}

  /**
   * Removes a member from the project after verifying owner authorization. Their agents lose the project
   * first, and again once the membership is gone, for a grant approved in between; only then are the
   * project's listeners told and the removal audited.
   *
   * @param actorId - The owner removing the member.
   * @param projectId - The project the member leaves.
   * @param targetUserId - The member to remove.
   * @param context - Where the request came from, for the audit entry.
   * @returns Nothing on success; `PermissionDeniedError`, `ProjectNotFoundError`, `MemberNotFoundError`
   *   or `CannotRemoveLastOwnerError` otherwise.
   * @throws {Error} On a storage failure while ending the agents' hold or removing the membership; a
   *   failure while ending the agents' hold leaves the member in place.
   */
  async execute(
    actorId: UserId,
    projectId: ProjectId,
    targetUserId: UserId,
    context?: RequestContext,
  ): Promise<Result<void, DomainError>> {
    const callerMembership = await this.projectMemberRepo.findByCompositeKey(projectId, actorId);
    if (callerMembership?.role.value !== 'owner') {
      await recordAuthorizationDenial(
        this.auditLogRepo,
        {
          actorId,
          projectId,
          resourceType: 'ProjectMember',
          resourceId: targetUserId.value,
          reason: 'not_an_owner',
          context,
        },
        this.logger,
      );
      return { success: false, error: new PermissionDeniedError() };
    }

    const project = await this.projectRepo.findById(projectId);
    if (!project) {
      return { success: false, error: new ProjectNotFoundError(projectId.value) };
    }

    const targetMembership = await this.projectMemberRepo.findByCompositeKey(projectId, targetUserId);
    if (!targetMembership) {
      return { success: false, error: new MemberNotFoundError(projectId.value, targetUserId.value) };
    }

    // Guard: cannot remove the last owner
    if (targetMembership.role.value === 'owner') {
      const members = await this.projectMemberRepo.findByProjectId(projectId);
      const ownerCount = members.filter((m) => m.role.value === 'owner').length;
      if (ownerCount <= 1) {
        await recordAuthorizationDenial(
          this.auditLogRepo,
          {
            actorId,
            projectId,
            resourceType: 'ProjectMember',
            resourceId: targetUserId.value,
            reason: 'last_owner',
            context,
          },
          this.logger,
        );
        return { success: false, error: new CannotRemoveLastOwnerError(projectId.value) };
      }
    }

    // The member's agents lose the project for good, at once, and before the membership goes: if this
    // fails the member stays, nothing is announced or audited, and a retry finds only what is left to
    // end, since a grant that no longer covers the project is not touched again.
    const options = { actorId, ...(context === undefined ? {} : { context }) };
    await this.endAgentGrant.removeMember(targetUserId, projectId, options);
    await this.projectMemberRepo.removeMember(projectId, targetUserId);
    // A grant the member approved between the two steps still covers the project, so it is ended now that
    // no new one can be. The membership is gone either way, so a failure here is logged, not returned.
    try {
      await this.endAgentGrant.removeMember(targetUserId, projectId, options);
    } catch (error) {
      this.logger?.warn('The removed member\'s agents could not be checked again for the project', {
        error,
        projectId: projectId.value,
        userId: targetUserId.value,
      });
    }

    // Whoever holds the project's event stream checks its membership again, so theirs ends.
    this.events.publish(projectId, { type: 'members-changed' });

    await recordAuditSuccess(
      this.auditLogRepo,
      {
        actorId,
        projectId,
        action: 'member.removed',
        resourceType: 'ProjectMember',
        resourceId: targetUserId.value,
        context,
      },
      this.logger,
    );

    return { success: true, value: undefined };
  }
}
