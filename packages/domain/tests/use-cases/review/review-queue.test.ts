import { randomUUID } from 'node:crypto';
import {
  AgentClient,
  AgentClientId,
  AgentGrant,
  AgentGrantId,
  CountReviewQueueUseCase,
  Email,
  FileNodeId,
  GetReviewQueueUseCase,
  PendingAction,
  PendingActionId,
  PermissionDeniedError,
  Project,
  ProjectId,
  ProjectMember,
  ProjectName,
  ProjectNotFoundError,
  Role,
  Timestamps,
  User,
  UserId,
} from '../../../src';
import type { ReviewQueueDependencies } from '../../../src';
import type { JsonObject } from '../../../src/types/json';
import { InMemoryAgentClientRepository } from '../../ports/agent/in-memory-agent-client.repository';
import { InMemoryAgentGrantRepository } from '../../ports/agent/in-memory-agent-grant.repository';
import { InMemoryPendingActionRepository } from '../../ports/agent/in-memory-pending-action.repository';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryProjectRepository } from '../../ports/project/in-memory-project.repository';
import { InMemoryUserRepository } from '../../ports/user/in-memory-user.repository';

const NOW = new Date('2026-12-10T10:00:00Z');
const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440011');
const OTHER_PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440012');
const MISSING_PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440019');
const EDITOR = UserId.create('550e8400-e29b-41d4-a716-446655440002');
const VIEWER = UserId.create('550e8400-e29b-41d4-a716-446655440003');
const STRANGER = UserId.create('550e8400-e29b-41d4-a716-446655440004');
const CLIENT = AgentClientId.create('550e8400-e29b-41d4-a716-446655440021');
const FILE = FileNodeId.create('550e8400-e29b-41d4-a716-446655440031');
const OTHER_FILE = FileNodeId.create('550e8400-e29b-41d4-a716-446655440032');

/**
 * Builds a project with an editor and a viewer, an approved client named Writer, a grant for the
 * editor, and every store in memory.
 *
 * @returns The stores, the grant and the dependencies the use cases take.
 */
async function queueWorld() {
  const projects = new InMemoryProjectRepository();
  const members = new InMemoryProjectMemberRepository();
  const users = new InMemoryUserRepository();
  const grants = new InMemoryAgentGrantRepository();
  const clients = new InMemoryAgentClientRepository();
  const pendingActions = new InMemoryPendingActionRepository();
  await projects.save(new Project(PROJECT, ProjectName.create('Book'), null, [], FileNodeId.create(randomUUID())));
  await projects.save(new Project(OTHER_PROJECT, ProjectName.create('Articles'), null, [], FileNodeId.create(randomUUID())));
  for (const [id, role, name] of [[EDITOR, 'editor', 'Eddie'], [VIEWER, 'viewer', 'Vera']] as const) {
    await members.addMember(new ProjectMember(PROJECT, id, Role.create(role)));
    await users.save(new User(id, Email.create(`${name.toLowerCase()}@example.com`), name, 'hash', [], null, null, false));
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
  const grant = AgentGrant.create(
    {
      id: AgentGrantId.create(randomUUID()),
      userId: EDITOR,
      agentClientId: CLIENT,
      scopes: ['projects:read', 'files:read', 'files:delete'],
      pathPatterns: [],
      allowRequestsFromEditors: false,
      expiresAt: new Date('2027-01-01T00:00:00Z'),
      lastUsedAt: NOW,
      state: 'ACTIVE',
      pauseReason: null,
      revokedReason: null,
      quotas: { editsPerDay: 10, openSuggestionsPerProject: 10, suggestionsPerProposal: 10 },
      projects: [{ projectId: PROJECT, removedAt: null, removedReason: null }],
    },
    new Timestamps(NOW, NOW),
  );
  await grants.save(grant);
  const dependencies: ReviewQueueDependencies = { projects, members, pendingActions, grants, clients, users };
  return { pendingActions, grant, dependencies };
}

type QueueWorld = Awaited<ReturnType<typeof queueWorld>>;

/**
 * Stores a pending action.
 *
 * @param world - The world.
 * @param overrides - The fields that differ from an undecided delete of the first file in the project.
 * @param overrides.projectId - The project the action changes.
 * @param overrides.grantId - The grant that asked.
 * @param overrides.payload - The request the action replays.
 * @param overrides.minutes - Minutes after the base time it was requested, for the order.
 * @returns The action.
 */
async function pending(
  world: QueueWorld,
  overrides: { projectId?: ProjectId; grantId?: AgentGrantId; payload?: JsonObject; minutes?: number } = {},
): Promise<PendingAction> {
  const createdAt = new Date(NOW.getTime() + (overrides.minutes ?? 0) * 60_000);
  const action = PendingAction.create({
    id: PendingActionId.create(randomUUID()),
    projectId: overrides.projectId ?? PROJECT,
    grantId: overrides.grantId ?? world.grant.id,
    requestedById: null,
    kind: 'DELETE',
    payload: overrides.payload ?? { fileNodeId: FILE.value },
    effects: ['Deletes install.adoc'],
    state: 'PENDING',
    decidedById: null,
    decidedAt: null,
    failureReason: null,
    expiresAt: new Date(createdAt.getTime() + 86_400_000),
    createdAt,
  });
  await world.pendingActions.save(action);
  return action;
}

describe('GetReviewQueueUseCase', () => {
  it('shows any member the undecided pending actions, oldest first, with the agent and the member it acts for', async () => {
    const world = await queueWorld();
    const first = await pending(world);
    const second = await pending(world, { minutes: 1, payload: { fileNodeIds: [OTHER_FILE.value] } });
    await pending(world, { projectId: OTHER_PROJECT });

    const result = await new GetReviewQueueUseCase(world.dependencies).execute({
      actorId: VIEWER,
      projectId: PROJECT,
      grantId: null,
      fileNodeId: null,
      after: null,
      limit: 50,
    });

    if (!result.success) throw result.error;
    expect(result.value.total).toBe(2);
    expect(result.value.next).toBeNull();
    expect(result.value.items.map((item) => [item.kind, item.action.id.value, item.agentName, item.userName])).toEqual([
      ['pending-action', first.id.value, 'Writer', 'Eddie'],
      ['pending-action', second.id.value, 'Writer', 'Eddie'],
    ]);
  });

  it('filters by agent and by the file an action names, and pages', async () => {
    const world = await queueWorld();
    const first = await pending(world);
    const second = await pending(world, { minutes: 1, payload: { fileNodeIds: [OTHER_FILE.value, FILE.value] } });
    await pending(world, { minutes: 2, payload: { fileNodeId: OTHER_FILE.value } });
    const queue = new GetReviewQueueUseCase(world.dependencies);
    const input = { actorId: EDITOR, projectId: PROJECT, grantId: null, fileNodeId: null, after: null, limit: 50 };

    const byFile = await queue.execute({ ...input, fileNodeId: FILE });
    const byOtherAgent = await queue.execute({ ...input, grantId: AgentGrantId.create(randomUUID()) });
    const page = await queue.execute({ ...input, fileNodeId: FILE, limit: 1 });
    if (!page.success) throw page.error;
    const rest = await queue.execute({ ...input, fileNodeId: FILE, limit: 1, after: page.value.next });

    expect(byFile.success && byFile.value.items.map((item) => item.action.id.value)).toEqual([first.id.value, second.id.value]);
    expect(byOtherAgent.success && byOtherAgent.value.total).toBe(0);
    expect(page.value).toMatchObject({ total: 2, next: first.id.value });
    expect(rest.success && rest.value.items.map((item) => item.action.id.value)).toEqual([second.id.value]);
    expect(rest.success && rest.value.next).toBeNull();
  });

  it('refuses a non-member and answers a missing project as not found', async () => {
    const world = await queueWorld();
    const queue = new GetReviewQueueUseCase(world.dependencies);
    const input = { projectId: PROJECT, grantId: null, fileNodeId: null, after: null, limit: 50 };

    const stranger = await queue.execute({ ...input, actorId: STRANGER });
    const missing = await queue.execute({ ...input, actorId: EDITOR, projectId: MISSING_PROJECT });

    expect(stranger.success ? null : stranger.error).toBeInstanceOf(PermissionDeniedError);
    expect(missing.success ? null : missing.error).toBeInstanceOf(ProjectNotFoundError);
  });
});

describe('CountReviewQueueUseCase', () => {
  it('counts what the queue lists, zero when nothing waits', async () => {
    const world = await queueWorld();
    const count = new CountReviewQueueUseCase(world.dependencies);

    expect(await count.execute({ actorId: VIEWER, projectId: PROJECT })).toEqual({ success: true, value: { suggestions: 0, pendingActions: 0, total: 0 } });
    await pending(world);
    await pending(world, { minutes: 1 });
    await pending(world, { projectId: OTHER_PROJECT });

    expect(await count.execute({ actorId: VIEWER, projectId: PROJECT })).toEqual({ success: true, value: { suggestions: 0, pendingActions: 2, total: 2 } });
  });

  it('refuses a non-member and answers a missing project as not found', async () => {
    const world = await queueWorld();
    const count = new CountReviewQueueUseCase(world.dependencies);

    const stranger = await count.execute({ actorId: STRANGER, projectId: PROJECT });
    const missing = await count.execute({ actorId: EDITOR, projectId: MISSING_PROJECT });

    expect(stranger.success ? null : stranger.error).toBeInstanceOf(PermissionDeniedError);
    expect(missing.success ? null : missing.error).toBeInstanceOf(ProjectNotFoundError);
  });
});
