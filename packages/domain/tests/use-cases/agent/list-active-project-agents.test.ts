import { randomUUID } from 'node:crypto';
import {
  AGENT_ACTIVITY_WINDOW_MS,
  AgentChangeMarker,
  AgentChangeMarkerId,
  AgentClient,
  AgentClientId,
  AgentEditSession,
  AgentEditSessionId,
  AgentGrant,
  AgentGrantId,
  DocumentId,
  Email,
  FileNode,
  FileNodeId,
  FileNodeType,
  FilePath,
  ListActiveProjectAgentsUseCase,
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
  SummarizeProjectAgentsForMembersUseCase,
  SummarizeProjectAgentsUseCase,
  Timestamps,
  User,
  UserId,
} from '../../../src';
import type { AgentStreamEntry, ListActiveProjectAgentsDependencies } from '../../../src';
import { InMemoryAgentChangeMarkerRepository } from '../../ports/agent/in-memory-agent-change-marker.repository';
import { InMemoryAgentClientRepository } from '../../ports/agent/in-memory-agent-client.repository';
import { InMemoryAgentEditSessionRepository } from '../../ports/agent/in-memory-agent-edit-session.repository';
import { InMemoryAgentGrantRepository } from '../../ports/agent/in-memory-agent-grant.repository';
import { InMemoryPendingActionRepository } from '../../ports/agent/in-memory-pending-action.repository';
import { InMemoryProjectAgentPolicyRepository } from '../../ports/agent/in-memory-project-agent-policy.repository';
import { InMemoryStreamRegistry } from '../../ports/events/in-memory-stream-registry';
import { InMemoryFileNodeRepository } from '../../ports/file-tree/in-memory-file-node.repository';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryProjectRepository } from '../../ports/project/in-memory-project.repository';
import { InMemoryReviewCommentRepository } from '../../ports/review/in-memory-review-comment.repository';
import { InMemoryCollaborativeDocumentService } from '../../ports/storage/in-memory-collaborative-document-service';
import { InMemoryClock } from '../../ports/time/in-memory-clock';
import { InMemoryUserRepository } from '../../ports/user/in-memory-user.repository';
import { makeSuggestion } from '../review/suggestion-factory';
import { DEFAULTS } from './agent-read-world';

const NOW = new Date('2026-12-10T10:00:00Z');
const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440011');
const OTHER_PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440012');
const MISSING_PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440019');
const OWNER = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const EDITOR = UserId.create('550e8400-e29b-41d4-a716-446655440002');
const VIEWER = UserId.create('550e8400-e29b-41d4-a716-446655440003');
const STRANGER = UserId.create('550e8400-e29b-41d4-a716-446655440004');
const CLIENT = AgentClientId.create('550e8400-e29b-41d4-a716-446655440021');
const ROOT = FileNodeId.create('550e8400-e29b-41d4-a716-446655440101');
const INSTALL = FileNodeId.create('550e8400-e29b-41d4-a716-446655440102');
const GUIDE = FileNodeId.create('550e8400-e29b-41d4-a716-446655440103');
const ELSEWHERE = FileNodeId.create('550e8400-e29b-41d4-a716-446655440104');

/**
 * Builds one project with an owner, an editor and a viewer, a second project, an approved client
 * named Writer, two files, and every store in memory.
 *
 * @returns The stores and the dependencies the use cases take.
 */
async function activeWorld() {
  const clock = new InMemoryClock(NOW);
  const projects = new InMemoryProjectRepository();
  const members = new InMemoryProjectMemberRepository();
  const users = new InMemoryUserRepository();
  const grants = new InMemoryAgentGrantRepository();
  const clients = new InMemoryAgentClientRepository();
  const policies = new InMemoryProjectAgentPolicyRepository();
  const pendingActions = new InMemoryPendingActionRepository();
  const fileNodes = new InMemoryFileNodeRepository();
  const streams = new InMemoryStreamRegistry();
  const collaboration = new InMemoryCollaborativeDocumentService(clock);
  const reviews = new InMemoryReviewCommentRepository();
  const sessions = new InMemoryAgentEditSessionRepository(grants);
  const markers = new InMemoryAgentChangeMarkerRepository(() => PROJECT);
  await projects.save(new Project(PROJECT, ProjectName.create('Book'), null, [], ROOT));
  await projects.save(new Project(OTHER_PROJECT, ProjectName.create('Articles'), null, [], FileNodeId.create(randomUUID())));
  for (const [id, role, name] of [[OWNER, 'owner', 'Olga'], [EDITOR, 'editor', 'Eddie'], [VIEWER, 'viewer', 'Vera']] as const) {
    await members.addMember(new ProjectMember(PROJECT, id, Role.create(role)));
    await users.save(new User(id, Email.create(`${name.toLowerCase()}@example.com`), name, 'hash', [], null, null, false));
  }
  await fileNodes.save(new FileNode(ROOT, PROJECT, null, 'root', FileNodeType.create('folder'), FilePath.create('/')));
  await fileNodes.save(new FileNode(INSTALL, PROJECT, ROOT, 'install.adoc', FileNodeType.create('file'), FilePath.create('/install.adoc')));
  await fileNodes.save(new FileNode(GUIDE, PROJECT, ROOT, 'guide.adoc', FileNodeType.create('file'), FilePath.create('/docs/guide.adoc')));
  await fileNodes.save(
    new FileNode(ELSEWHERE, OTHER_PROJECT, FileNodeId.create('550e8400-e29b-41d4-a716-446655440105'), 'secret.adoc', FileNodeType.create('file'), FilePath.create('/secret.adoc')),
  );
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
  const dependencies: ListActiveProjectAgentsDependencies = {
    projects,
    members,
    grants,
    clients,
    users,
    policies,
    collaboration,
    streams,
    pendingActions,
    reviews,
    sessions,
    markers,
    clock,
    fileNodes,
  };
  return { clock, reviews, sessions, markers, members, grants, clients, policies, pendingActions, streams, collaboration, dependencies };
}

type ActiveWorld = Awaited<ReturnType<typeof activeWorld>>;

/**
 * Stores an active grant of a user on some projects.
 *
 * @param world - The world.
 * @param userId - The member who connected the agent.
 * @param projectIds - The projects it covers.
 * @returns The grant.
 */
async function connect(world: ActiveWorld, userId: UserId, projectIds: readonly ProjectId[] = [PROJECT]): Promise<AgentGrant> {
  const grant = AgentGrant.create(
    {
      id: AgentGrantId.create(randomUUID()),
      userId,
      agentClientId: CLIENT,
      scopes: ['projects:read', 'files:read'],
      pathPatterns: [],
      allowRequestsFromEditors: false,
      expiresAt: new Date('2027-01-01T00:00:00Z'),
      lastUsedAt: NOW,
      state: 'ACTIVE',
      pauseReason: null,
      pausedAt: null,
      revokedReason: null,
      quotas: { editsPerDay: 10, openSuggestionsPerProject: 10, suggestionsPerProposal: 10 },
      projects: projectIds.map((projectId) => ({ projectId, removedAt: null, removedReason: null })),
    },
    new Timestamps(NOW, NOW),
  );
  await world.grants.save(grant);
  return grant;
}

/**
 * Has collab record a plain read by the grant.
 *
 * @param world - The world.
 * @param grant - The reading grant.
 * @param fileNodeId - The file read, or null for a request about the project as a whole.
 * @param projectId - The project the read is reported for.
 */
async function read(world: ActiveWorld, grant: AgentGrant, fileNodeId: FileNodeId | null, projectId: ProjectId = PROJECT): Promise<void> {
  await world.collaboration.updateAgentPresence({
    projectId,
    sessionId: null,
    touch: { grantId: grant.id, fileNodeId },
    upsert: null,
    remove: false,
    deadline: new Date(world.clock.now().getTime() + 1000),
  });
}

/**
 * Opens an agent event stream on the project.
 *
 * @param world - The world.
 * @param grant - The stream's grant.
 */
function listen(world: ActiveWorld, grant: AgentGrant): void {
  const entry: AgentStreamEntry = {
    id: randomUUID(),
    grantId: grant.id,
    userId: grant.userId,
    projectId: PROJECT,
    agentClientId: grant.agentClientId,
    credentials: [],
    close: () => undefined,
  };
  world.streams.tryRegister(entry, 10);
}

/**
 * Stores an undecided pending action of the grant.
 *
 * @param world - The world.
 * @param grant - The grant that asked.
 */
async function awaitApproval(world: ActiveWorld, grant: AgentGrant): Promise<void> {
  await world.pendingActions.save(
    PendingAction.create({
      id: PendingActionId.create(randomUUID()),
      projectId: PROJECT,
      grantId: grant.id,
      requestedById: null,
      kind: 'DELETE',
      payload: { fileNodeId: INSTALL.value },
      effects: ['Deletes install.adoc'],
      state: 'PENDING',
      decidedById: null,
      decidedAt: null,
      failureReason: null,
      expiresAt: new Date(NOW.getTime() + 60_000),
      createdAt: NOW,
    }),
  );
}

/**
 * Opens an edit session on a file, in which the agent says what it does.
 *
 * @param world - The world.
 * @param grant - The session's grant.
 * @param activity - What the agent says it does.
 */
async function openSession(world: ActiveWorld, grant: AgentGrant, activity: AgentEditSession['activity']): Promise<void> {
  const session = AgentEditSession.open(
    { id: AgentEditSessionId.create(randomUUID()), grantId: grant.id, projectId: PROJECT, fileNodeIds: [INSTALL], lastSeen: new Map(), activity },
    world.clock.now(),
  );
  await world.sessions.create(session, 10);
}

/**
 * Stores the mark of a direct change, made a number of minutes ago.
 *
 * @param world - The world.
 * @param grant - The grant that changed the text.
 * @param minutesAgo - How long ago.
 */
async function change(world: ActiveWorld, grant: AgentGrant, minutesAgo: number): Promise<void> {
  await world.markers.saveAll([
    AgentChangeMarker.create({
      id: AgentChangeMarkerId.create(randomUUID()),
      documentId: DocumentId.create(randomUUID()),
      anchorRelPos: new Uint8Array([1]),
      grantId: grant.id,
      agentName: 'Writer',
      userId: grant.userId,
      appliedAt: new Date(NOW.getTime() - minutesAgo * 60_000),
    }),
  ]);
}

describe('ListActiveProjectAgentsUseCase', () => {
  it('shows every member each agent that read recently: for whom, its files and when it stops counting', async () => {
    const world = await activeWorld();
    const editors = await connect(world, EDITOR);
    await connect(world, VIEWER);
    await read(world, editors, GUIDE);
    world.clock.advance(1000);
    await read(world, editors, INSTALL);

    const result = await new ListActiveProjectAgentsUseCase(world.dependencies).execute({ actorId: VIEWER, projectId: PROJECT });

    if (!result.success) throw result.error;
    expect(result.value.complete).toBe(true);
    expect(result.value.items).toHaveLength(1);
    const [row] = result.value.items;
    expect(row).toMatchObject({ agentName: 'Writer', userName: 'Eddie', own: false, state: 'ACTIVE', activity: 'READING' });
    expect(row.grantId.equals(editors.id)).toBe(true);
    expect(row.files.map((file) => [file.fileNodeId.value, file.path])).toEqual([
      [INSTALL.value, 'install.adoc'],
      [GUIDE.value, 'docs/guide.adoc'],
    ]);
    expect(row.lastActivityAt).toEqual(new Date(NOW.getTime() + 1000));
    expect(row.activeUntil).toEqual(new Date(NOW.getTime() + 1000 + AGENT_ACTIVITY_WINDOW_MS));
  });

  it('lists an agent that only asked about the project as a whole as reading, with no file', async () => {
    const world = await activeWorld();
    const editors = await connect(world, EDITOR);
    await read(world, editors, null);

    const result = await new ListActiveProjectAgentsUseCase(world.dependencies).execute({ actorId: VIEWER, projectId: PROJECT });

    if (!result.success) throw result.error;
    expect(result.value.items.map((row) => [row.activity, row.files, row.activeUntil])).toEqual([
      ['READING', [], new Date(NOW.getTime() + AGENT_ACTIVITY_WINDOW_MS)],
    ]);
  });

  it('offers an owner disconnect on every agent, and its own user pause, disconnect and its activity', async () => {
    const world = await activeWorld();
    const editors = await connect(world, EDITOR);
    await read(world, editors, INSTALL);
    const list = new ListActiveProjectAgentsUseCase(world.dependencies);

    const asOwner = await list.execute({ actorId: OWNER, projectId: PROJECT });
    const asEditor = await list.execute({ actorId: EDITOR, projectId: PROJECT });
    const asViewer = await list.execute({ actorId: VIEWER, projectId: PROJECT });

    expect(asOwner.success && asOwner.value.items.map((row) => row.allowedActions)).toEqual([['disconnect']]);
    expect(asEditor.success && asEditor.value.items.map((row) => [row.own, row.allowedActions])).toEqual([
      [true, ['pause', 'disconnect', 'activity']],
    ]);
    expect(asViewer.success && asViewer.value.items.map((row) => row.allowedActions)).toEqual([[]]);
  });

  it('keeps a paused agent in the list while it counts as active, offering its user resume instead of pause', async () => {
    const world = await activeWorld();
    const editors = await connect(world, EDITOR);
    await read(world, editors, INSTALL);
    await world.grants.save(editors.pause('USER', NOW));

    const result = await new ListActiveProjectAgentsUseCase(world.dependencies).execute({ actorId: EDITOR, projectId: PROJECT });

    expect(result.success && result.value.items.map((row) => [row.state, row.allowedActions])).toEqual([
      ['PAUSED', ['resume', 'disconnect', 'activity']],
    ]);
  });

  it('counts an agent holding a live stream as active with no end, even without a recent request', async () => {
    const world = await activeWorld();
    const editors = await connect(world, EDITOR);
    listen(world, editors);

    const result = await new ListActiveProjectAgentsUseCase(world.dependencies).execute({ actorId: OWNER, projectId: PROJECT });

    if (!result.success) throw result.error;
    expect(result.value.items.map((row) => [row.grantId.value, row.files, row.lastActivityAt, row.activeUntil])).toEqual([
      [editors.id.value, [], null, null],
    ]);
  });

  it('says an agent with a recent undecided suggestion is proposing, and an older one is not', async () => {
    const world = await activeWorld();
    const editors = await connect(world, EDITOR);
    const owners = await connect(world, OWNER);
    await read(world, editors, INSTALL);
    await read(world, owners, INSTALL);
    await world.reviews.create(makeSuggestion({ projectId: PROJECT, documentId: null, grantId: editors.id, at: new Date(NOW.getTime() - 9 * 60_000) }));
    await world.reviews.create(makeSuggestion({ projectId: PROJECT, documentId: null, grantId: owners.id, at: new Date(NOW.getTime() - 11 * 60_000) }));

    const result = await new ListActiveProjectAgentsUseCase(world.dependencies).execute({ actorId: OWNER, projectId: PROJECT });

    if (!result.success) throw result.error;
    expect(new Map(result.value.items.map((row) => [row.grantId.value, row.activity]))).toEqual(
      new Map([[editors.id.value, 'PROPOSING'], [owners.id.value, 'READING']]),
    );
  });

  it('says what an agent says in its open session, until the session ends', async () => {
    const world = await activeWorld();
    const editing = await connect(world, EDITOR);
    const proposing = await connect(world, OWNER);
    const reading = await connect(world, VIEWER);
    for (const grant of [editing, proposing, reading]) listen(world, grant);
    await openSession(world, editing, 'EDITING');
    await openSession(world, proposing, 'PROPOSING');
    await openSession(world, reading, 'READING');
    const list = async () => {
      const result = await new ListActiveProjectAgentsUseCase(world.dependencies).execute({ actorId: OWNER, projectId: PROJECT });
      if (!result.success) throw result.error;
      return Object.fromEntries(result.value.items.map((row) => [row.grantId.value, row.activity]));
    };

    expect(await list()).toEqual({ [editing.id.value]: 'EDITING', [proposing.id.value]: 'PROPOSING', [reading.id.value]: 'READING' });
    world.clock.advance(AGENT_ACTIVITY_WINDOW_MS);
    expect(Object.values(await list())).toEqual(['READING', 'READING', 'READING']);
  });

  it.each([
    ['editing after a direct change without a session', [2], [], 'EDITING'],
    ['editing when it changed text after it suggested something', [2], [5], 'EDITING'],
    ['proposing when it suggested something after it changed text', [5], [2], 'PROPOSING'],
    ['reading when its last change is too long ago', [11], [], 'READING'],
  ] as const)('says an agent is %s', async (_what, changed, suggested, activity) => {
    const world = await activeWorld();
    const grant = await connect(world, EDITOR);
    listen(world, grant);
    for (const minutesAgo of changed) await change(world, grant, minutesAgo);
    for (const minutesAgo of suggested) {
      await world.reviews.create(makeSuggestion({ projectId: PROJECT, documentId: null, grantId: grant.id, at: new Date(NOW.getTime() - minutesAgo * 60_000) }));
    }

    const result = await new ListActiveProjectAgentsUseCase(world.dependencies).execute({ actorId: OWNER, projectId: PROJECT });

    expect(result.success && result.value.items.map((row) => row.activity)).toEqual([activity]);
  });

  it('says an agent with an undecided action is waiting for approval', async () => {
    const world = await activeWorld();
    const editors = await connect(world, EDITOR);
    await read(world, editors, INSTALL);
    await awaitApproval(world, editors);

    const result = await new ListActiveProjectAgentsUseCase(world.dependencies).execute({ actorId: OWNER, projectId: PROJECT });

    expect(result.success && result.value.items.map((row) => row.activity)).toEqual(['WAITING_APPROVAL']);
  });

  it('drops an agent whose last request left the activity window', async () => {
    const world = await activeWorld();
    const editors = await connect(world, EDITOR);
    await read(world, editors, INSTALL);
    world.clock.advance(AGENT_ACTIVITY_WINDOW_MS);

    const result = await new ListActiveProjectAgentsUseCase(world.dependencies).execute({ actorId: OWNER, projectId: PROJECT });

    expect(result.success && result.value.items).toEqual([]);
  });

  it('never shows a revoked grant, a grant no longer connected to the project, or a file of another project', async () => {
    const world = await activeWorld();
    const revoked = await connect(world, EDITOR);
    const moved = await connect(world, VIEWER, [PROJECT, OTHER_PROJECT]);
    const reader = await connect(world, OWNER);
    await read(world, revoked, INSTALL);
    await read(world, moved, INSTALL);
    await read(world, reader, ELSEWHERE);
    await read(world, reader, INSTALL);
    await world.grants.save(revoked.revoke('USER', NOW));
    await world.grants.save(moved.removeProject(PROJECT, 'OWNER_DISCONNECTED', NOW));

    const result = await new ListActiveProjectAgentsUseCase(world.dependencies).execute({ actorId: OWNER, projectId: PROJECT });

    if (!result.success) throw result.error;
    expect(result.value.items.map((row) => row.grantId.value)).toEqual([reader.id.value]);
    expect(result.value.items[0]?.files.map((file) => file.fileNodeId.value)).toEqual([INSTALL.value]);
  });

  it.each(['suspended', 'removed'])('never shows an agent whose client was %s, however recent its request', async (change) => {
    const world = await activeWorld();
    const grant = await connect(world, EDITOR);
    await world.policies.save(
      ProjectAgentPolicy.defaultFor(PROJECT, DEFAULTS).change({ mode: 'ALLOWED' }, { gitConnected: false, by: OWNER, at: NOW }),
    );
    await read(world, grant, GUIDE);
    listen(world, grant);
    const client = await world.clients.findById(CLIENT);
    if (client === null) throw new Error('missing client');
    await world.clients.save(change === 'suspended' ? client.suspend(NOW) : client.remove(NOW));
    const listed = await new ListActiveProjectAgentsUseCase(world.dependencies).execute({ actorId: VIEWER, projectId: PROJECT });
    expect(listed).toEqual({ success: true, value: { items: [], complete: true } });
    expect(await new SummarizeProjectAgentsUseCase(world.dependencies).execute(PROJECT)).toEqual({ policyMode: 'ALLOWED', activeUntil: [] });
  });

  it('still lists the streaming agents when collab cannot answer, and says the list is incomplete', async () => {
    const world = await activeWorld();
    const editors = await connect(world, EDITOR);
    listen(world, editors);
    world.collaboration.failNext('unavailable');

    const result = await new ListActiveProjectAgentsUseCase(world.dependencies).execute({ actorId: OWNER, projectId: PROJECT });

    if (!result.success) throw result.error;
    expect(result.value.complete).toBe(false);
    expect(result.value.items.map((row) => row.grantId.value)).toEqual([editors.id.value]);
  });

  it('refuses a non-member and answers a missing project as not found', async () => {
    const world = await activeWorld();
    const list = new ListActiveProjectAgentsUseCase(world.dependencies);

    const stranger = await list.execute({ actorId: STRANGER, projectId: PROJECT });
    const missing = await list.execute({ actorId: OWNER, projectId: MISSING_PROJECT });

    expect(stranger.success ? null : stranger.error).toBeInstanceOf(PermissionDeniedError);
    expect(missing.success ? null : missing.error).toBeInstanceOf(ProjectNotFoundError);
  });
});

describe('SummarizeProjectAgentsUseCase', () => {
  it('gives a project with agents off its policy and no active agents, without asking collab', async () => {
    const world = await activeWorld();
    const editors = await connect(world, EDITOR);
    await read(world, editors, INSTALL);
    world.collaboration.failNext('unavailable');

    const summary = await new SummarizeProjectAgentsUseCase(world.dependencies).execute(PROJECT);

    expect(summary).toEqual({ policyMode: 'DISABLED', activeUntil: [] });
    const next = await world.collaboration.activeAgents(PROJECT);
    expect(next.success).toBe(false);
  });

  it('says until when each live agent counts as active on a project that allows agents', async () => {
    const world = await activeWorld();
    await world.policies.save(
      ProjectAgentPolicy.defaultFor(PROJECT, DEFAULTS).change({ mode: 'SUGGEST_ONLY' }, { gitConnected: false, by: OWNER, at: NOW }),
    );
    const editors = await connect(world, EDITOR);
    const viewers = await connect(world, VIEWER);
    const readers = await connect(world, VIEWER);
    const revoked = await connect(world, OWNER);
    await read(world, editors, INSTALL);
    listen(world, editors);
    listen(world, viewers);
    await read(world, readers, null);
    await read(world, revoked, INSTALL);
    await world.grants.save(revoked.revoke('USER', NOW));

    const summary = await new SummarizeProjectAgentsUseCase(world.dependencies).execute(PROJECT);

    expect(summary.policyMode).toBe('SUGGEST_ONLY');
    // The two holding a stream have no end; the third stops counting ten minutes after its request.
    expect(summary.activeUntil).toHaveLength(3);
    expect(summary.activeUntil).toEqual(expect.arrayContaining([null, new Date(NOW.getTime() + AGENT_ACTIVITY_WINDOW_MS)]));
    expect(summary.activeUntil.filter((until) => until === null)).toHaveLength(2);
  });
});

describe('SummarizeProjectAgentsForMembersUseCase', () => {
  it('names the members among the people listening and summarizes the project once for them all', async () => {
    const world = await activeWorld();
    const findByProjectId = jest.spyOn(world.members, 'findByProjectId');
    const summarize = new SummarizeProjectAgentsForMembersUseCase(world.dependencies, world.members);
    expect(await summarize.execute(PROJECT, [VIEWER, STRANGER, OWNER])).toEqual({
      memberIds: [VIEWER, OWNER],
      summary: { policyMode: 'DISABLED', activeUntil: [] },
    });
    expect(findByProjectId).toHaveBeenCalledTimes(1);
  });

  it('gives nothing when none of them is a member, or no longer is', async () => {
    const world = await activeWorld();
    const summarize = new SummarizeProjectAgentsForMembersUseCase(world.dependencies, world.members);
    expect(await summarize.execute(MISSING_PROJECT, [VIEWER])).toBeNull();
    await world.members.removeMember(PROJECT, VIEWER);
    expect(await summarize.execute(PROJECT, [VIEWER, STRANGER])).toBeNull();
  });
});
