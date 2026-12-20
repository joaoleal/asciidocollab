import type { AgentGrantProjectRemovedReason, AgentGrantRevokedReason } from '@asciidocollab/primitives';
import { AgentGrant } from '../../entities/agent/agent-grant';
import { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { UserId } from '../../value-objects/ids/user-id';

/**
 * Persistence for users' delegations to agents, with their project rows. The bulk operations change
 * many grants at once for the sweeps and account-wide events; each applies the entity's own rules
 * (a grant left without a live project is revoked with `NO_PROJECTS`) and returns the grants it
 * changed, as they now are, so the caller can revoke tokens, close streams and notify.
 */
export interface AgentGrantRepository {
  /**
   * Inserts the grant with its project rows, or replaces the stored one with the same id. Revocation is
   * final: once a grant is stored `REVOKED`, a later save changes nothing, whether it carries a copy
   * loaded before the revocation (a request that then recorded a use, or a pause) or a second
   * revocation, so the first reason is kept.
   *
   * @param grant - The grant as it should now be stored.
   * @returns Resolves once stored.
   * @throws {Error} Only on a storage failure.
   */
  save(grant: AgentGrant): Promise<void>;

  /**
   * Loads a grant with its project rows.
   *
   * @param id - The grant id a token carries.
   * @returns The grant, or null when none has this id.
   * @throws {Error} Only on a storage failure.
   */
  findById(id: AgentGrantId): Promise<AgentGrant | null>;

  /**
   * Lists one user's grants for the account page, revoked ones included.
   *
   * @param userId - The user who delegated.
   * @returns The grants, newest first.
   * @throws {Error} Only on a storage failure.
   */
  listForUser(userId: UserId): Promise<AgentGrant[]>;

  /**
   * Lists the `ACTIVE` grants that still cover a project, for the project's agent list, notices and
   * stream closing.
   *
   * @param projectId - The project whose agents are wanted.
   * @returns Every active grant with a live row for the project, expired or not.
   * @throws {Error} Only on a storage failure.
   */
  findActiveForProject(projectId: ProjectId): Promise<AgentGrant[]>;

  /**
   * Revokes every grant of a user that is not revoked yet.
   *
   * @param userId - The user whose agents all lose access.
   * @param reason - Why, for instance `PASSWORD_CHANGED` or `REVOKE_ALL`.
   * @param at - When.
   * @returns The grants this call revoked; grants already revoked are not returned.
   * @throws {Error} Only on a storage failure.
   */
  revokeAllForUser(userId: UserId, reason: AgentGrantRevokedReason, at: Date): Promise<AgentGrant[]>;

  /**
   * Removes a project from every grant of a user that still covers it, keeping the rows; a grant left
   * with no live project is revoked with `NO_PROJECTS`.
   *
   * @param userId - The user whose grants lose the project.
   * @param projectId - The project the grants lose.
   * @param reason - Why, for instance `MEMBER_REMOVED`.
   * @param at - When.
   * @returns The grants this call changed.
   * @throws {Error} Only on a storage failure.
   */
  markProjectRemoved(
    userId: UserId,
    projectId: ProjectId,
    reason: AgentGrantProjectRemovedReason,
    at: Date,
  ): Promise<AgentGrant[]>;

  /**
   * Revokes, with `EXPIRED`, every grant that is not revoked and whose expiry is at or before a time.
   *
   * @param at - The sweep's current time.
   * @returns The grants this call revoked.
   * @throws {Error} Only on a storage failure.
   */
  expireBefore(at: Date): Promise<AgentGrant[]>;

  /**
   * Revokes, with `IDLE`, every grant that is not revoked and was last used before a time.
   *
   * @param before - Grants last used strictly before this are idle.
   * @param at - The sweep's current time, recorded as the change time.
   * @returns The grants this call revoked.
   * @throws {Error} Only on a storage failure.
   */
  idleBefore(before: Date, at: Date): Promise<AgentGrant[]>;
}
