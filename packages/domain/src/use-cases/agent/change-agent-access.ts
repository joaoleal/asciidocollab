import { AUDIT_AGENT_ACCESS_CHANGED } from '../../audit-actions';
import type { AgentGrant, AgentGrantAccessChange } from '../../entities/agent/agent-grant';
import { ProjectAgentPolicy } from '../../entities/agent/project-agent-policy';
import { AgentGrantNotFoundError } from '../../errors/agent/agent-grant-not-found';
import { AgentStateTransitionError } from '../../errors/agent/agent-state-transition';
import { ReauthenticationRequiredError } from '../../errors/auth/reauthentication-required';
import { ValidationError } from '../../errors/common/validation-error';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { AgentTokenRepository } from '../../ports/agent/agent-token.repository';
import type { ProjectAgentPolicyRepository } from '../../ports/agent/project-agent-policy.repository';
import type { ProjectEventPublisher } from '../../ports/events/project-event-publisher';
import type { Logger } from '../../ports/observability/logger';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { Clock } from '../../ports/time/clock';
import { changeAgentGrant } from '../../services/change-agent-grant';
import type { AgentInstanceDefaults, InstanceAgentSettings } from '../../services/instance-agent-settings';
import { isRecentlyReauthenticated } from '../../services/recent-reauthentication';
import type { StopAgentWork } from '../../services/stop-agent-work';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess } from '../audit-recording';
import { unavailableTo } from './list-consentable-projects';
import { refuseWhileAgentsOff } from './oauth-request';

/** Milliseconds in a day. */
const DAY_MS = 86_400_000;

/** The stores and services a change of access touches. */
export interface ChangeAgentAccessDependencies {
  /** The grants. */
  readonly grants: Pick<AgentGrantRepository, 'findById' | 'change'>;
  /** The agent's refresh tokens, which end with its grant. */
  readonly tokens: Pick<AgentTokenRepository, 'moveRefreshExpiry'>;
  /** The user's memberships: an agent is only given projects its user belongs to. */
  readonly members: Pick<ProjectMemberRepository, 'findByCompositeKey'>;
  /** Owners' agent policies: an agent is only given projects that allow it. */
  readonly policies: Pick<ProjectAgentPolicyRepository, 'findByProject'>;
  /** Whether agents are on, and the longest a grant may last. */
  readonly settings: Pick<InstanceAgentSettings, 'defaults' | 'mode'>;
  /** What the agent has open on a project it loses, ended at once. */
  readonly work: Pick<StopAgentWork, 'stop'>;
  /** Tells the projects' people, and the agent's remaining streams, that its access changed. */
  readonly events: ProjectEventPublisher;
  /** Where the change is recorded. */
  readonly auditLogs: AuditLogRepository;
  /** When the change happens. */
  readonly clock: Clock;
  /** Sink for an audit write that failed. */
  readonly logger?: Logger;
}

/**
 * What the user adds and removes. Scopes and projects come as differences, so a page that was open while
 * something else changed the grant never gives back what the user did not ask for.
 */
export interface AgentAccessDifference {
  /** Scopes to give. */
  readonly addScopes?: readonly string[];
  /** Scopes to take away. */
  readonly removeScopes?: readonly string[];
  /** Projects to give. */
  readonly addProjectIds?: readonly ProjectId[];
  /** Projects to take away. */
  readonly removeProjectIds?: readonly ProjectId[];
  /** Every path pattern afterwards; empty means whole projects. */
  readonly pathPatterns?: readonly string[];
  /** When the access ends. */
  readonly expiresAt?: Date;
}

/** Who changes what. */
export interface ChangeAgentAccessInput {
  /** The signed-in user. */
  readonly userId: UserId;
  /** The user's grant. */
  readonly grantId: AgentGrantId;
  /** What is added and removed. */
  readonly change: AgentAccessDifference;
  /** When the user last entered their password again in this session, or null. */
  readonly reauthenticatedAt: Date | null;
  /** The request origin, for the audit. */
  readonly context?: RequestContext;
}

/** Why access was not changed. */
export type ChangeAgentAccessError =
  | AgentGrantNotFoundError
  | AgentStateTransitionError
  | ReauthenticationRequiredError
  | ValidationError;

/**
 * Tells the latest end a user may give a grant.
 *
 * @param defaults - The instance's limits.
 * @param now - The time of the change.
 * @returns The instant.
 */
export function latestGrantExpiry(defaults: Pick<AgentInstanceDefaults, 'maxGrantLifetimeDays'>, now: Date): Date {
  return new Date(now.getTime() + defaults.maxGrantLifetimeDays * DAY_MS);
}

/**
 * Turns what the user adds and removes into what a grant allows afterwards.
 *
 * @param stored - The grant now.
 * @param difference - What the user adds and removes.
 * @returns The change for the grant.
 */
function accessAfter(stored: AgentGrant, difference: AgentAccessDifference): AgentGrantAccessChange {
  const { addScopes = [], removeScopes = [], addProjectIds = [], removeProjectIds = [], pathPatterns, expiresAt } = difference;
  const removed = (projectId: ProjectId): boolean => removeProjectIds.some((id) => id.equals(projectId));
  return {
    scopes: [...stored.scopes.filter((scope) => !removeScopes.includes(scope)), ...addScopes],
    projectIds: [
      ...stored.liveProjectIds().filter((projectId) => !removed(projectId)),
      ...addProjectIds.filter((projectId) => !stored.coversProject(projectId)),
    ],
    ...(pathPatterns === undefined ? {} : { pathPatterns }),
    ...(expiresAt === undefined ? {} : { expiresAt }),
  };
}

/**
 * Lets a user change what one of their agents may do: its scopes, projects, paths and end. Taking away
 * needs nothing more; giving needs the user's password from the last few minutes, and never reaches
 * beyond the user's own projects, their owners' policies and the longest lifetime the instance allows.
 * Only a signed-in user gets here: an agent has no way to change its own access.
 */
export class ChangeAgentAccessUseCase {
  /**
   * @param dependencies - The stores and services the change touches.
   */
  constructor(private readonly dependencies: ChangeAgentAccessDependencies) {}

  /**
   * Changes the access. A stream on a project the agent loses closes at once; its other streams check
   * their access again before they carry anything more.
   *
   * @param input - The user, the grant, what is added and removed, and the user's last password entry.
   * @returns The grant as now stored; not found for another user's grant; a state error for a revoked one
   *   or while agents are off; a validation error for a change that may not be made; or that the user's
   *   password is needed first.
   * @throws {Error} Only on a storage failure.
   */
  async execute(input: ChangeAgentAccessInput): Promise<Result<AgentGrant, ChangeAgentAccessError>> {
    const { userId, grantId, change, context } = input;
    const { grants, tokens, settings, work, events, auditLogs, clock, logger } = this.dependencies;
    const found = await grants.findById(grantId);
    if (found === null || !found.userId.equals(userId)) return { success: false, error: new AgentGrantNotFoundError() };
    const now = clock.now();
    if (change.expiresAt !== undefined && change.expiresAt.getTime() <= now.getTime()) {
      return { success: false, error: new ValidationError('An agent grant ends in the future; revoke it to end it now') };
    }
    const latest = latestGrantExpiry(await settings.defaults(), now);
    const refusal = await this.refusalToAdd(found, change);
    if (refusal !== null) return { success: false, error: refusal };

    let before = found;
    const apply = (stored: AgentGrant): AgentGrant => {
      before = stored;
      const next = stored.changeAccess(accessAfter(stored, change), now);
      if (next.expiresAt.getTime() > Math.max(latest.getTime(), stored.expiresAt.getTime())) {
        throw new ValidationError("An agent grant cannot outlive the instance's maximum grant lifetime");
      }
      if (next.addsAccessTo(stored) && !isRecentlyReauthenticated(input.reauthenticatedAt, now)) {
        throw new ReauthenticationRequiredError();
      }
      return next;
    };
    let changed;
    try {
      changed = await changeAgentGrant(grants, grantId, apply);
    } catch (error) {
      if (error instanceof ValidationError || error instanceof ReauthenticationRequiredError) return { success: false, error };
      throw error;
    }
    if (!changed.success) return changed;

    const grant = changed.value;
    const lost = before.liveProjectIds().filter((projectId) => !grant.coversProject(projectId));
    const gained = grant.liveProjectIds().filter((projectId) => !before.coversProject(projectId));
    if (grant.expiresAt.getTime() > before.expiresAt.getTime()) await tokens.moveRefreshExpiry(grantId, grant.expiresAt);
    for (const projectId of lost) await work.stop({ kind: 'grantInProject', grantId, projectId }, 'grant_state');
    for (const projectId of [...grant.liveProjectIds(), ...lost]) {
      events.publish(projectId, { type: 'agents-changed', accessChangedGrantId: grantId.value });
    }
    await recordAuditSuccess(
      auditLogs,
      {
        actorId: userId,
        projectId: null,
        action: AUDIT_AGENT_ACCESS_CHANGED,
        resourceType: 'AgentGrant',
        resourceId: grantId.value,
        metadata: {
          agentClientId: grant.agentClientId.value,
          addedScopes: grant.scopes.filter((scope) => !before.hasScope(scope)),
          removedScopes: before.scopes.filter((scope) => !grant.hasScope(scope)),
          addedProjectIds: gained.map(({ value }) => value),
          removedProjectIds: lost.map(({ value }) => value),
          ...(change.pathPatterns === undefined ? {} : { paths: grant.pathPatterns.map(({ value }) => value) }),
          ...(change.expiresAt === undefined ? {} : { expiresAt: grant.expiresAt.toISOString() }),
        },
        context,
      },
      logger,
    );
    return { success: true, value: grant };
  }

  /**
   * Checks what only the stores can tell about a change that gives something: that agents are on, and that
   * each project given is the user's and lets the agent in. The agent's requests are checked against both
   * again, so a project that turns agents off a moment later is still closed to it.
   *
   * @param grant - The grant now.
   * @param change - What the user adds and removes.
   * @returns Why it may not be given, or null.
   */
  private async refusalToAdd(grant: AgentGrant, change: AgentAccessDifference): Promise<AgentStateTransitionError | ValidationError | null> {
    const { members, policies, settings } = this.dependencies;
    const projectIds = (change.addProjectIds ?? []).filter((projectId) => !grant.coversProject(projectId));
    const held = new Set<string>(grant.scopes);
    const givesScope = (change.addScopes ?? []).some((scope) => !held.has(scope));
    if ((givesScope || projectIds.length > 0) && (await refuseWhileAgentsOff(settings)) !== null) {
      return new AgentStateTransitionError('AI agents are switched off on this server');
    }
    const defaults = await settings.defaults();
    for (const projectId of projectIds) {
      if ((await members.findByCompositeKey(projectId, grant.userId)) === null) {
        return new ValidationError('A chosen project is not one of yours');
      }
      const policy = (await policies.findByProject(projectId)) ?? ProjectAgentPolicy.defaultFor(projectId, defaults);
      if (unavailableTo(policy, grant.agentClientId) !== null) {
        return new ValidationError('A chosen project does not allow this agent');
      }
    }
    return null;
  }
}
