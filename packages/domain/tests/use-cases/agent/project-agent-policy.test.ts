import { randomUUID } from 'node:crypto';
import {
  AgentClient,
  AgentClientId,
  AgentGrant,
  AgentGrantId,
  AgentGrantNotFoundError,
  AgentPolicyGitFallback,
  AgentPolicyNeedsGitError,
  AUDIT_AGENT_DISCONNECTED_BY_OWNER,
  AUDIT_AGENT_ACCESS_CHANGED,
  AUDIT_AGENT_INSTANCE_SETTING_CHANGED,
  AUDIT_AGENT_PENDING_ACTION_CANCELLED,
  AUDIT_AGENT_POLICY_CHANGED,
  AUDIT_AUTHZ_DENIED,
  DisconnectAgentFromProjectUseCase,
  Email,
  EndAgentGrant,
  FileNodeId,
  GetAgentPolicyUseCase,
  GetInstanceAgentSettingsUseCase,
  GitProvider,
  GitRepository,
  GitRepositoryId,
  InstanceAgentSettings,
  ListConnectableAgentsUseCase,
  ListProjectAgentsUseCase,
  NotifyUsersUseCase,
  PendingAction,
  PendingActionId,
  PermissionDeniedError,
  Project,
  ProjectAgentPolicy,
  ProjectId,
  ProjectMember,
  ProjectName,
  ProjectNotFoundError,
  Role,
  Timestamps,
  UpdateAgentPolicyUseCase,
  UpdateInstanceAgentSettingsUseCase,
  User,
  UserId,
  ValidationError,
} from '../../../src';
import type { AgentStreamEntry, ProjectAgentPolicyDependencies, ProjectAgentsDependencies } from '../../../src';
import type { AgentRefusalReason } from '@asciidocollab/primitives';
import { InMemoryAgentClientRepository } from '../../ports/agent/in-memory-agent-client.repository';
import { InMemoryAgentGrantRepository } from '../../ports/agent/in-memory-agent-grant.repository';
import { InMemoryAgentTokenRepository } from '../../ports/agent/in-memory-agent-token.repository';
import { InMemoryPendingActionRepository } from '../../ports/agent/in-memory-pending-action.repository';
import { InMemoryProjectAgentPolicyRepository } from '../../ports/agent/in-memory-project-agent-policy.repository';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { InMemorySystemSettingRepository } from '../../ports/admin/in-memory-system-setting.repository';
import { InMemoryProjectEventPublisher } from '../../ports/events/in-memory-project-event-publisher';
import { InMemoryStreamRegistry } from '../../ports/events/in-memory-stream-registry';
import { InMemoryNotificationRepository } from '../../ports/notification/in-memory-notification.repository';
import { InMemoryGitRepositoryRepository } from '../../ports/project/in-memory-git-repository.repository';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryProjectRepository } from '../../ports/project/in-memory-project.repository';
import { InMemoryClock } from '../../ports/time/in-memory-clock';
import { InMemoryUserRepository } from '../../ports/user/in-memory-user.repository';
import { DEFAULTS } from './agent-read-world';
import { agentWorkWorld } from '../../services/agent-work-world';

const NOW = new Date('2026-12-10T10:00:00Z');
const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440011');
const OTHER_PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440012');
const MISSING_PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440019');
const OWNER = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const EDITOR = UserId.create('550e8400-e29b-41d4-a716-446655440002');
const VIEWER = UserId.create('550e8400-e29b-41d4-a716-446655440003');
const STRANGER = UserId.create('550e8400-e29b-41d4-a716-446655440004');
const ADMIN = UserId.create('550e8400-e29b-41d4-a716-446655440005');
const CLIENT = AgentClientId.create('550e8400-e29b-41d4-a716-446655440021');

/**
 * Builds a user for the name lookups.
 *
 * @param id - The user's id.
 * @param name - The display name.
 * @param isAdmin - Whether the user administers the instance.
 * @returns The user.
 */
function person(id: UserId, name: string, isAdmin = false): User {
  return new User(id, Email.create(`${name.toLowerCase()}@example.com`), name, 'hash', [], null, null, isAdmin);
}

/**
 * Builds the world: one project with an owner, an editor and a viewer, a second project, an approved
 * client, every store in memory.
 *
 * @returns The stores and the dependencies the use cases take.
 */
async function policyWorld() {
  const clock = new InMemoryClock(NOW);
  const projects = new InMemoryProjectRepository();
  const members = new InMemoryProjectMemberRepository();
  const policies = new InMemoryProjectAgentPolicyRepository();
  const gitRepositories = new InMemoryGitRepositoryRepository();
  const systemSettings = new InMemorySystemSettingRepository();
  const settings = new InstanceAgentSettings(systemSettings, DEFAULTS);
  const pendingActions = new InMemoryPendingActionRepository();
  const streams = new InMemoryStreamRegistry();
  const events = new InMemoryProjectEventPublisher();
  const notifications = new InMemoryNotificationRepository();
  const notifyUsers = new NotifyUsersUseCase(notifications, clock);
  const users = new InMemoryUserRepository();
  const auditLogs = new InMemoryAuditLogRepository();
  const grants = new InMemoryAgentGrantRepository();
  const clients = new InMemoryAgentClientRepository();
  const tokens = new InMemoryAgentTokenRepository();
  const { work, openSession, open } = agentWorkWorld({ streams, grants, clock });
  const endAgentGrant = new EndAgentGrant({ grants, clients, tokens, work, events, notifyUsers, auditLogs, clock });
  await projects.save(new Project(PROJECT, ProjectName.create('Book'), null, [], FileNodeId.create('550e8400-e29b-41d4-a716-446655440101')));
  await projects.save(
    new Project(OTHER_PROJECT, ProjectName.create('Articles'), null, [], FileNodeId.create('550e8400-e29b-41d4-a716-446655440102')),
  );
  for (const [id, role] of [[OWNER, 'owner'], [EDITOR, 'editor'], [VIEWER, 'viewer']] as const) {
    await members.addMember(new ProjectMember(PROJECT, id, Role.create(role)));
    await members.addMember(new ProjectMember(OTHER_PROJECT, id, Role.create(role)));
  }
  for (const [id, name, admin] of [[OWNER, 'Olga', false], [EDITOR, 'Eddie', false], [VIEWER, 'Vera', false], [ADMIN, 'Ada', true]] as const) {
    await users.save(person(id, name, admin));
  }
  await clients.save(
    AgentClient.create(
      {
        id: CLIENT,
        clientId: 'writer-agent',
        name: 'Writer',
        ownerUserId: null,
        redirectUris: ['https://agent.example.com/cb'],
        grantTypes: ['authorization_code'],
        secretHash: null,
        state: 'APPROVED',
        createdVia: 'ADMIN',
      },
      new Timestamps(NOW, NOW),
    ),
  );
  const policy: ProjectAgentPolicyDependencies = {
    projects,
    members,
    policies,
    gitRepositories,
    settings,
    pendingActions,
    work,
    events,
    notifyUsers,
    users,
    auditLogs,
    clock,
  };
  const agents: ProjectAgentsDependencies = {
    projects,
    members,
    grants,
    clients,
    users,
    work,
    events,
    endAgentGrant,
    notifyUsers,
    auditLogs,
    clock,
  };
  return { clock, projects, members, policies, gitRepositories, settings, pendingActions, streams, work, openSession, open, events, notifications, users, auditLogs, grants, clients, policy, agents };
}

type PolicyWorld = Awaited<ReturnType<typeof policyWorld>>;

/**
 * Stores an active grant of a user on some projects.
 *
 * @param world - The world.
 * @param userId - The member who connected the agent.
 * @param projectIds - The projects it covers.
 * @param createdAt - When it was granted, for the list order.
 * @returns The grant.
 */
async function connect(world: PolicyWorld, userId: UserId, projectIds: readonly ProjectId[], createdAt = NOW): Promise<AgentGrant> {
  const grant = AgentGrant.create(
    {
      id: AgentGrantId.create(randomUUID()),
      userId,
      agentClientId: CLIENT,
      scopes: ['projects:read', 'files:read'],
      pathPatterns: [],
      allowRequestsFromEditors: false,
      expiresAt: new Date('2027-01-01T00:00:00Z'),
      lastUsedAt: createdAt,
      state: 'ACTIVE',
      pauseReason: null,
      pausedAt: null,
      revokedReason: null,
      quotas: { editsPerDay: 10, openSuggestionsPerProject: 10, suggestionsPerProposal: 10 },
      projects: projectIds.map((projectId) => ({ projectId, removedAt: null, removedReason: null })),
    },
    new Timestamps(createdAt, createdAt),
  );
  await world.grants.save(grant);
  return grant;
}

/**
 * Registers an open stream that records what it is closed with.
 *
 * @param world - The world.
 * @param grant - The stream's grant.
 * @param projectId - The project it watches.
 * @returns The reasons it was closed with.
 */
function openStream(world: PolicyWorld, grant: AgentGrant, projectId: ProjectId): AgentRefusalReason[] {
  const closed: AgentRefusalReason[] = [];
  const entry: AgentStreamEntry = {
    id: randomUUID(),
    grantId: grant.id,
    userId: grant.userId,
    projectId,
    agentClientId: grant.agentClientId,
    credentials: [],
    close: (reason) => closed.push(reason),
  };
  world.streams.tryRegister(entry, 10);
  return closed;
}

/**
 * Connects a git repository to the project.
 *
 * @param world - The world.
 * @param projectId - The project.
 */
async function connectGit(world: PolicyWorld, projectId: ProjectId): Promise<void> {
  await world.gitRepositories.save(
    new GitRepository(
      GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099'),
      projectId,
      GitProvider.create('github'),
      'https://github.com/example/book.git',
      projectId.value,
    ),
  );
}

/**
 * Lists the actions the audit log holds.
 *
 * @param world - The world.
 * @returns Each entry's action.
 */
async function actions(world: PolicyWorld): Promise<string[]> {
  const entries = await world.auditLogs.findAll();
  return entries.map((entry) => entry.action);
}

describe('ListConnectableAgentsUseCase', () => {
  it('names an owner every approved agent, connected or not, and none that waits or is suspended', async () => {
    const world = await policyWorld();
    const states = [['Checker', 'APPROVED'], ['Applicant', 'PENDING'], ['Banned', 'SUSPENDED']] as const;
    for (const [name, state] of states) {
      await world.clients.save(
        AgentClient.create(
          {
            id: AgentClientId.create(randomUUID()), clientId: `${name.toLowerCase()}-agent`, name, ownerUserId: null, redirectUris: ['https://agent.example.com/cb'],
            grantTypes: ['authorization_code'], secretHash: null, state, createdVia: 'ADMIN',
          },
          new Timestamps(NOW, NOW),
        ),
      );
    }
    const result = await new ListConnectableAgentsUseCase(world).execute(OWNER, PROJECT);
    if (!result.success) throw result.error;
    expect(result.value.map(({ name }) => name)).toEqual(['Checker', 'Writer']);
    expect(result.value[1]?.id.equals(CLIENT)).toBe(true);
  });

  it('refuses everyone but an owner and answers a missing project as not found', async () => {
    const list = new ListConnectableAgentsUseCase(await policyWorld());
    for (const actor of [EDITOR, VIEWER, STRANGER]) {
      const refused = await list.execute(actor, PROJECT);
      expect(refused.success ? null : refused.error).toBeInstanceOf(PermissionDeniedError);
    }
    const missing = await list.execute(OWNER, MISSING_PROJECT);
    expect(missing.success ? null : missing.error).toBeInstanceOf(ProjectNotFoundError);
  });
});

describe('GetAgentPolicyUseCase', () => {
  it('shows every member the default, disabled policy until an owner chooses one', async () => {
    const world = await policyWorld();
    const result = await new GetAgentPolicyUseCase(world.policy).execute(VIEWER, PROJECT);
    if (!result.success) throw result.error;
    expect(result.value.policy.mode).toBe('DISABLED');
    expect(result.value.policy.deletionThresholdPercent).toBe(DEFAULTS.deletionThresholdPercent);
    expect(result.value.gitConnected).toBe(false);
  });

  it('reports the git link', async () => {
    const world = await policyWorld();
    await connectGit(world, PROJECT);
    const result = await new GetAgentPolicyUseCase(world.policy).execute(EDITOR, PROJECT);
    expect(result.success && result.value.gitConnected).toBe(true);
  });

  it('refuses a non-member and answers a missing project as not found', async () => {
    const world = await policyWorld();
    const get = new GetAgentPolicyUseCase(world.policy);
    const stranger = await get.execute(STRANGER, PROJECT);
    expect(stranger.success ? null : stranger.error).toBeInstanceOf(PermissionDeniedError);
    const missing = await get.execute(OWNER, MISSING_PROJECT);
    expect(missing.success ? null : missing.error).toBeInstanceOf(ProjectNotFoundError);
  });
});

describe('UpdateAgentPolicyUseCase', () => {
  it('lets an owner change the policy, audits it, announces it and tells every other member', async () => {
    const world = await policyWorld();
    const result = await new UpdateAgentPolicyUseCase(world.policy).execute({
      actorId: OWNER,
      projectId: PROJECT,
      change: { mode: 'SUGGEST_ONLY', allowNewFiles: false },
    });
    if (!result.success) throw result.error;
    expect(result.value.policy).toMatchObject({ mode: 'SUGGEST_ONLY', allowNewFiles: false });
    expect(await world.policies.findByProject(PROJECT)).toMatchObject({ mode: 'SUGGEST_ONLY' });
    expect(await actions(world)).toContain(AUDIT_AGENT_POLICY_CHANGED);
    expect(world.events.published).toEqual([{ projectId: PROJECT.value, event: { type: 'agent-policy-changed' } }]);
    expect(await world.notifications.countUnread(EDITOR)).toBe(1);
    expect(await world.notifications.countUnread(VIEWER)).toBe(1);
    expect(await world.notifications.countUnread(OWNER)).toBe(0);
    const [notice] = await world.notifications.listForUser(EDITOR, { unreadOnly: false, limit: 5 });
    expect(notice?.text).toBe('Olga changed the agent policy of Book: agents may only suggest.');
  });

  it.each([
    ['an editor', EDITOR, 'insufficient_role'],
    ['a viewer', VIEWER, 'insufficient_role'],
    ['a non-member', STRANGER, 'not_a_project_member'],
  ])('refuses %s and records the refusal', async (_who, actorId, reason) => {
    const world = await policyWorld();
    const result = await new UpdateAgentPolicyUseCase(world.policy).execute({ actorId, projectId: PROJECT, change: { mode: 'ALLOWED' } });
    expect(result.success ? null : result.error).toBeInstanceOf(PermissionDeniedError);
    expect(await world.policies.findByProject(PROJECT)).toBeNull();
    const [denial] = await world.auditLogs.findAll();
    expect(denial?.action).toBe(AUDIT_AUTHZ_DENIED);
    expect(denial?.metadata.reason).toBe(reason);
  });

  it('answers a missing project as not found', async () => {
    const world = await policyWorld();
    const result = await new UpdateAgentPolicyUseCase(world.policy).execute({
      actorId: OWNER,
      projectId: MISSING_PROJECT,
      change: { mode: 'ALLOWED' },
    });
    expect(result.success ? null : result.error).toBeInstanceOf(ProjectNotFoundError);
  });

  it.each([
    ['direct edits', { mode: 'ALLOWED', allowDirectEdits: true }],
    ['deletes and moves without approval', { mode: 'ALLOWED', deleteMove: 'WITHOUT_APPROVAL' }],
  ])('refuses %s without a git repository and allows them with one', async (_choice, change) => {
    const world = await policyWorld();
    const update = new UpdateAgentPolicyUseCase(world.policy);
    const refused = await update.execute({ actorId: OWNER, projectId: PROJECT, change });
    expect(refused.success ? null : refused.error).toBeInstanceOf(AgentPolicyNeedsGitError);
    expect(await world.policies.findByProject(PROJECT)).toBeNull();
    await connectGit(world, PROJECT);
    const allowed = await update.execute({ actorId: OWNER, projectId: PROJECT, change });
    expect(allowed.success).toBe(true);
  });

  it('throws on a value out of range, storing nothing', async () => {
    const world = await policyWorld();
    await expect(
      new UpdateAgentPolicyUseCase(world.policy).execute({ actorId: OWNER, projectId: PROJECT, change: { deletionThresholdPercent: 0 } }),
    ).rejects.toThrow(ValidationError);
    expect(await world.policies.findByProject(PROJECT)).toBeNull();
  });

  it('switching to disabled closes the project’s agent streams and cancels its waiting actions, keeping grants', async () => {
    const world = await policyWorld();
    const update = new UpdateAgentPolicyUseCase(world.policy);
    await update.execute({ actorId: OWNER, projectId: PROJECT, change: { mode: 'ALLOWED' } });
    const grant = await connect(world, EDITOR, [PROJECT, OTHER_PROJECT]);
    const here = openStream(world, grant, PROJECT);
    const elsewhere = openStream(world, grant, OTHER_PROJECT);
    const action = PendingAction.create({
      id: PendingActionId.create(randomUUID()),
      projectId: PROJECT,
      grantId: grant.id,
      requestedById: null,
      kind: 'DELETE',
      payload: { fileNodeId: '550e8400-e29b-41d4-a716-446655440061' },
      effects: ['Deletes docs/a.adoc'],
      state: 'PENDING',
      decidedById: null,
      decidedAt: null,
      failureReason: null,
      expiresAt: new Date('2026-12-11T10:00:00Z'),
      createdAt: NOW,
    });
    await world.pendingActions.save(action);

    const result = await update.execute({ actorId: OWNER, projectId: PROJECT, change: { mode: 'DISABLED' } });

    expect(result.success).toBe(true);
    expect(here).toEqual(['project_policy']);
    expect(elsewhere).toEqual([]);
    const cancelled = await world.pendingActions.findById(PROJECT, action.id);
    expect(cancelled?.state).toBe('CANCELLED');
    expect(world.events.published).toContainEqual({
      projectId: PROJECT.value,
      event: { type: 'pending-action-changed', pendingActionId: action.id.value, state: 'CANCELLED', grantId: grant.id.value },
    });
    expect(await actions(world)).toContain(AUDIT_AGENT_PENDING_ACTION_CANCELLED);
    const kept = await world.grants.findById(grant.id);
    expect(kept?.state).toBe('ACTIVE');
  });
});

describe('ListProjectAgentsUseCase', () => {
  it('shows every member every connected agent, with actions only on their own unless owner', async () => {
    const world = await policyWorld();
    const editors = await connect(world, EDITOR, [PROJECT], new Date('2026-12-01T10:00:00Z'));
    const viewers = await connect(world, VIEWER, [PROJECT], new Date('2026-12-02T10:00:00Z'));
    await connect(world, VIEWER, [OTHER_PROJECT]);
    const list = new ListProjectAgentsUseCase(world.agents);
    const input = { projectId: PROJECT, query: '', state: null, after: null, limit: 50 };

    const asEditor = await list.execute({ ...input, actorId: EDITOR });
    if (!asEditor.success) throw asEditor.error;
    expect(asEditor.value.items.map((row) => [row.grant.id.value, row.userName, row.own, row.allowedActions])).toEqual([
      [viewers.id.value, 'Vera', false, []],
      [editors.id.value, 'Eddie', true, ['disconnect']],
    ]);

    const asOwner = await list.execute({ ...input, actorId: OWNER });
    if (!asOwner.success) throw asOwner.error;
    expect(asOwner.value.items.every((row) => row.allowedActions.includes('disconnect'))).toBe(true);
  });

  it('searches by agent or member name, filters by state and pages', async () => {
    const world = await policyWorld();
    const first = await connect(world, EDITOR, [PROJECT], new Date('2026-12-01T10:00:00Z'));
    const second = await connect(world, VIEWER, [PROJECT], new Date('2026-12-02T10:00:00Z'));
    await world.grants.save(first.pause('USER', NOW));
    const list = new ListProjectAgentsUseCase(world.agents);
    const input = { actorId: OWNER, projectId: PROJECT, query: '', state: null, after: null, limit: 50 };
    const byName = await list.execute({ ...input, query: 'vera' });
    expect(byName.success && byName.value.items.map((row) => row.grant.id.value)).toEqual([second.id.value]);
    const byAgent = await list.execute({ ...input, query: 'WRITER' });
    expect(byAgent.success && byAgent.value.total).toBe(2);
    const paused = await list.execute({ ...input, state: 'PAUSED' });
    expect(paused.success && paused.value.items.map((row) => row.grant.id.value)).toEqual([first.id.value]);
    const page = await list.execute({ ...input, limit: 1 });
    if (!page.success) throw page.error;
    expect(page.value.total).toBe(2);
    expect(page.value.items.map((row) => row.grant.id.value)).toEqual([second.id.value]);
    const rest = await list.execute({ ...input, limit: 1, after: page.value.next });
    expect(rest.success && rest.value.items.map((row) => row.grant.id.value)).toEqual([first.id.value]);
    expect(rest.success && rest.value.next).toBeNull();
  });

  it('continues after an agent that left the list since the previous page, repeating none', async () => {
    const world = await policyWorld();
    const oldest = await connect(world, EDITOR, [PROJECT], new Date('2026-12-01T10:00:00Z'));
    const middle = await connect(world, VIEWER, [PROJECT], new Date('2026-12-02T10:00:00Z'));
    const newest = await connect(world, EDITOR, [PROJECT], new Date('2026-12-03T10:00:00Z'));
    const list = new ListProjectAgentsUseCase(world.agents);
    const input = { actorId: OWNER, projectId: PROJECT, query: '', state: 'ACTIVE' as const, after: null, limit: 2 };
    const page = await list.execute(input);
    if (!page.success) throw page.error;
    expect(page.value.items.map((row) => row.grant.id.value)).toEqual([newest.id.value, middle.id.value]);

    await world.grants.save(middle.pause('USER', NOW));
    const rest = await list.execute({ ...input, after: page.value.next });

    expect(rest.success && rest.value.items.map((row) => row.grant.id.value)).toEqual([oldest.id.value]);
    expect(rest.success && rest.value.next).toBeNull();
  });

  it('refuses a non-member and answers a missing project as not found', async () => {
    const world = await policyWorld();
    const list = new ListProjectAgentsUseCase(world.agents);
    const input = { projectId: PROJECT, query: '', state: null, after: null, limit: 50 };
    const stranger = await list.execute({ ...input, actorId: STRANGER });
    expect(stranger.success ? null : stranger.error).toBeInstanceOf(PermissionDeniedError);
    const missing = await list.execute({ ...input, actorId: OWNER, projectId: MISSING_PROJECT });
    expect(missing.success ? null : missing.error).toBeInstanceOf(ProjectNotFoundError);
  });
});

describe('DisconnectAgentFromProjectUseCase', () => {
  it('lets an owner disconnect someone’s agent from the project only, closing its streams there and telling them', async () => {
    const world = await policyWorld();
    const grant = await connect(world, EDITOR, [PROJECT, OTHER_PROJECT]);
    const here = openStream(world, grant, PROJECT);
    const elsewhere = openStream(world, grant, OTHER_PROJECT);
    const result = await new DisconnectAgentFromProjectUseCase(world.agents).execute({
      actorId: OWNER,
      projectId: PROJECT,
      grantId: grant.id,
    });
    if (!result.success) throw result.error;
    expect(result.value.coversProject(PROJECT)).toBe(false);
    expect(result.value.coversProject(OTHER_PROJECT)).toBe(true);
    expect(result.value.projects.find((row) => row.projectId.equals(PROJECT))?.removedReason).toBe('OWNER_DISCONNECTED');
    expect(here).toEqual(['role']);
    expect(elsewhere).toEqual([]);
    expect(await actions(world)).toContain(AUDIT_AGENT_DISCONNECTED_BY_OWNER);
    const [notice] = await world.notifications.listForUser(EDITOR, { unreadOnly: true, limit: 5 });
    expect(notice?.text).toBe('Olga disconnected Writer from Book.');
    expect(world.events.published).toEqual([{ projectId: PROJECT.value, event: { type: 'agents-changed' } }]);
  });

  it('lets the grant’s user take the project away, without a notice', async () => {
    const world = await policyWorld();
    const grant = await connect(world, VIEWER, [PROJECT, OTHER_PROJECT]);
    const result = await new DisconnectAgentFromProjectUseCase(world.agents).execute({
      actorId: VIEWER,
      projectId: PROJECT,
      grantId: grant.id,
    });
    if (!result.success) throw result.error;
    expect(result.value.projects.find((row) => row.projectId.equals(PROJECT))?.removedReason).toBe('USER_REMOVED');
    expect(await actions(world)).toContain(AUDIT_AGENT_ACCESS_CHANGED);
    expect(await world.notifications.countUnread(VIEWER)).toBe(0);
  });

  it('revokes a grant left with no project', async () => {
    const world = await policyWorld();
    const grant = await connect(world, EDITOR, [PROJECT]);
    const streams = openStream(world, grant, PROJECT);
    const result = await new DisconnectAgentFromProjectUseCase(world.agents).execute({
      actorId: OWNER,
      projectId: PROJECT,
      grantId: grant.id,
    });
    expect(result.success && result.value.state).toBe('REVOKED');
    expect(streams).toEqual(['role']);
  });

  it('refuses a member disconnecting someone else’s agent', async () => {
    const world = await policyWorld();
    const grant = await connect(world, VIEWER, [PROJECT]);
    const result = await new DisconnectAgentFromProjectUseCase(world.agents).execute({
      actorId: EDITOR,
      projectId: PROJECT,
      grantId: grant.id,
    });
    expect(result.success ? null : result.error).toBeInstanceOf(PermissionDeniedError);
    const untouched = await world.grants.findById(grant.id);
    expect(untouched?.coversProject(PROJECT)).toBe(true);
  });

  it('answers not found for a grant not connected to the project, and for a missing project', async () => {
    const world = await policyWorld();
    const grant = await connect(world, EDITOR, [OTHER_PROJECT]);
    const disconnect = new DisconnectAgentFromProjectUseCase(world.agents);
    const notHere = await disconnect.execute({ actorId: OWNER, projectId: PROJECT, grantId: grant.id });
    expect(notHere.success ? null : notHere.error).toBeInstanceOf(AgentGrantNotFoundError);
    const unknown = await disconnect.execute({ actorId: OWNER, projectId: PROJECT, grantId: AgentGrantId.create(randomUUID()) });
    expect(unknown.success ? null : unknown.error).toBeInstanceOf(AgentGrantNotFoundError);
    const missing = await disconnect.execute({ actorId: OWNER, projectId: MISSING_PROJECT, grantId: grant.id });
    expect(missing.success ? null : missing.error).toBeInstanceOf(ProjectNotFoundError);
    const stranger = await disconnect.execute({ actorId: STRANGER, projectId: OTHER_PROJECT, grantId: grant.id });
    expect(stranger.success ? null : stranger.error).toBeInstanceOf(PermissionDeniedError);
  });
});

/**
 * Builds the settings use cases.
 *
 * @param world - The world.
 * @returns The read and the update.
 */
function settingsUseCases(world: PolicyWorld) {
  const dependencies = { settings: world.settings, users: world.users, work: world.work, auditLogs: world.auditLogs };
  return { get: new GetInstanceAgentSettingsUseCase(dependencies), update: new UpdateInstanceAgentSettingsUseCase(dependencies) };
}

describe('the instance agent settings', () => {
  it('shows an administrator the mode (off by default), self-registration and the limits', async () => {
    const world = await policyWorld();
    const result = await settingsUseCases(world).get.execute(ADMIN);
    expect(result.success && result.value).toEqual({ mode: 'off', clientSelfRegistration: false, defaults: DEFAULTS });
  });

  it('lets an administrator change them, audited', async () => {
    const world = await policyWorld();
    const { update } = settingsUseCases(world);
    const result = await update.execute(ADMIN, { mode: 'approval_required', clientSelfRegistration: true, defaults: { editsPerDay: 50 } });
    expect(result.success && result.value).toMatchObject({
      mode: 'approval_required',
      clientSelfRegistration: true,
      defaults: { ...DEFAULTS, editsPerDay: 50 },
    });
    const [entry] = await world.auditLogs.findAll();
    expect(entry?.action).toBe(AUDIT_AGENT_INSTANCE_SETTING_CHANGED);
    expect(entry?.metadata).toMatchObject({ mode: { from: 'off', to: 'approval_required' }, defaults: { editsPerDay: 50 } });
  });

  it('turning agents off closes every agent stream', async () => {
    const world = await policyWorld();
    const { update } = settingsUseCases(world);
    await update.execute(ADMIN, { mode: 'on' });
    const grant = await connect(world, EDITOR, [PROJECT, OTHER_PROJECT]);
    const first = openStream(world, grant, PROJECT);
    const second = openStream(world, grant, OTHER_PROJECT);
    await update.execute(ADMIN, { mode: 'off' });
    expect([first, second]).toEqual([['instance_setting'], ['instance_setting']]);
  });

  it('stores nothing when a limit is out of range', async () => {
    const world = await policyWorld();
    const { update } = settingsUseCases(world);
    await expect(update.execute(ADMIN, { mode: 'on', defaults: { deletionThresholdPercent: 101 } })).rejects.toThrow(ValidationError);
    expect(await world.settings.mode()).toBe('off');
  });

  it('refuses anyone but an administrator, recording it', async () => {
    const world = await policyWorld();
    const { get, update } = settingsUseCases(world);
    const read = await get.execute(OWNER);
    expect(read.success ? null : read.error).toBeInstanceOf(PermissionDeniedError);
    const changed = await update.execute(OWNER, { mode: 'on' });
    expect(changed.success ? null : changed.error).toBeInstanceOf(PermissionDeniedError);
    expect(await world.settings.mode()).toBe('off');
    expect(await actions(world)).toEqual([AUDIT_AUTHZ_DENIED, AUDIT_AUTHZ_DENIED]);
  });
});

/**
 * Builds the fallback.
 *
 * @param world - The world.
 * @returns The service.
 */
function fallback(world: PolicyWorld): AgentPolicyGitFallback {
  return new AgentPolicyGitFallback({
    policies: world.policies,
    grants: world.grants,
    projects: world.projects,
    events: world.events,
    notifyUsers: new NotifyUsersUseCase(world.notifications, world.clock),
    clock: world.clock,
  });
}

describe('two owners changing the policy at once', () => {
  it('keeps agents off when one turns them off while the other changes another choice', async () => {
    const world = await policyWorld();
    await world.policies.save(ProjectAgentPolicy.defaultFor(PROJECT, DEFAULTS).change({ mode: 'ALLOWED' }, { gitConnected: false, by: OWNER, at: NOW }));
    const update = new UpdateAgentPolicyUseCase(world.policy);

    await Promise.all([
      update.execute({ actorId: OWNER, projectId: PROJECT, change: { mode: 'DISABLED' } }),
      update.execute({ actorId: OWNER, projectId: PROJECT, change: { allowNewFiles: false } }),
    ]);

    expect(await world.policies.findByProject(PROJECT)).toMatchObject({ mode: 'DISABLED', allowNewFiles: false });
  });
});

describe('AgentPolicyGitFallback', () => {
  it('stores the reviewed equivalents, announces them and tells the members with agents', async () => {
    const world = await policyWorld();
    await world.policies.save(
      ProjectAgentPolicy.defaultFor(PROJECT, DEFAULTS).change(
        { mode: 'ALLOWED', allowDirectEdits: true, deleteMove: 'WITHOUT_APPROVAL' },
        { gitConnected: true, by: OWNER, at: NOW },
      ),
    );
    await connect(world, EDITOR, [PROJECT]);
    await connect(world, EDITOR, [PROJECT]);

    expect(await fallback(world).afterDisconnect(PROJECT)).toBe(true);

    expect(await world.policies.findByProject(PROJECT)).toMatchObject({ mode: 'ALLOWED', allowDirectEdits: false, deleteMove: 'WITH_APPROVAL' });
    expect(world.events.published).toEqual([{ projectId: PROJECT.value, event: { type: 'agent-policy-changed' } }]);
    expect(await world.notifications.countUnread(EDITOR)).toBe(1);
    expect(await world.notifications.countUnread(VIEWER)).toBe(0);
  });

  it('changes nothing and tells no one when no review-free choice was on', async () => {
    const world = await policyWorld();
    await world.policies.save(
      ProjectAgentPolicy.defaultFor(PROJECT, DEFAULTS).change({ mode: 'SUGGEST_ONLY' }, { gitConnected: false, by: OWNER, at: NOW }),
    );
    await connect(world, EDITOR, [PROJECT]);
    const service = fallback(world);
    expect(await service.afterDisconnect(PROJECT)).toBe(false);
    expect(await service.afterDisconnect(OTHER_PROJECT)).toBe(false);
    expect(world.events.published).toEqual([]);
    expect(await world.notifications.countUnread(EDITOR)).toBe(0);
  });
});
