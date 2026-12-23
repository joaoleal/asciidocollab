import {
  AgentGrantNotFoundError,
  AgentStateTransitionError,
  AUDIT_AGENT_GRANT_NARROWED,
  NarrowAgentGrantUseCase,
  ValidationError,
} from '../../../src';
import type { AgentGrant, AgentGrantNarrowing, ProjectId } from '../../../src';
import { connectedAgent, DAY_MS, DISABLED_PROJECT, NOW, oauthWorld, OTHER_USER, PROJECT, SECOND_PROJECT, USER } from './oauth-world';

/** The world with one connected agent holding a stream on each of its two projects. */
async function setUp(pathPatterns: string[] = []) {
  const world = await oauthWorld();
  const connected = await connectedAgent(world);
  const grant = (await world.grants.change(connected.grant.id, (stored) => stored.narrow({ pathPatterns }, NOW))) ?? connected.grant;
  const closed: string[] = [];
  const watch = (name: string, projectId: ProjectId): void => {
    const { id: grantId, userId, agentClientId } = grant;
    world.streams.tryRegister({ id: name, grantId, userId, projectId, agentClientId, credentials: [], close: (reason) => closed.push(`${name}:${reason}`) }, 5);
  };
  watch('first', PROJECT);
  watch('second', SECOND_PROJECT);
  const useCase = new NarrowAgentGrantUseCase(world);
  world.events.published.length = 0;
  return {
    ...world,
    grant,
    closed,
    narrow: (change: AgentGrantNarrowing, userId = USER) => useCase.execute({ userId, grantId: grant.id, change }),
  };
}

/** What a refused narrowing answers, after checking that nothing was stored. */
async function refusal(world: Awaited<ReturnType<typeof setUp>>, change: AgentGrantNarrowing): Promise<Error | null> {
  const result = await world.narrow(change);
  expect(await world.grants.findById(world.grant.id)).toEqual(world.grant);
  return result.success ? null : result.error;
}

describe('NarrowAgentGrantUseCase', () => {
  it('takes projects, scopes, paths and time away, closes the streams of a lost project and records it', async () => {
    const world = await setUp();
    const expiresAt = new Date(NOW.getTime() + DAY_MS);
    const result = await world.narrow({ projectIds: [PROJECT], scopes: ['files:read'], pathPatterns: ['docs/**'], expiresAt });
    if (!result.success) throw result.error;
    const stored = await world.grants.findById(world.grant.id);
    expect(stored).toEqual(result.value);
    expect(stored?.scopes).toEqual(['files:read']);
    expect(stored?.expiresAt).toEqual(expiresAt);
    expect(stored?.liveProjectIds()).toEqual([PROJECT]);
    expect(world.closed).toEqual(['second:grant_state']);
    const recorded = await world.auditLogs.findAll();
    expect(recorded.find((entry) => entry.action === AUDIT_AGENT_GRANT_NARROWED)).toMatchObject({
      userId: USER,
      resourceId: world.grant.id.value,
      metadata: { removedProjectIds: [SECOND_PROJECT.value], scopes: ['files:read'], paths: ['docs/**'], expiresAt: expiresAt.toISOString() },
    });
  });

  it('tells the people of kept and lost projects, and makes the agent’s other streams check again', async () => {
    const world = await setUp();
    await world.narrow({ projectIds: [PROJECT] });
    const event = { type: 'agents-changed', narrowedGrantId: world.grant.id.value };
    expect(world.events.published).toEqual([
      { projectId: PROJECT.value, event },
      { projectId: SECOND_PROJECT.value, event },
    ]);
  });

  it('refuses every widening and stores nothing', async () => {
    const world = await setUp(['docs/**']);
    const widenings: AgentGrantNarrowing[] = [
      { scopes: ['files:read', 'files:write'] },
      { projectIds: [PROJECT, DISABLED_PROJECT] },
      { projectIds: [] },
      { pathPatterns: [] },
      { pathPatterns: ['docs/**', 'images/**'] },
      { expiresAt: new Date(world.grant.expiresAt.getTime() + 1) },
      { allowRequestsFromEditors: true },
    ];
    for (const change of widenings) expect(await refusal(world, change)).toBeInstanceOf(ValidationError);
    expect(world.closed).toEqual([]);
    expect(world.events.published).toEqual([]);
  });

  it('refuses an expiry that has passed: revoking ends a grant', async () => {
    expect(await refusal(await setUp(), { expiresAt: NOW })).toBeInstanceOf(ValidationError);
  });

  it('turns requests from other editors off', async () => {
    const world = await setUp();
    expect(await world.narrow({ allowRequestsFromEditors: false })).toMatchObject({ success: true, value: { allowRequestsFromEditors: false } });
  });

  it('answers another user’s grant as missing and refuses a revoked one', async () => {
    const world = await setUp();
    const foreign = await world.narrow({ scopes: ['files:read'] }, OTHER_USER);
    expect(foreign.success ? null : foreign.error).toBeInstanceOf(AgentGrantNotFoundError);
    const revoked = await world.grants.change(world.grant.id, (stored: AgentGrant) => stored.revoke('USER', NOW));
    expect(revoked?.state).toBe('REVOKED');
    const late = await world.narrow({ scopes: ['files:read'] });
    expect(late.success ? null : late.error).toBeInstanceOf(AgentStateTransitionError);
  });
});
