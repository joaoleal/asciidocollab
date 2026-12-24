import { randomUUID } from 'node:crypto';
import {
  AgentGrant,
  AgentGrantId,
  AgentGrantNotFoundError,
  AgentGrantsChangedError,
  AgentStateTransitionError,
  AUDIT_AGENT_GRANT_RESUMED,
  ChangeOwnAgentGrantUseCase,
  EndAgentGrant,
  NotifyUsersUseCase,
  FileNodeId,
  ListOwnAgentGrantsUseCase,
  ListOwnGrantProjectsUseCase,
  Project,
  ProjectId,
  ProjectName,
  Timestamps,
  utcDay,
} from '../../../src';
import type { ListOwnAgentGrantsInput, OwnAgentGrantsDependencies } from '../../../src';
import { InMemoryAgentGrantRepository } from '../../ports/agent/in-memory-agent-grant.repository';
import { InMemoryAgentUsageRepository } from '../../ports/agent/in-memory-agent-usage.repository';
import { InMemoryProjectRepository } from '../../ports/project/in-memory-project.repository';
import {
  DISABLED_PROJECT,
  NOW,
  OTHER_USER,
  PROJECT,
  PUBLIC_CLIENT,
  SECOND_PROJECT,
  USER,
  connectedAgent,
  oauthWorld,
  type OAuthWorld,
} from './oauth-world';

/** A grant store whose listed revocation always finds the list stale, as after a racing change. */
class StaleListGrantRepository extends InMemoryAgentGrantRepository {
  override async revokeListedForUser(): Promise<null> {
    return null;
  }
}

/**
 * Wires the own-grant use cases over the world, with named projects and some usage today.
 *
 * @param world - The server.
 * @returns The dependencies and the usage store.
 */
async function ownDependencies(world: OAuthWorld): Promise<{ deps: OwnAgentGrantsDependencies; usage: InMemoryAgentUsageRepository }> {
  const projects = new InMemoryProjectRepository();
  await projects.save(new Project(PROJECT, ProjectName.create('Book'), null, [], FileNodeId.create('550e8400-e29b-41d4-a716-446655440111')));
  await projects.save(
    new Project(SECOND_PROJECT, ProjectName.create('Articles'), null, [], FileNodeId.create('550e8400-e29b-41d4-a716-446655440112')),
  );
  await projects.save(new Project(DISABLED_PROJECT, ProjectName.create('Diary'), null, [], FileNodeId.create('550e8400-e29b-41d4-a716-446655440113')));
  const usage = new InMemoryAgentUsageRepository();
  return {
    usage,
    deps: {
      grants: world.grants,
      clients: world.clients,
      projects,
      policies: world.policies,
      settings: world.settings,
      usage,
      endAgentGrant: world.endAgentGrant,
      events: world.events,
      auditLogs: world.auditLogs,
      clock: world.clock,
    },
  };
}

/**
 * Stores an active grant of the user's, made at the given time, over the given projects.
 *
 * @param world - The server.
 * @param createdAt - When it was made.
 * @param projectIds - The projects it covers.
 * @returns The grant.
 */
async function grantOf(world: OAuthWorld, createdAt: Date, projectIds: readonly ProjectId[] = [PROJECT]): Promise<AgentGrant> {
  const grant = AgentGrant.create(
    {
      id: AgentGrantId.create(randomUUID()),
      userId: USER,
      agentClientId: PUBLIC_CLIENT,
      scopes: ['files:read'],
      pathPatterns: [],
      allowRequestsFromEditors: false,
      expiresAt: new Date('2027-06-01T00:00:00Z'),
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
 * The list input with defaults.
 *
 * @param overrides - Changes to the defaults.
 * @returns The input.
 */
function listInput(overrides: Partial<ListOwnAgentGrantsInput> = {}): ListOwnAgentGrantsInput {
  return { userId: USER, query: '', state: null, policy: null, after: null, limit: 50, ...overrides };
}

describe('the user’s own agent grants', () => {
  it('lists each grant with its agent, projects and today’s edits', async () => {
    const world = await oauthWorld();
    const { grant } = await connectedAgent(world);
    const { deps, usage } = await ownDependencies(world);
    await usage.consume(grant.id, utcDay(NOW), 100);
    const page = await new ListOwnAgentGrantsUseCase(deps).execute(listInput());
    expect(page.total).toBe(1);
    expect(page.items[0]).toMatchObject({ agentName: 'Agent public-agent', projectCount: 2, editsToday: 1 });
  });

  it('filters by agent name, state and project policy', async () => {
    const world = await oauthWorld();
    await connectedAgent(world);
    const { deps } = await ownDependencies(world);
    const list = new ListOwnAgentGrantsUseCase(deps);
    const totals = await Promise.all(
      [{ query: 'nobody' }, { state: 'PAUSED' as const }, { policy: 'ALLOWED' }, { policy: 'DISABLED' }].map(async (filter) => {
        const page = await list.execute(listInput(filter));
        return page.total;
      }),
    );
    expect(totals).toEqual([0, 0, 1, 0]);
  });

  it('lists the connected grants, paused ones included, apart from the revoked, and counts both', async () => {
    const world = await oauthWorld();
    const active = await grantOf(world, new Date('2026-12-01T10:00:00Z'));
    const second = await grantOf(world, new Date('2026-12-02T10:00:00Z'));
    const paused = second.pause('USER', NOW);
    await world.grants.save(paused);
    const third = await grantOf(world, new Date('2026-12-03T10:00:00Z'));
    const revoked = third.revoke('USER', NOW);
    await world.grants.save(revoked);
    const { deps } = await ownDependencies(world);
    const list = new ListOwnAgentGrantsUseCase(deps);
    const connected = await list.execute(listInput({ state: 'CONNECTED' }));
    expect(connected.items.map((item) => item.grant.id.value)).toEqual([paused.id.value, active.id.value]);
    expect(connected).toMatchObject({ total: 2, counts: { connected: 2, revoked: 1 } });
    const gone = await list.execute(listInput({ state: 'REVOKED' }));
    expect(gone.items.map((item) => item.grant.id.value)).toEqual([revoked.id.value]);
    expect(gone).toMatchObject({ total: 1, counts: { connected: 2, revoked: 1 } });
    const none = await list.execute(listInput({ state: 'CONNECTED', query: 'nobody' }));
    expect(none.counts).toEqual({ connected: 0, revoked: 0 });
  });

  it('pages a grant’s projects by name and searches them', async () => {
    const world = await oauthWorld();
    const { grant } = await connectedAgent(world);
    const { deps } = await ownDependencies(world);
    const projects = new ListOwnGrantProjectsUseCase(deps);
    const first = await projects.execute({ userId: USER, grantId: grant.id, query: '', coverage: 'all', after: null, limit: 1 });
    if (!first.success) throw first.error;
    expect(first.value.items.map((item) => item.name)).toEqual(['Articles']);
    const second = await projects.execute({ userId: USER, grantId: grant.id, query: '', coverage: 'all', after: first.value.next, limit: 1 });
    if (!second.success) throw second.error;
    expect(second.value.items.map((item) => item.name)).toEqual(['Book']);
    const searched = await projects.execute({ userId: USER, grantId: grant.id, query: 'boo', coverage: 'all', after: null, limit: 10 });
    if (!searched.success) throw searched.error;
    expect(searched.value.total).toBe(1);
  });

  it('continues after a grant that left the list since the previous page, repeating none', async () => {
    const world = await oauthWorld();
    const oldest = await grantOf(world, new Date('2026-12-01T10:00:00Z'));
    const middle = await grantOf(world, new Date('2026-12-02T10:00:00Z'));
    const newest = await grantOf(world, new Date('2026-12-03T10:00:00Z'));
    const { deps } = await ownDependencies(world);
    const list = new ListOwnAgentGrantsUseCase(deps);
    const first = await list.execute(listInput({ state: 'ACTIVE', limit: 2 }));
    expect(first.items.map((item) => item.grant.id.value)).toEqual([newest.id.value, middle.id.value]);

    await world.grants.save(middle.pause('USER', NOW));
    const second = await list.execute(listInput({ state: 'ACTIVE', limit: 2, after: first.next }));

    expect(second.items.map((item) => item.grant.id.value)).toEqual([oldest.id.value]);
    expect(second.next).toBeNull();
  });

  it('continues after a project that left a grant since the previous page, repeating none', async () => {
    const world = await oauthWorld();
    const grant = await grantOf(world, NOW, [PROJECT, SECOND_PROJECT, DISABLED_PROJECT]);
    const { deps } = await ownDependencies(world);
    const projects = new ListOwnGrantProjectsUseCase(deps);
    const input = { userId: USER, grantId: grant.id, query: '', coverage: 'covered' as const, after: null, limit: 2 };
    const first = await projects.execute(input);
    if (!first.success) throw first.error;
    expect(first.value.items.map((item) => item.name)).toEqual(['Articles', 'Book']);

    await world.grants.save(grant.removeProject(PROJECT, 'USER_NARROWED', NOW));
    const second = await projects.execute({ ...input, after: first.value.next });

    if (!second.success) throw second.error;
    expect(second.value.items.map((item) => item.name)).toEqual(['Diary']);
    expect(second.value.next).toBeNull();
  });

  it('filters a grant’s projects by whether the grant still covers them', async () => {
    const world = await oauthWorld();
    const { grant } = await connectedAgent(world);
    await world.grants.save(grant.removeProject(SECOND_PROJECT, 'USER_NARROWED', NOW));
    const { deps } = await ownDependencies(world);
    const projects = new ListOwnGrantProjectsUseCase(deps);
    const names = await Promise.all(
      (['covered', 'removed', 'all'] as const).map(async (coverage) => {
        const listed = await projects.execute({ userId: USER, grantId: grant.id, query: '', coverage, after: null, limit: 10 });
        if (!listed.success) throw listed.error;
        return listed.value.items.map((item) => item.removedAt === null);
      }),
    );
    expect(names).toEqual([[true], [false], [true, false]]);
  });

  it('answers another user’s grant as missing', async () => {
    const world = await oauthWorld();
    const { grant } = await connectedAgent(world);
    const { deps } = await ownDependencies(world);
    const projects = await new ListOwnGrantProjectsUseCase(deps).execute({ userId: OTHER_USER, grantId: grant.id, query: '', coverage: 'all', after: null, limit: 10 });
    const paused = await new ChangeOwnAgentGrantUseCase(deps).pause(OTHER_USER, grant.id);
    const revoked = await new ChangeOwnAgentGrantUseCase(deps).revoke(OTHER_USER, AgentGrantId.create('550e8400-e29b-41d4-a716-446655440099'));
    expect(projects.success ? null : projects.error).toBeInstanceOf(AgentGrantNotFoundError);
    expect(paused.success ? null : paused.error).toBeInstanceOf(AgentGrantNotFoundError);
    expect(revoked.success ? null : revoked.error).toBeInstanceOf(AgentGrantNotFoundError);
  });

  it('pauses and resumes, recording the resume, and refuses resuming an active grant', async () => {
    const world = await oauthWorld();
    const { grant } = await connectedAgent(world);
    const { deps } = await ownDependencies(world);
    const change = new ChangeOwnAgentGrantUseCase(deps);
    const early = await change.resume(USER, grant.id);
    expect(early.success ? null : early.error).toBeInstanceOf(AgentStateTransitionError);
    const paused = await change.pause(USER, grant.id);
    if (!paused.success) throw paused.error;
    expect(paused.value.state).toBe('PAUSED');
    world.events.published.length = 0;
    const resumed = await change.resume(USER, grant.id);
    if (!resumed.success) throw resumed.error;
    expect(resumed.value.state).toBe('ACTIVE');
    expect(world.events.published).toEqual(
      grant.liveProjectIds().map((projectId) => ({ projectId: projectId.value, event: { type: 'agents-changed' } })),
    );
    const recorded = await world.auditLogs.findAll();
    expect(recorded.map((entry) => entry.action)).toContain(AUDIT_AGENT_GRANT_RESUMED);
  });

  it('revokes one grant and its tokens', async () => {
    const world = await oauthWorld();
    const { grant } = await connectedAgent(world);
    const { deps } = await ownDependencies(world);
    const revoked = await new ChangeOwnAgentGrantUseCase(deps).revoke(USER, grant.id);
    if (!revoked.success) throw revoked.error;
    expect(revoked.value.state).toBe('REVOKED');
    expect(revoked.value.revokedReason).toBe('USER');
  });

  it('revokes every grant only when the list shown is the current one', async () => {
    const world = await oauthWorld();
    const { grant } = await connectedAgent(world);
    const { deps } = await ownDependencies(world);
    const change = new ChangeOwnAgentGrantUseCase(deps);
    const stale = await change.revokeAll(USER, [{ id: grant.id.value, updatedAt: new Date(0) }]);
    expect(stale.success ? null : stale.error).toBeInstanceOf(AgentGrantsChangedError);
    const missing = await change.revokeAll(USER, []);
    expect(missing.success).toBe(false);
    const stored = await world.grants.findById(grant.id);
    expect(stored?.state).toBe('ACTIVE');

    const done = await change.revokeAll(USER, [{ id: grant.id.value, updatedAt: grant.updatedAt }]);
    if (!done.success) throw done.error;
    expect(done.value.map((item) => item.state)).toEqual(['REVOKED']);
  });

  it('refuses revoke-all, revoking nothing, when the grants change at the moment of revocation', async () => {
    const world = await oauthWorld();
    const { grant } = await connectedAgent(world);
    const { deps } = await ownDependencies(world);
    // The store finds the list stale when it revokes, as when a pause commits just before: an earlier
    // read that still matched must not stand in for that check.
    const grants = new StaleListGrantRepository();
    await grants.save(grant);
    const endAgentGrant = new EndAgentGrant({
      grants,
      clients: world.clients,
      tokens: world.tokens,
      work: world.work,
      events: world.events,
      notifyUsers: new NotifyUsersUseCase(world.notifications, world.clock),
      auditLogs: world.auditLogs,
      clock: world.clock,
    });
    const change = new ChangeOwnAgentGrantUseCase({ ...deps, grants, endAgentGrant });
    const refused = await change.revokeAll(USER, [{ id: grant.id.value, updatedAt: grant.updatedAt }]);
    expect(refused.success ? null : refused.error).toBeInstanceOf(AgentGrantsChangedError);
    expect(await grants.findById(grant.id)).toMatchObject({ state: 'ACTIVE' });
  });
});
