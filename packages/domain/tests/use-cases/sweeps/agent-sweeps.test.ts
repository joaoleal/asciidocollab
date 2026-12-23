import {
  AUDIT_AGENT_GRANT_RESUMED,
  hashCredential,
  SweepAgentCredentialsUseCase,
  SweepAgentGrantsUseCase,
} from '../../../src';
import { InMemoryDpopReplayCache } from '../../ports/agent/in-memory-dpop-replay-cache';
import { ADDRESSES, connectedAgent, DAY_MS, NOW, oauthWorld, USER } from '../agent/oauth-world';
import type { OAuthWorld } from '../agent/oauth-world';

/**
 * Builds the grant sweep over the world.
 *
 * @param world - The server.
 * @returns The sweep.
 */
function grantSweep(world: OAuthWorld): SweepAgentGrantsUseCase {
  return new SweepAgentGrantsUseCase({
    grants: world.grants,
    endAgentGrant: world.endAgentGrant,
    events: world.events,
    settings: world.settings,
    auditLogs: world.auditLogs,
    clock: world.clock,
  });
}

describe('sweeping agent credentials', () => {
  it('deletes expired codes, device authorizations, replay records, tokens and consent decisions, and nothing live', async () => {
    const world = await oauthWorld();
    const replays = new InMemoryDpopReplayCache();
    const { tokens } = await connectedAgent(world);
    await world.startDevice.execute({
      credentials: { clientId: 'public-agent', clientSecret: null },
      scope: 'files:read',
      resource: ADDRESSES.agentApiResource,
    });
    await replays.seenBefore('jti', 'jkt', new Date(NOW.getTime() + 60_000));
    const sweep = new SweepAgentCredentialsUseCase({
      codes: world.codes,
      devices: world.devices,
      attempts: world.attempts,
      replays,
      tokens: world.tokens,
      consentDecisions: world.consentDecisions,
      clock: world.clock,
    });
    expect(await sweep.execute()).toEqual({
      authorizationCodes: 0, deviceAuthorizations: 0, deviceCodeAttempts: 0, dpopReplays: 0, tokens: 0, consentDecisions: 0,
    });
    world.clock.advance(600_000);
    expect(await sweep.execute()).toEqual({
      authorizationCodes: 1, deviceAuthorizations: 1, deviceCodeAttempts: 0, dpopReplays: 1, tokens: 1, consentDecisions: 1,
    });
    expect(await world.tokens.findByHash(hashCredential(tokens.accessToken))).toBeNull();
    expect(await world.tokens.findByHash(hashCredential(tokens.refreshToken ?? ''))).not.toBeNull();
  });
});

describe('sweeping agent grants', () => {
  it('revokes an expired grant once, revoking its credentials', async () => {
    const world = await oauthWorld();
    const { grant, tokens } = await connectedAgent(world);
    world.clock.set(grant.expiresAt);
    expect(await grantSweep(world).execute()).toEqual({ expired: 1, idle: 0, resumed: 0 });
    expect(await world.grants.findById(grant.id)).toMatchObject({ state: 'REVOKED', revokedReason: 'EXPIRED' });
    expect(await world.tokens.findByHash(hashCredential(tokens.refreshToken ?? ''))).toBeNull();
    expect(await grantSweep(world).execute()).toEqual({ expired: 0, idle: 0, resumed: 0 });
  });

  it('revokes a grant unused for the idle period and tells its user how long it was idle', async () => {
    const world = await oauthWorld();
    const { grant } = await connectedAgent(world, {}, new Date(NOW.getTime() + 89 * DAY_MS));
    world.clock.advance(30 * DAY_MS);
    expect(await grantSweep(world).execute()).toMatchObject({ idle: 0 });
    world.clock.advance(1);
    expect(await grantSweep(world).execute()).toMatchObject({ idle: 1 });
    expect(await world.grants.findById(grant.id)).toMatchObject({ state: 'REVOKED', revokedReason: 'IDLE' });
    const notices = await world.notifications.listForUser(USER, { unreadOnly: false, limit: 10 });
    expect(notices.map((notice) => notice.kind)).toEqual(['AGENT_IDLE_REVOKED']);
  });

  it('resumes a grant paused for its quota once its UTC day is over, and audits it', async () => {
    const world = await oauthWorld();
    const { grant } = await connectedAgent(world);
    await world.endAgentGrant.pause(grant.id, 'QUOTA', { actorId: null });
    expect(await grantSweep(world).execute()).toMatchObject({ resumed: 0 });
    world.clock.set(new Date(Math.floor(NOW.getTime() / DAY_MS) * DAY_MS + DAY_MS));
    world.events.published.length = 0;
    expect(await grantSweep(world).execute()).toMatchObject({ resumed: 1 });
    expect(await world.grants.findById(grant.id)).toMatchObject({ state: 'ACTIVE', pauseReason: null });
    expect(world.events.published).toEqual(
      grant.liveProjectIds().map((projectId) => ({ projectId: projectId.value, event: { type: 'agents-changed' } })),
    );
    const entries = await world.auditLogs.findAll();
    expect(entries.map((entry) => entry.action)).toContain(AUDIT_AGENT_GRANT_RESUMED);
  });

  it('never resumes a grant its user paused', async () => {
    const world = await oauthWorld();
    const { grant } = await connectedAgent(world);
    await world.endAgentGrant.pause(grant.id, 'USER', { actorId: USER });
    world.clock.advance(2 * DAY_MS);
    expect(await grantSweep(world).execute()).toMatchObject({ resumed: 0 });
    expect(await world.grants.findById(grant.id)).toMatchObject({ state: 'PAUSED', pauseReason: 'USER' });
  });
});
