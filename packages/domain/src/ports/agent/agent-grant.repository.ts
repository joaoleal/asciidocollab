import type { AgentGrantProjectRemovedReason, AgentGrantRevokedReason } from '@asciidocollab/primitives';
import { AgentGrant } from '../../entities/agent/agent-grant';
import { AgentClientId } from '../../value-objects/ids/agent-client-id';
import { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { UserId } from '../../value-objects/ids/user-id';

/**
 * Persistence for users' delegations to agents, with their project rows. The bulk operations change
 * many grants at once for the sweeps and account-wide events; each applies the entity's own rules
 * (a grant left without a live project is revoked with `NO_PROJECTS`) and returns the grants it
 * changed, as they now are, so the caller can revoke tokens, close streams and notify. A stored grant
 * whose last project was deleted underneath it reads as revoked with `NO_PROJECTS`.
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
   * Changes a stored grant as one atomic step: the change is computed from the grant as it is stored
   * now, so none of two changes made at once (a pause and a change of access, say) undoes the other. `lastUsedAt`
   * is left to `recordUse`.
   *
   * @param id - The grant.
   * @param apply - Computes the changed grant from the stored one; it may run more than once, and what
   *   it throws reaches the caller with nothing stored. Returning the same instance stores nothing.
   * @returns The grant as now stored, or null when none has this id.
   * @throws {Error} What `apply` throws, or on a storage failure.
   */
  change(id: AgentGrantId, apply: (stored: AgentGrant) => AgentGrant): Promise<AgentGrant | null>;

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
   * Lists the grants of one client that are not revoked, for the client's removal and its grant count.
   *
   * @param agentClientId - The client whose grants are listed.
   * @returns The active and paused grants of the client.
   * @throws {Error} Only on a storage failure.
   */
  listForClient(agentClientId: AgentClientId): Promise<AgentGrant[]>;

  /**
   * Records that the agent used a grant, changing nothing but `lastUsedAt`, so a request racing a
   * pause, a change of access or a removal cannot undo it. A revoked grant and an earlier time change nothing.
   *
   * @param id - The grant.
   * @param at - When the agent used it.
   * @returns Resolves once recorded.
   * @throws {Error} Only on a storage failure.
   */
  recordUse(id: AgentGrantId, at: Date): Promise<void>;

  /**
   * Resumes, atomically, every grant paused for its daily quota on an earlier UTC day, judged by the
   * grant's `pausedAt`: a later change to the paused grant (a change of access, a lost project) does not move the
   * day it was paused on. A grant the user paused, or paused for the quota today, stays paused.
   *
   * @param before - The start of the current UTC day; grants paused before it are resumed.
   * @param at - When the sweep runs.
   * @returns The grants this call resumed.
   * @throws {Error} Only on a storage failure.
   */
  resumeQuotaPausedBefore(before: Date, at: Date): Promise<AgentGrant[]>;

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
   * Lists the grants that are not revoked (active or paused) and still cover a project, for the
   * project's connected agents list.
   *
   * @param projectId - The project whose agents are listed.
   * @returns Every such grant, newest first.
   * @throws {Error} Only on a storage failure.
   */
  listLiveForProject(projectId: ProjectId): Promise<AgentGrant[]>;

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
   * Revokes the grants a user was shown, as one atomic step, only when the list is still the truth:
   * it names every grant of the user that is not revoked, each once, each unchanged since the
   * `updatedAt` shown. A grant changed, added or revoked by someone else before the step commits makes
   * the whole call refuse and revoke nothing; a change that lands after it finds the grants revoked.
   *
   * @param userId - The user whose grants were listed.
   * @param listed - Every grant as shown: its id and its `updatedAt`.
   * @param reason - Why, normally `REVOKE_ALL`.
   * @param at - When.
   * @returns The grants revoked (empty when the user had none live and the list was empty), or null
   *   when the list was not the current one.
   * @throws {Error} Only on a storage failure.
   */
  revokeListedForUser(
    userId: UserId,
    listed: ReadonlyArray<{ readonly id: AgentGrantId; readonly updatedAt: Date }>,
    reason: AgentGrantRevokedReason,
    at: Date,
  ): Promise<AgentGrant[] | null>;

  /**
   * Removes a project from every grant of a user, or of everyone, that still covers it, keeping the
   * rows; a grant left with no live project is revoked with `NO_PROJECTS`.
   *
   * @param userId - The user whose grants lose the project, or null for the grants of every user.
   * @param projectId - The project the grants lose.
   * @param reason - Why, for instance `MEMBER_REMOVED`.
   * @param at - When.
   * @returns The grants this call changed.
   * @throws {Error} Only on a storage failure.
   */
  markProjectRemoved(
    userId: UserId | null,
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
