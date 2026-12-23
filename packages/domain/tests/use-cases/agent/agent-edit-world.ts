import { ConsumeAgentQuotaUseCase, CreatePendingAction, EndAgentGrant, NotifyUsersUseCase, ProjectMember, Role, UserId } from '../../../src';
import type { AgentEditDependencies, PendingActionDecisionDependencies, ProjectAgentPolicyChange } from '../../../src';
import { InMemoryAgentChangeMarkerRepository } from '../../ports/agent/in-memory-agent-change-marker.repository';
import { InMemoryAgentEditIntentRepository } from '../../ports/agent/in-memory-agent-edit-intent.repository';
import { InMemoryAgentTokenRepository } from '../../ports/agent/in-memory-agent-token.repository';
import { InMemoryAgentUsageRepository } from '../../ports/agent/in-memory-agent-usage.repository';
import { InMemoryPendingActionRepository } from '../../ports/agent/in-memory-pending-action.repository';
import { InMemoryStreamRegistry } from '../../ports/events/in-memory-stream-registry';
import { decisionWorld, type DecisionWorld } from '../review/decision-world';
import { PROJECT, type ReadWorldSetup } from './agent-read-world';
import { agentWorkWorld } from '../../services/agent-work-world';

export const OWNER = UserId.create('550e8400-e29b-41d4-a716-446655440004');

/** A policy under which agents edit directly. */
export const DIRECT_EDITS: ProjectAgentPolicyChange = {
  mode: 'ALLOWED',
  allowDirectEdits: true,
  allowNewFiles: true,
  allowGitCommits: false,
  allowPushRequests: false,
  deleteMove: 'WITH_APPROVAL',
};

/** The decision world with everything an agent's direct edits and their approval touch. */
export interface EditWorld extends DecisionWorld {
  readonly usage: InMemoryAgentUsageRepository;
  /** The daily quota every agent write is charged through. */
  readonly quota: ConsumeAgentQuotaUseCase;
  readonly pendingActions: InMemoryPendingActionRepository;
  readonly markers: InMemoryAgentChangeMarkerRepository;
  readonly intents: InMemoryAgentEditIntentRepository;
  readonly createPendingAction: CreatePendingAction;
  readonly direct: AgentEditDependencies;
  readonly approvals: PendingActionDecisionDependencies;
}

/**
 * Builds a project with a git repository where agents may edit directly, and a second owner.
 *
 * @param setup - Overrides for the grant, the role, the policy and the git connection.
 * @returns The stores and the dependencies to build the edit and approval use cases from.
 */
export async function editWorld(setup: ReadWorldSetup = {}): Promise<EditWorld> {
  const world = await decisionWorld({ policy: DIRECT_EDITS, gitConnected: true, ...setup });
  await world.members.addMember(new ProjectMember(PROJECT, OWNER, Role.create('owner')));
  const usage = new InMemoryAgentUsageRepository();
  const pendingActions = new InMemoryPendingActionRepository();
  const markers = new InMemoryAgentChangeMarkerRepository();
  const { clock, events, audit, projects, clients, grants } = world;
  const intents = new InMemoryAgentEditIntentRepository(audit);
  const notifyUsers = new NotifyUsersUseCase(world.notifications, clock);
  const createPendingAction = new CreatePendingAction({ pendingActions, projects, notifyUsers, events, auditLog: audit, clock });
  const endAgentGrant = new EndAgentGrant({
    grants,
    clients,
    tokens: new InMemoryAgentTokenRepository(),
    work: agentWorkWorld({ streams: new InMemoryStreamRegistry(), grants, clock }).work,
    events,
    notifyUsers,
    auditLogs: audit,
    clock,
  });
  const quota = new ConsumeAgentQuotaUseCase(usage, endAgentGrant, clock);
  const direct: AgentEditDependencies = {
    ...world.dependencies,
    clients,
    markers,
    intents,
    consumeQuota: quota,
    createPendingAction,
    gitWriteGuard: world.decide.gitWriteGuard,
    collabDeadlineMs: 5000,
  };
  const approvals: PendingActionDecisionDependencies = {
    pendingActions,
    members: world.members,
    grants,
    events,
    auditLog: audit,
    clock,
  };
  return { ...world, usage, quota, pendingActions, markers, intents, createPendingAction, direct, approvals };
}
