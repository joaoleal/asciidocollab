import type { AgentGrantPauseReason, AgentGrantProjectRemovedReason, AgentGrantRevokedReason } from '@asciidocollab/primitives';
import type { AgentGrant } from '../entities/agent/agent-grant';
import { AUDIT_AGENT_GRANT_PAUSED, AUDIT_AGENT_GRANT_REVOKED } from '../audit-actions';
import { AgentGrantNotFoundError } from '../errors/agent/agent-grant-not-found';
import { AgentStateTransitionError } from '../errors/agent/agent-state-transition';
import type { AgentClientRepository } from '../ports/agent/agent-client.repository';
import type { AgentGrantRepository } from '../ports/agent/agent-grant.repository';
import type { AgentTokenRepository } from '../ports/agent/agent-token.repository';
import type { AuditLogRepository } from '../ports/admin/audit-log.repository';
import type { ProjectEventPublisher } from '../ports/events/project-event-publisher';
import type { AgentStreamSelector, StreamRegistry } from '../ports/events/stream-registry';
import type { Logger } from '../ports/observability/logger';
import type { Clock } from '../ports/time/clock';
import type { Result } from '../types/result';
import type { RequestContext } from '../types/request-context';
import { announceAgentsChanged } from './announce-agents-changed';
import { recordAuditSuccess } from '../use-cases/audit-recording';
import type { AgentQuotaKind, AgentRevokedCause, NotificationContent, NotifyUsersUseCase } from '../use-cases/notifications/notify-users';
import type { AgentGrantId } from '../value-objects/ids/agent-grant-id';
import type { ProjectId } from '../value-objects/ids/project-id';
import type { UserId } from '../value-objects/ids/user-id';

/** The stores and services ending a grant touches. */
export interface EndAgentGrantDependencies {
  /** Grants, whose state changes here. */
  readonly grants: AgentGrantRepository;
  /** Clients, for the agent's name in a notice. */
  readonly clients: AgentClientRepository;
  /** Stored credentials, revoked with the grant. */
  readonly tokens: AgentTokenRepository;
  /** Open event streams, closed at once on this server. */
  readonly streams: StreamRegistry;
  /** Tells the people in the grant's projects that their agents changed. */
  readonly events: ProjectEventPublisher;
  /** The notification centre. */
  readonly notifyUsers: NotifyUsersUseCase;
  /** The audit log. */
  readonly auditLogs: AuditLogRepository;
  /** Time of the change. */
  readonly clock: Clock;
  /** Sink for a failure after the grant already ended (audit or notice). */
  readonly logger?: Logger;
}

/** Who ends the grant and from where. */
export interface EndAgentGrantOptions {
  /** The person acting (the grant's user, an owner, an administrator), or null for the system. */
  readonly actorId: UserId | null;
  /** Request origin, recorded in the audit. */
  readonly context?: RequestContext;
  /** For an `IDLE` revocation: the idle period the notice names. */
  readonly idleDays?: number;
  /** For a `QUOTA` pause: which quota was reached; the day's changes when left out. */
  readonly quota?: AgentQuotaKind;
}

/** Reads the limit of one of a grant's quotas. */
function quotaLimit(grant: AgentGrant, quota: AgentQuotaKind): number {
  switch (quota) {
    case 'edits': {
      return grant.quotas.editsPerDay;
    }
    case 'open_suggestions': {
      return grant.quotas.openSuggestionsPerProject;
    }
    case 'suggestions_per_proposal': {
      return grant.quotas.suggestionsPerProposal;
    }
  }
}

/** Revocation reasons whose notice says why the agent lost access. */
const REVOKED_NOTICES: Partial<Record<AgentGrantRevokedReason, AgentRevokedCause>> = {
  NO_PROJECTS: 'RIGHTS_CHANGED',
  PASSWORD_CHANGED: 'PASSWORD_CHANGED',
  PASSWORD_RESET: 'PASSWORD_RESET',
  CODE_REUSE: 'CODE_REUSE',
  REFRESH_REUSE: 'REFRESH_REUSE',
  KEY_MISMATCH: 'KEY_MISMATCH',
};

/**
 * The one path that ends or pauses an agent's access. It changes the grant, revokes its credentials
 * (on revocation), closes its open streams on this server at once, tells the people in its projects that
 * their agents changed, tells the user where the notice list says so, and audits. Revoking an already
 * revoked grant changes and repeats nothing.
 */
export class EndAgentGrant {
  /**
   * @param deps - Grants, clients, tokens, streams, project events, notices, audit and clock.
   */
  constructor(private readonly deps: EndAgentGrantDependencies) {}

  /**
   * Revokes one grant for good.
   *
   * @param grantId - The grant to revoke.
   * @param reason - Why, as stored and as the notice says.
   * @param options - Who acts and from where.
   * @returns The grant as now stored (unchanged when it was already revoked), or "not found".
   * @throws {Error} Only on a storage failure while changing the grant.
   */
  async revoke(
    grantId: AgentGrantId,
    reason: AgentGrantRevokedReason,
    options: EndAgentGrantOptions,
  ): Promise<Result<AgentGrant, AgentGrantNotFoundError>> {
    const grant = await this.deps.grants.findById(grantId);
    if (grant === null) return { success: false, error: new AgentGrantNotFoundError() };
    if (grant.state === 'REVOKED') return { success: true, value: grant };
    const revoked = grant.revoke(reason, this.deps.clock.now());
    await this.deps.grants.save(revoked);
    const stored = (await this.deps.grants.findById(grantId)) ?? revoked;
    // A concurrent revocation stored first: its caller runs the side effects, once.
    if (stored.revokedReason !== reason || stored.updatedAt.getTime() !== revoked.updatedAt.getTime()) {
      return { success: true, value: stored };
    }
    await this.settleRevoked([stored], options);
    return { success: true, value: stored };
  }

  /**
   * Revokes every grant of a user, as a password change or reset, an account deletion or revoke-all does.
   *
   * @param userId - The user whose grants end.
   * @param reason - Why.
   * @param options - Who acts and from where.
   * @returns The grants this call revoked.
   * @throws {Error} Only on a storage failure while changing the grants.
   */
  async revokeAllForUser(
    userId: UserId,
    reason: AgentGrantRevokedReason,
    options: EndAgentGrantOptions,
  ): Promise<AgentGrant[]> {
    const revoked = await this.deps.grants.revokeAllForUser(userId, reason, this.deps.clock.now());
    await this.settleRevoked(revoked, options);
    return revoked;
  }

  /**
   * Revokes exactly the grants a user was shown, in one atomic step of the store that refuses when the
   * list is no longer the truth (a grant changed, added or revoked since), then runs the side effects
   * for each grant revoked.
   *
   * @param userId - The user whose grants were listed.
   * @param listed - Every live grant as shown: its id and `updatedAt`.
   * @param reason - Why, normally `REVOKE_ALL`.
   * @param options - Who acts and from where.
   * @returns The grants revoked, or null when the list was not the current one and nothing changed.
   * @throws {Error} Only on a storage failure while changing the grants.
   */
  async revokeListed(
    userId: UserId,
    listed: ReadonlyArray<{ readonly id: AgentGrantId; readonly updatedAt: Date }>,
    reason: AgentGrantRevokedReason,
    options: EndAgentGrantOptions,
  ): Promise<AgentGrant[] | null> {
    const revoked = await this.deps.grants.revokeListedForUser(userId, listed, reason, this.deps.clock.now());
    if (revoked === null) return null;
    await this.settleRevoked(revoked, options);
    return revoked;
  }

  /**
   * Finishes grants already stored as revoked by a bulk repository operation (a sweep, a member's
   * removal): revokes their credentials, closes their streams, tells their projects, notifies and audits.
   *
   * @param grants - The grants the bulk operation revoked, as it returned them.
   * @param options - Who acts and from where; `idleDays` for an idle sweep.
   * @returns Resolves when every side effect has run.
   * @throws {Error} Only on a storage failure while revoking credentials.
   */
  async settleRevoked(grants: readonly AgentGrant[], options: EndAgentGrantOptions): Promise<void> {
    announceAgentsChanged(this.deps.events, grants);
    for (const grant of grants) {
      await this.deps.tokens.revokeAllForGrant(grant.id);
      this.deps.streams.close({ kind: 'grant', grantId: grant.id }, 'grant_state');
      const reason = grant.revokedReason;
      if (reason !== null) {
        await this.notify(grant, await this.revokedNotice(grant, reason, options));
      }
      await this.audit(grant, AUDIT_AGENT_GRANT_REVOKED, reason, options);
    }
  }

  /**
   * Takes a project out of every grant of a member who left or was removed from it. The removal is
   * permanent (re-adding the member restores nothing), the member's agent streams on the project close
   * at once, and a grant left with no live project is revoked (`NO_PROJECTS`) with its notice.
   *
   * @param userId - The member who is no longer in the project.
   * @param projectId - The project the member is no longer in.
   * @param options - Who acts and from where.
   * @returns The grants this call changed, those revoked included.
   * @throws {Error} Only on a storage failure while changing the grants.
   */
  async removeMember(userId: UserId, projectId: ProjectId, options: EndAgentGrantOptions): Promise<AgentGrant[]> {
    return this.takeOut(userId, projectId, 'MEMBER_REMOVED', { kind: 'member', userId, projectId }, options);
  }

  /**
   * Takes a project that is about to be deleted out of every grant, whoever gave it, and closes every
   * agent stream on it. It runs before the deletion, which takes the project's grant rows with it: a
   * grant left with no live project is revoked (`NO_PROJECTS`) with its notice, never left behind empty.
   *
   * @param projectId - The project being deleted.
   * @param options - Who acts and from where.
   * @returns The grants this call changed, those revoked included.
   * @throws {Error} Only on a storage failure while changing the grants.
   */
  async removeProject(projectId: ProjectId, options: EndAgentGrantOptions): Promise<AgentGrant[]> {
    return this.takeOut(null, projectId, 'OWNER_DISCONNECTED', { kind: 'project', projectId }, options);
  }

  /**
   * Pauses an active grant: at the user's request, or because it reached one of its quotas.
   *
   * @param grantId - The grant to pause.
   * @param reason - `USER` or `QUOTA`.
   * @param options - Who acts and from where.
   * @returns The paused grant, "not found", or a state error when the grant is not active.
   * @throws {Error} Only on a storage failure while changing the grant.
   */
  async pause(
    grantId: AgentGrantId,
    reason: AgentGrantPauseReason,
    options: EndAgentGrantOptions,
  ): Promise<Result<AgentGrant, AgentGrantNotFoundError | AgentStateTransitionError>> {
    const grant = await this.deps.grants.findById(grantId);
    if (grant === null) return { success: false, error: new AgentGrantNotFoundError() };
    if (grant.state !== 'ACTIVE') {
      return { success: false, error: new AgentStateTransitionError(`An agent grant that is ${grant.state} cannot be PAUSED`) };
    }
    const paused = grant.pause(reason, this.deps.clock.now());
    await this.deps.grants.save(paused);
    this.deps.streams.close({ kind: 'grant', grantId }, reason === 'QUOTA' ? 'quota' : 'grant_state');
    announceAgentsChanged(this.deps.events, [paused]);
    if (reason === 'QUOTA') {
      const quota = options.quota ?? 'edits';
      await this.notify(paused, {
        kind: 'AGENT_PAUSED_QUOTA',
        agentName: await this.agentName(paused),
        quota,
        limit: quotaLimit(paused, quota),
      });
    }
    await this.audit(paused, AUDIT_AGENT_GRANT_PAUSED, reason, options);
    return { success: true, value: paused };
  }

  private async takeOut(
    userId: UserId | null,
    projectId: ProjectId,
    reason: AgentGrantProjectRemovedReason,
    streams: AgentStreamSelector,
    options: EndAgentGrantOptions,
  ): Promise<AgentGrant[]> {
    const changed = await this.deps.grants.markProjectRemoved(userId, projectId, reason, this.deps.clock.now());
    this.deps.streams.close(streams, 'role');
    if (changed.length > 0) this.deps.events.publish(projectId, { type: 'agents-changed' });
    await this.settleRevoked(
      changed.filter((grant) => grant.state === 'REVOKED'),
      options,
    );
    return changed;
  }

  private async revokedNotice(
    grant: AgentGrant,
    reason: AgentGrantRevokedReason,
    options: EndAgentGrantOptions,
  ): Promise<NotificationContent | null> {
    if (reason === 'IDLE' && options.idleDays !== undefined) {
      return { kind: 'AGENT_IDLE_REVOKED', agentName: await this.agentName(grant), idleDays: options.idleDays };
    }
    const cause = REVOKED_NOTICES[reason];
    if (cause === undefined) return null;
    return { kind: 'AGENT_REVOKED', agentName: await this.agentName(grant), cause };
  }

  private async notify(grant: AgentGrant, content: NotificationContent | null): Promise<void> {
    if (content === null) return;
    const result = await this.deps.notifyUsers.execute({
      recipientIds: [grant.userId],
      projectId: null,
      subject: { type: 'AgentGrant', id: grant.id.value },
      content,
    });
    if (!result.success) this.deps.logger?.warn('failed to notify about an ended agent grant', { error: result.error });
  }

  private async agentName(grant: AgentGrant): Promise<string> {
    const client = await this.deps.clients.findById(grant.agentClientId);
    return client?.name ?? 'An agent';
  }

  private async audit(
    grant: AgentGrant,
    action: string,
    reason: string | null,
    options: EndAgentGrantOptions,
  ): Promise<void> {
    await recordAuditSuccess(
      this.deps.auditLogs,
      {
        actorId: options.actorId,
        projectId: null,
        action,
        resourceType: 'AgentGrant',
        resourceId: grant.id.value,
        metadata: { reason, userId: grant.userId.value, agentClientId: grant.agentClientId.value },
        ...(options.context === undefined ? {} : { context: options.context }),
      },
      this.deps.logger,
    );
  }
}
