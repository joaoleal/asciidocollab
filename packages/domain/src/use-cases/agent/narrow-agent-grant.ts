import { AUDIT_AGENT_GRANT_NARROWED } from '../../audit-actions';
import type { AgentGrant, AgentGrantNarrowing } from '../../entities/agent/agent-grant';
import { AgentGrantNotFoundError } from '../../errors/agent/agent-grant-not-found';
import type { AgentStateTransitionError } from '../../errors/agent/agent-state-transition';
import { ValidationError } from '../../errors/common/validation-error';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { ProjectEventPublisher } from '../../ports/events/project-event-publisher';
import type { StreamRegistry } from '../../ports/events/stream-registry';
import type { Logger } from '../../ports/observability/logger';
import type { Clock } from '../../ports/time/clock';
import { changeAgentGrant } from '../../services/change-agent-grant';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess } from '../audit-recording';

/** The stores and services narrowing a grant touches. */
export interface NarrowAgentGrantDependencies {
  /** The grants. */
  readonly grants: Pick<AgentGrantRepository, 'findById' | 'change'>;
  /** Open agent streams: those on a project the grant loses close at once. */
  readonly streams: Pick<StreamRegistry, 'close'>;
  /** Tells the projects' people, and the agent's remaining streams, that its access changed. */
  readonly events: ProjectEventPublisher;
  /** Where the change is recorded. */
  readonly auditLogs: AuditLogRepository;
  /** When the change happens. */
  readonly clock: Clock;
  /** Sink for an audit write that failed. */
  readonly logger?: Logger;
}

/** What a user takes away from one of their agents. */
export interface NarrowAgentGrantInput {
  /** The signed-in user. */
  readonly userId: UserId;
  /** The user's grant. */
  readonly grantId: AgentGrantId;
  /** What is left; members not given stay as they are. */
  readonly change: AgentGrantNarrowing;
  /** The request origin, for the audit. */
  readonly context?: RequestContext;
}

/**
 * Lets a user take access away from one of their agents without ending it: projects, scopes, paths, time,
 * or requests from other editors. Nothing can be added here; that needs a new consent.
 */
export class NarrowAgentGrantUseCase {
  /**
   * @param dependencies - The stores and services the change touches.
   */
  constructor(private readonly dependencies: NarrowAgentGrantDependencies) {}

  /**
   * Narrows the grant. A stream on a project it loses closes at once; its other streams check their
   * access again before they carry anything more.
   *
   * @param input - The user, the grant and what is left of it.
   * @returns The grant as now stored, not found for another user's grant, a state error for a revoked
   *   one, or a validation error for anything that would widen it, end it or leave it empty.
   * @throws {Error} Only on a storage failure.
   */
  async execute({
    userId,
    grantId,
    change,
    context,
  }: NarrowAgentGrantInput): Promise<Result<AgentGrant, AgentGrantNotFoundError | AgentStateTransitionError | ValidationError>> {
    const { grants, streams, events, auditLogs, clock, logger } = this.dependencies;
    const found = await grants.findById(grantId);
    if (found === null || !found.userId.equals(userId)) return { success: false, error: new AgentGrantNotFoundError() };
    const now = clock.now();
    if (change.expiresAt !== undefined && change.expiresAt.getTime() <= now.getTime()) {
      return { success: false, error: new ValidationError('An agent grant ends in the future; revoke it to end it now') };
    }

    let lost: ProjectId[] = [];
    const narrow = (stored: AgentGrant): AgentGrant => {
      const next = stored.narrow(change, now);
      lost = stored.liveProjectIds().filter((projectId) => !next.coversProject(projectId));
      return next;
    };
    let narrowed;
    try {
      narrowed = await changeAgentGrant(grants, grantId, narrow);
    } catch (error) {
      if (error instanceof ValidationError) return { success: false, error };
      throw error;
    }
    if (!narrowed.success) return narrowed;

    const grant = narrowed.value;
    for (const projectId of lost) streams.close({ kind: 'grantInProject', grantId, projectId }, 'grant_state');
    for (const projectId of [...grant.liveProjectIds(), ...lost]) {
      events.publish(projectId, { type: 'agents-changed', narrowedGrantId: grantId.value });
    }
    await recordAuditSuccess(
      auditLogs,
      {
        actorId: userId,
        projectId: null,
        action: AUDIT_AGENT_GRANT_NARROWED,
        resourceType: 'AgentGrant',
        resourceId: grantId.value,
        metadata: {
          agentClientId: grant.agentClientId.value,
          removedProjectIds: lost.map(({ value }) => value),
          ...(change.scopes === undefined ? {} : { scopes: grant.scopes }),
          ...(change.pathPatterns === undefined ? {} : { paths: grant.pathPatterns.map(({ value }) => value) }),
          ...(change.expiresAt === undefined ? {} : { expiresAt: grant.expiresAt.toISOString() }),
          ...(change.allowRequestsFromEditors === undefined ? {} : { allowRequestsFromEditors: grant.allowRequestsFromEditors }),
        },
        context,
      },
      logger,
    );
    return { success: true, value: grant };
  }
}
