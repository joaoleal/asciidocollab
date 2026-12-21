import type { PendingActionKind } from '@asciidocollab/primitives';
import {
  AUDIT_AGENT_PENDING_ACTION_APPROVED,
  AUDIT_AGENT_PENDING_ACTION_REJECTED,
} from '../../audit-actions';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import type { PendingAction } from '../../entities/agent/pending-action';
import type { ProjectMember } from '../../entities/project-member';
import { AgentStateTransitionError } from '../../errors/agent/agent-state-transition';
import { PendingActionNotFoundError } from '../../errors/agent/pending-action-not-found';
import { PermissionDeniedError } from '../../errors/common/permission-denied';
import type { GitOperationInProgressError } from '../../errors/git/git-operation-in-progress';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { PendingActionRepository } from '../../ports/agent/pending-action.repository';
import type { ProjectEventPublisher } from '../../ports/events/project-event-publisher';
import type { Logger } from '../../ports/observability/logger';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { Clock } from '../../ports/time/clock';
import type { GitWriteGuard } from '../../services/git-write-guard';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import type { PendingActionId } from '../../value-objects/ids/pending-action-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess, recordAuthorizationDenial } from '../audit-recording';
import { announcePendingAction } from './pending-action-events';

/** The resource type recorded on the audit entries about an action. */
const RESOURCE = 'PendingAction';

/** The stores deciding about an action touches. */
export interface PendingActionDecisionDependencies {
  /** The actions, claimed atomically by whoever decides first. */
  readonly pendingActions: PendingActionRepository;
  /** Who is in the project, and as what. */
  readonly members: Pick<ProjectMemberRepository, 'findByCompositeKey'>;
  /** Whose agent asked. */
  readonly grants: Pick<AgentGrantRepository, 'findById'>;
  /** Tells the project's readers and the agent. */
  readonly events: ProjectEventPublisher;
  /** Where decisions are recorded. */
  readonly auditLog: AuditLogRepository;
  /** Time of the decision. */
  readonly clock: Clock;
  /** Sink for a record that failed. */
  readonly logger?: Logger;
}

/** A person's decision about one action. */
export interface DecidePendingActionInput {
  /** The person. */
  readonly actorId: UserId;
  /** The project they are in. */
  readonly projectId: ProjectId;
  /** The action. */
  readonly actionId: PendingActionId;
  /** The request origin. */
  readonly context?: RequestContext;
}

/** An approved action with the person who approved it. */
export interface ApprovedAction {
  /** The action, claimed by its approver. */
  readonly action: PendingAction;
  /** Who approved it. */
  readonly approvedById: UserId;
  /** The request origin. */
  readonly context?: RequestContext;
}

/** How running an approved action ended: null when it took effect, or why it did not, for the approver. */
export type ExecutionFailure = string | null;

/** Runs one kind of approved action. */
export interface PendingActionExecutor {
  /**
   * Checks the agent's access and the request's conditions as they are now, then does what was asked.
   *
   * @param approved - The action and its approver.
   * @returns Null when it took effect; otherwise why it did not, in words for the approver.
   * @throws {Error} Only on a storage failure.
   */
  run(approved: ApprovedAction): Promise<ExecutionFailure>;
}

/** What approving touches besides the decision itself. */
export interface ApprovePendingActionDependencies extends PendingActionDecisionDependencies {
  /** Keeps what runs and git's own changes to the files apart. */
  readonly gitWriteGuard: Pick<GitWriteGuard, 'during'>;
  /** What each kind of action does. */
  readonly executors: Partial<Readonly<Record<PendingActionKind, PendingActionExecutor>>>;
}

/** Why a decision was not recorded. */
export type DecidePendingActionError = PendingActionNotFoundError | PermissionDeniedError | AgentStateTransitionError;

/**
 * Tells whether a person may approve what an agent asked for: its own user, and owners of the project.
 *
 * @param actorId - The person.
 * @param member - Their membership of the action's project, or null.
 * @param grant - The agent's grant, or null once it is gone.
 * @returns True when they may; never for somebody outside the project.
 */
export function mayApprovePendingAction(actorId: UserId, member: Pick<ProjectMember, 'role'> | null, grant: Pick<AgentGrant, 'userId'> | null): boolean {
  if (member === null) return false;
  return member.role.value === 'owner' || grant?.userId.equals(actorId) === true;
}

/**
 * Tells whether a person may turn down what an agent asked for: whoever may approve it, and every editor,
 * who may also decline everything an agent has waiting at once. Turning down changes nothing.
 *
 * @param actorId - The person.
 * @param member - Their membership of the action's project, or null.
 * @param grant - The agent's grant, or null once it is gone.
 * @returns True when they may; never for somebody outside the project.
 */
export function mayRejectPendingAction(actorId: UserId, member: Pick<ProjectMember, 'role'> | null, grant: Pick<AgentGrant, 'userId'> | null): boolean {
  return member !== null && (member.role.value !== 'viewer' || mayApprovePendingAction(actorId, member, grant));
}

/**
 * Finds the action and checks that the person may decide about it.
 *
 * @param dependencies - The actions, the members and the grants.
 * @param input - Who decides about what.
 * @param decision - The rule for the decision and what a refusal is recorded as.
 * @param decision.may - Tells whether the person may take it.
 * @param decision.reason - Why a member may not.
 * @returns The action, or why the person may not decide.
 */
async function decidable(
  dependencies: PendingActionDecisionDependencies,
  { actorId, projectId, actionId, context }: DecidePendingActionInput,
  decision: { readonly may: typeof mayApprovePendingAction; readonly reason: string },
): Promise<Result<PendingAction, PendingActionNotFoundError | PermissionDeniedError>> {
  const { pendingActions, members, grants, auditLog, logger } = dependencies;
  const member = await members.findByCompositeKey(projectId, actorId);
  const action = member === null ? null : await pendingActions.findById(projectId, actionId);
  if (member !== null && action === null) return { success: false, error: new PendingActionNotFoundError() };
  const grant = action === null ? null : await grants.findById(action.grantId);
  if (action !== null && decision.may(actorId, member, grant)) return { success: true, value: action };
  const reason = member === null ? 'not_a_member' : decision.reason;
  await recordAuthorizationDenial(auditLog, { actorId, projectId, resourceType: RESOURCE, resourceId: actionId.value, reason, context }, logger);
  return { success: false, error: new PermissionDeniedError('Permission denied', RESOURCE, actionId.value, reason) };
}

/**
 * Records how an action was decided.
 *
 * @param dependencies - The audit log.
 * @param decision - The audit action, who decided (null for the system) and the request origin.
 * @param about - What was decided on, in its state afterwards.
 * @param metadata - More facts about the decision.
 */
export async function recordPendingActionDecision(
  dependencies: Pick<PendingActionDecisionDependencies, 'auditLog' | 'logger'>,
  decision: { readonly action: string; readonly actorId: UserId | null; readonly context?: RequestContext },
  about: PendingAction,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await recordAuditSuccess(
    dependencies.auditLog,
    {
      actorId: decision.actorId,
      projectId: about.projectId,
      action: decision.action,
      resourceType: RESOURCE,
      resourceId: about.id.value,
      metadata: {
        kind: about.kind,
        grantId: about.grantId.value,
        ...(about.requestedById === null ? {} : { requestedById: about.requestedById.value }),
        ...metadata,
      },
      context: decision.context,
    },
    dependencies.logger,
  );
}

/**
 * Lets the agent's user or a project owner approve what an agent asked for, and does it. Approval is no
 * bypass: the agent's access and the request's conditions are checked again as it runs, and an action that
 * no longer holds fails with the reason. Of several people deciding at once exactly one takes effect.
 */
export class ApprovePendingAction {
  /**
   * @param dependencies - The stores, git's guard and what each kind does.
   */
  constructor(private readonly dependencies: ApprovePendingActionDependencies) {}

  /**
   * Approves the action and runs it.
   *
   * @param input - Who approves what.
   * @returns The action, `APPLIED` or `FAILED` with the reason; that it does not exist; a refusal; that it
   *   does not wait any more; or that git holds the project, with the action still waiting.
   * @throws {Error} Only on a storage failure; the action is `FAILED` then too.
   */
  async execute(input: DecidePendingActionInput): Promise<Result<PendingAction, DecidePendingActionError | GitOperationInProgressError>> {
    const { gitWriteGuard, executors } = this.dependencies;
    const found = await decidable(this.dependencies, input, { may: mayApprovePendingAction, reason: 'not_the_agents_user_or_owner' });
    if (!found.success) return found;
    const executor = executors[found.value.kind];
    if (executor === undefined) return { success: false, error: new AgentStateTransitionError(`Nothing runs a ${found.value.kind} action`) };
    // Claimed inside the guard, so that an action git kept from running still waits.
    const guarded = await gitWriteGuard.during(input.projectId, () => this.run(input, executor));
    return guarded.success ? guarded.value : guarded;
  }

  /** Claims the action, runs it and stores how it ended. */
  private async run(input: DecidePendingActionInput, executor: PendingActionExecutor): Promise<Result<PendingAction, AgentStateTransitionError>> {
    const { pendingActions, clock } = this.dependencies;
    const { actorId, projectId, actionId, context } = input;
    const claimed = await pendingActions.claimForDecision(projectId, actionId, { state: 'APPROVED', by: actorId, at: clock.now() });
    if (claimed === null) return { success: false, error: new AgentStateTransitionError('The action does not wait for a decision any more') };
    let failure: ExecutionFailure;
    try {
      failure = await executor.run({ action: claimed, approvedById: actorId, ...(context === undefined ? {} : { context }) });
    } catch (error) {
      await this.finish(input, claimed.markFailed('Something went wrong; check whether the change was made.'));
      throw error;
    }
    return { success: true, value: await this.finish(input, failure === null ? claimed.markApplied() : claimed.markFailed(failure)) };
  }

  /** Stores, announces and records how the action ended. */
  private async finish({ actorId, context }: DecidePendingActionInput, action: PendingAction): Promise<PendingAction> {
    await this.dependencies.pendingActions.save(action);
    announcePendingAction(this.dependencies.events, action);
    const decision = { action: AUDIT_AGENT_PENDING_ACTION_APPROVED, actorId, ...(context === undefined ? {} : { context }) };
    await recordPendingActionDecision(this.dependencies, decision, action, {
      outcome: action.state,
      ...(action.failureReason === null ? {} : { reason: action.failureReason }),
    });
    return action;
  }
}

/** Lets every editor, and the agent's user, turn down what an agent asked for. Nothing in the project changes. */
export class RejectPendingAction {
  /**
   * @param dependencies - The stores the decision touches.
   */
  constructor(private readonly dependencies: PendingActionDecisionDependencies) {}

  /**
   * Rejects the action.
   *
   * @param input - Who rejects what.
   * @returns The rejected action; that it does not exist; a refusal; or that it does not wait any more.
   * @throws {Error} Only on a storage failure.
   */
  async execute(input: DecidePendingActionInput): Promise<Result<PendingAction, DecidePendingActionError>> {
    const { pendingActions, events, clock } = this.dependencies;
    const { actorId, projectId, actionId, context } = input;
    const found = await decidable(this.dependencies, input, { may: mayRejectPendingAction, reason: 'not_an_editor' });
    if (!found.success) return found;
    const rejected = await pendingActions.claimForDecision(projectId, actionId, { state: 'REJECTED', by: actorId, at: clock.now() });
    if (rejected === null) return { success: false, error: new AgentStateTransitionError('The action does not wait for a decision any more') };
    announcePendingAction(events, rejected);
    await recordPendingActionDecision(this.dependencies, { action: AUDIT_AGENT_PENDING_ACTION_REJECTED, actorId, ...(context === undefined ? {} : { context }) }, rejected);
    return { success: true, value: rejected };
  }
}
