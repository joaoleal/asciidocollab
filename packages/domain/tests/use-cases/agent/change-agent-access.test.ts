import {
  AgentGrantNotFoundError,
  AgentStateTransitionError,
  AUDIT_AGENT_ACCESS_CHANGED,
  ChangeAgentAccessUseCase,
  ProjectAgentPolicy,
  ReauthenticationRequiredError,
  REAUTHENTICATION_WINDOW_MS,
  ValidationError,
} from '../../../src';
import type { AgentAccessDifference, ProjectId } from '../../../src';
import {
  CONFIDENTIAL_CLIENT,
  connectedAgent,
  DAY_MS,
  DISABLED_PROJECT,
  FOREIGN_PROJECT,
  NOW,
  oauthWorld,
  OTHER_USER,
  PROJECT,
  SECOND_PROJECT,
  USER,
} from './oauth-world';

/** How the user stands when the change arrives. */
interface Sender {
  readonly userId?: typeof USER;
  readonly reauthenticatedAt?: Date | null;
}

/** The world with one connected agent holding a stream on each of its two projects. */
async function setUp(pathPatterns: string[] = []) {
  const world = await oauthWorld();
  const { grant: connected, tokens: issued } = await connectedAgent(world);
  const grant = (await world.grants.change(connected.id, (stored) => stored.changeAccess({ pathPatterns }, NOW))) ?? connected;
  const closed: string[] = [];
  const watch = (name: string, projectId: ProjectId): void => {
    const { id: grantId, userId, agentClientId } = grant;
    world.streams.tryRegister({ id: name, grantId, userId, projectId, agentClientId, credentials: [], close: (reason) => closed.push(`${name}:${reason}`) }, 5);
  };
  watch('first', PROJECT);
  watch('second', SECOND_PROJECT);
  const useCase = new ChangeAgentAccessUseCase(world);
  world.events.published.length = 0;
  const change = (difference: AgentAccessDifference, { userId = USER, reauthenticatedAt = null }: Sender = {}) =>
    useCase.execute({ userId, grantId: grant.id, change: difference, reauthenticatedAt });
  return { ...world, grant, issued, closed, change };
}

/** What a refused change answers, after checking that nothing was stored, told or closed. */
async function refusal(world: Awaited<ReturnType<typeof setUp>>, difference: AgentAccessDifference, sender: Sender = {}): Promise<Error | null> {
  const stored = await world.grants.findById(world.grant.id);
  const result = await world.change(difference, sender);
  expect(await world.grants.findById(world.grant.id)).toEqual(stored);
  expect(world.events.published).toEqual([]);
  expect(world.closed).toEqual([]);
  return result.success ? null : result.error;
}

/** The user entered their password just now. */
const CONFIRMED: Sender = { reauthenticatedAt: NOW };

describe('ChangeAgentAccessUseCase', () => {
  describe('taking away', () => {
    it('takes projects, scopes, paths and time without a password, closes the streams of a lost project and records it', async () => {
      const world = await setUp();
      const expiresAt = new Date(NOW.getTime() + DAY_MS);
      const result = await world.change({ removeProjectIds: [SECOND_PROJECT], removeScopes: ['review:write'], pathPatterns: ['docs/**'], expiresAt });
      if (!result.success) throw result.error;
      const stored = await world.grants.findById(world.grant.id);
      expect(stored).toEqual(result.value);
      expect(stored?.scopes).toEqual(['files:read']);
      expect(stored?.expiresAt).toEqual(expiresAt);
      expect(stored?.liveProjectIds()).toEqual([PROJECT]);
      expect(world.closed).toEqual(['second:grant_state']);
      const recorded = await world.auditLogs.findAll();
      expect(recorded.find((entry) => entry.action === AUDIT_AGENT_ACCESS_CHANGED)).toMatchObject({
        userId: USER,
        resourceId: world.grant.id.value,
        metadata: {
          addedScopes: [],
          removedScopes: ['review:write'],
          addedProjectIds: [],
          removedProjectIds: [SECOND_PROJECT.value],
          paths: ['docs/**'],
          expiresAt: expiresAt.toISOString(),
        },
      });
    });

    it('tells the people of kept and lost projects, and makes the agent’s other streams check again', async () => {
      const world = await setUp();
      await world.change({ removeProjectIds: [SECOND_PROJECT] });
      const event = { type: 'agents-changed', accessChangedGrantId: world.grant.id.value };
      expect(world.events.published).toEqual([
        { projectId: PROJECT.value, event },
        { projectId: SECOND_PROJECT.value, event },
      ]);
    });

    it('still works while agents are off', async () => {
      const world = await setUp();
      await world.settings.setMode('off');
      const changed = await world.change({ removeScopes: ['review:write'] });
      expect(changed.success).toBe(true);
    });

    it.each<[string, AgentAccessDifference]>([
      ['every project', { removeProjectIds: [PROJECT, SECOND_PROJECT] }],
      ['every scope', { removeScopes: ['files:read', 'review:write'] }],
      ['all the time left', { expiresAt: NOW }],
    ])('refuses to take %s: revoking ends a grant', async (_case, difference) => {
      expect(await refusal(await setUp(), difference)).toBeInstanceOf(ValidationError);
    });
  });

  describe('giving', () => {
    /** The world where the user's third project allows agents too, but the agent does not work there. */
    async function withThirdProject(pathPatterns: string[] = []) {
      const world = await setUp(pathPatterns);
      await world.policies.save(await allowing(world));
      return world;
    }

    async function allowing(world: Awaited<ReturnType<typeof setUp>>) {
      const defaults = await world.settings.defaults();
      return ProjectAgentPolicy.defaultFor(DISABLED_PROJECT, defaults).change({ mode: 'ALLOWED' }, { gitConnected: false, by: USER, at: NOW });
    }

    const GIFTS: [string, AgentAccessDifference][] = [
      ['a scope', { addScopes: ['files:write'] }],
      ['a project', { addProjectIds: [DISABLED_PROJECT] }],
      ['a path', { pathPatterns: ['docs/**', 'images/**'] }],
      ['whole projects', { pathPatterns: [] }],
      ['more time', { expiresAt: new Date(NOW.getTime() + 60 * DAY_MS) }],
    ];

    it.each(GIFTS)('gives %s to a user who entered their password', async (_case, difference) => {
      const world = await withThirdProject(['docs/**']);
      const result = await world.change(difference, CONFIRMED);
      if (!result.success) throw result.error;
      expect(result.value.addsAccessTo(world.grant)).toBe(true);
      expect(await world.grants.findById(world.grant.id)).toEqual(result.value);
    });

    it.each(GIFTS)('asks for the password before it gives %s, also when it was entered too long ago', async (_case, difference) => {
      const world = await withThirdProject(['docs/**']);
      expect(await refusal(world, difference)).toBeInstanceOf(ReauthenticationRequiredError);
      const stale = { reauthenticatedAt: new Date(NOW.getTime() - REAUTHENTICATION_WINDOW_MS - 1) };
      expect(await refusal(world, difference, stale)).toBeInstanceOf(ReauthenticationRequiredError);
    });

    it('records what was given, and gives back a project that had left', async () => {
      const world = await setUp();
      await world.change({ removeProjectIds: [SECOND_PROJECT] });
      const result = await world.change({ addProjectIds: [SECOND_PROJECT], addScopes: ['files:write'], removeScopes: ['review:write'] }, CONFIRMED);
      if (!result.success) throw result.error;
      expect(result.value.liveProjectIds()).toEqual([PROJECT, SECOND_PROJECT]);
      const recorded = await world.auditLogs.findAll();
      expect(recorded.filter((entry) => entry.action === AUDIT_AGENT_ACCESS_CHANGED).map((entry) => entry.metadata)).toContainEqual({
        agentClientId: world.grant.agentClientId.value,
        addedScopes: ['files:write'],
        removedScopes: ['review:write'],
        addedProjectIds: [SECOND_PROJECT.value],
        removedProjectIds: [],
      });
    });

    it.each<[string, AgentAccessDifference]>([
      ['a project that is not the user’s', { addProjectIds: [FOREIGN_PROJECT] }],
      ['a project whose owner has agents off', { addProjectIds: [DISABLED_PROJECT] }],
      ['more time than the instance allows', { expiresAt: new Date(NOW.getTime() + 90 * DAY_MS + 1) }],
      ['an unknown scope', { addScopes: ['files:everything'] }],
    ])('refuses to give %s, whatever password was entered', async (_case, difference) => {
      expect(await refusal(await setUp(), difference, CONFIRMED)).toBeInstanceOf(ValidationError);
    });

    it('refuses to give a project that allows only other agents', async () => {
      const world = await setUp();
      const policy = await allowing(world);
      await world.policies.save(policy.change({ allowedClientIds: [CONFIDENTIAL_CLIENT] }, { gitConnected: false, by: USER, at: NOW }));
      expect(await refusal(world, { addProjectIds: [DISABLED_PROJECT] }, CONFIRMED)).toBeInstanceOf(ValidationError);
    });

    it('refuses to give anything while agents are off', async () => {
      const world = await setUp();
      await world.settings.setMode('off');
      expect(await refusal(world, { addScopes: ['files:write'] }, CONFIRMED)).toBeInstanceOf(AgentStateTransitionError);
    });

    it('lets an agent given more time renew its access past its old end', async () => {
      const world = await setUp();
      const end = new Date(NOW.getTime() + 60 * DAY_MS);
      const extended = await world.change({ expiresAt: end }, CONFIRMED);
      expect(extended.success).toBe(true);
      world.clock.advance(40 * DAY_MS);
      const renewed = await world.refresh.execute({
        credentials: { clientId: 'public-agent', clientSecret: null },
        refreshToken: world.issued.refreshToken,
      });
      expect(renewed.success).toBe(true);
    });
  });

  it('does not give back what another page took away meanwhile', async () => {
    const world = await setUp();
    await world.change({ removeScopes: ['review:write'] });
    const result = await world.change({ removeProjectIds: [SECOND_PROJECT] });
    expect(result).toMatchObject({ success: true, value: { scopes: ['files:read'] } });
  });

  it('answers another user’s grant as missing and refuses a revoked one', async () => {
    const world = await setUp();
    expect(await refusal(world, { removeScopes: ['review:write'] }, { userId: OTHER_USER })).toBeInstanceOf(AgentGrantNotFoundError);
    await world.grants.change(world.grant.id, (stored) => stored.revoke('USER', NOW));
    expect(await refusal(world, { removeScopes: ['review:write'] })).toBeInstanceOf(AgentStateTransitionError);
  });
});
