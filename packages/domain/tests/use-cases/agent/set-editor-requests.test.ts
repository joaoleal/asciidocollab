import {
  AgentGrantNotFoundError,
  AgentStateTransitionError,
  AUDIT_AGENT_GRANT_REQUESTERS_CHANGED,
  SetEditorRequestsUseCase,
} from '../../../src';
import { connectedAgent, NOW, oauthWorld, OTHER_USER, PROJECT, SECOND_PROJECT, USER } from './oauth-world';

/** The world with one connected agent, and the switch for who may ask it for work. */
async function setUp() {
  const world = await oauthWorld();
  const { grant } = await connectedAgent(world);
  const useCase = new SetEditorRequestsUseCase(world);
  world.events.published.length = 0;
  return { ...world, grant, set: (allowed: boolean, userId = USER) => useCase.execute({ userId, grantId: grant.id, allowed }) };
}

describe('SetEditorRequestsUseCase', () => {
  it('lets the user allow other editors to ask the agent, and refuse them again', async () => {
    const world = await setUp();
    for (const allowed of [true, false]) {
      expect(await world.set(allowed)).toMatchObject({ success: true, value: { allowRequestsFromEditors: allowed } });
      expect(await world.grants.findById(world.grant.id)).toMatchObject({
        allowRequestsFromEditors: allowed,
        scopes: world.grant.scopes,
        pathPatterns: world.grant.pathPatterns,
        expiresAt: world.grant.expiresAt,
      });
    }
  });

  it('records each change and tells the projects', async () => {
    const world = await setUp();
    await world.set(true);
    const entries = await world.auditLogs.findAll();
    expect(entries.filter(({ action }) => action === AUDIT_AGENT_GRANT_REQUESTERS_CHANGED)).toMatchObject([
      { userId: USER, resourceId: world.grant.id.value, metadata: { allowRequestsFromEditors: true } },
    ]);
    expect(world.events.published).toEqual([
      { projectId: PROJECT.value, event: { type: 'agents-changed' } },
      { projectId: SECOND_PROJECT.value, event: { type: 'agents-changed' } },
    ]);
  });

  it('answers not found for another user’s agent', async () => {
    const world = await setUp();
    expect(await world.set(true, OTHER_USER)).toMatchObject({ success: false, error: expect.any(AgentGrantNotFoundError) });
    expect(await world.grants.findById(world.grant.id)).toEqual(world.grant);
  });

  it('refuses a revoked agent', async () => {
    const world = await setUp();
    await world.grants.change(world.grant.id, (stored) => stored.revoke('USER', NOW));
    expect(await world.set(true)).toMatchObject({ success: false, error: expect.any(AgentStateTransitionError) });
  });
});
