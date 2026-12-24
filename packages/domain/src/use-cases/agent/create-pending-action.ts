import { randomUUID } from 'node:crypto';
import type { PendingActionKind } from '@asciidocollab/primitives';
import { AUDIT_AGENT_PENDING_ACTION_REQUESTED } from '../../audit-actions';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import { PENDING_ACTION_LIFETIME_MS, PendingAction } from '../../entities/agent/pending-action';
import { TooManyPendingActionsError } from '../../errors/agent/too-many-pending-actions';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { PendingActionRepository } from '../../ports/agent/pending-action.repository';
import type { ProjectEventPublisher } from '../../ports/events/project-event-publisher';
import type { Logger } from '../../ports/observability/logger';
import type { ProjectRepository } from '../../ports/project/project.repository';
import type { Clock } from '../../ports/time/clock';
import type { JsonObject } from '../../types/json';
import type { RequestContext } from '../../types/request-context';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { Result } from '../../types/result';
import { PendingActionId } from '../../value-objects/ids/pending-action-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess, recordAuthorizationDenial } from '../audit-recording';
import type { NotifyUsersUseCase } from '../notifications/notify-users';
import { agentAuditOrigin } from './agent-review-support';
import { announcePendingAction } from './pending-action-events';

/**
 * How many of one agent's requests may wait for a decision at once, in all its projects together. Each
 * keeps its whole text for up to a day and a person has to read it.
 */
export const WAITING_PENDING_ACTIONS_MAX = 100;

/**
 * How many bytes those requests may keep together. A held edit keeps its texts twice, to run it and to show
 * it, so about sixteen batches of the largest usual size fit.
 */
export const WAITING_PENDING_ACTION_BYTES_MAX = 8 * 1024 * 1024;

/** What the agent's user and the project learn from, and where the action is kept. */
export interface CreatePendingActionDependencies {
  /** Where the action waits. */
  readonly pendingActions: Pick<PendingActionRepository, 'create'>;
  /** Project names, for the notice. */
  readonly projects: Pick<ProjectRepository, 'findById'>;
  /** Tells the agent's user that a decision waits. */
  readonly notifyUsers: Pick<NotifyUsersUseCase, 'execute'>;
  /** Tells the project's readers and the agent. */
  readonly events: ProjectEventPublisher;
  /** Where the request is recorded. */
  readonly auditLog: AuditLogRepository;
  /** Starts the day the action waits. */
  readonly clock: Clock;
  /** Sink for a notice or record that failed. */
  readonly logger?: Logger;
}

/** A change an agent asked for that needs a person's approval. */
export interface CreatePendingActionInput {
  /** The grant the agent acts under, as the authorizer read it. */
  readonly grant: AgentGrant;
  /** The name the agent goes by. */
  readonly agentName: string;
  /** The project it changes. */
  readonly projectId: ProjectId;
  /** What it does. */
  readonly kind: PendingActionKind;
  /** The member who asked the agent for it, when that is known and not the grant's user. */
  readonly requestedById: UserId | null;
  /** Everything needed to run it once approved. */
  readonly payload: JsonObject;
  /** Lines naming exactly what it removes or sends; the first sums it up. */
  readonly effects: readonly string[];
  /** The request origin. */
  readonly context?: RequestContext;
}

/**
 * Stores what an agent asked for until a person decides, and says so to the project's readers and the
 * agent's user. The only way a pending action comes to be: the caller has authorized the agent and
 * charged its quota already.
 */
export class CreatePendingAction {
  /**
   * @param dependencies - Where the action is kept and who is told.
   */
  constructor(private readonly dependencies: CreatePendingActionDependencies) {}

  /**
   * Stores the action and announces it.
   *
   * @param input - What the agent asked for and what it would do.
   * @returns The action, waiting for a decision; or a refusal when as many of the agent's requests wait,
   *   or as much text, as it may have, with nothing stored.
   * @throws {ValidationError} If the effects are empty; the caller built them wrong.
   * @throws {Error} Only on a storage failure of the action itself.
   */
  async execute(input: CreatePendingActionInput): Promise<Result<PendingAction, TooManyPendingActionsError>> {
    const { pendingActions, clock, events } = this.dependencies;
    const { grant, projectId, kind, requestedById, payload, effects } = input;
    const now = clock.now();
    const action = PendingAction.create({
      id: PendingActionId.create(randomUUID()),
      projectId,
      grantId: grant.id,
      requestedById,
      kind,
      payload,
      effects,
      state: 'PENDING',
      decidedById: null,
      decidedAt: null,
      failureReason: null,
      expiresAt: new Date(now.getTime() + PENDING_ACTION_LIFETIME_MS),
      createdAt: now,
    });
    const limits = { count: WAITING_PENDING_ACTIONS_MAX, bytes: WAITING_PENDING_ACTION_BYTES_MAX };
    if (!(await pendingActions.create(action, limits))) {
      await recordAuthorizationDenial(
        this.dependencies.auditLog,
        { actorId: grant.userId, projectId, resourceType: 'AgentGrant', resourceId: grant.id.value, reason: 'limit', context: input.context },
        this.dependencies.logger,
      );
      return { success: false, error: new TooManyPendingActionsError(limits) };
    }
    announcePendingAction(events, action);
    await this.record(input, action);
    await this.notify(input, action);
    return { success: true, value: action };
  }

  /** Records the request in one line, which outlives the action; its whole text stays in the action. */
  private async record({ grant, agentName, projectId, kind, requestedById, context }: CreatePendingActionInput, action: PendingAction): Promise<void> {
    await recordAuditSuccess(
      this.dependencies.auditLog,
      {
        actorId: grant.userId,
        projectId,
        action: AUDIT_AGENT_PENDING_ACTION_REQUESTED,
        resourceType: 'PendingAction',
        resourceId: action.id.value,
        metadata: { ...agentAuditOrigin(grant, agentName), kind, request: action.summary, ...(requestedById === null ? {} : { requestedById: requestedById.value }) },
        context,
      },
      this.dependencies.logger,
    );
  }

  /** Tells the agent's user; the action waits either way. */
  private async notify({ grant, agentName, projectId, kind }: CreatePendingActionInput, action: PendingAction): Promise<void> {
    const { projects, notifyUsers, logger } = this.dependencies;
    try {
      const project = await projects.findById(projectId);
      const notified = await notifyUsers.execute({
        recipientIds: [grant.userId],
        projectId,
        subject: { type: 'PendingAction', id: action.id.value },
        content: { kind: 'PENDING_ACTION_WAITING', agentName, projectName: project?.name.value ?? '', action: kind },
      });
      if (!notified.success) logger?.warn('failed to notify about a pending action', { error: notified.error });
    } catch (error) {
      logger?.warn('failed to notify about a pending action', { error });
    }
  }
}
