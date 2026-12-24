import {
  AgentOAuthError,
  AgentRefusedError,
  AgentRequestRefusedError,
  AUDIT_AGENT_TOKEN_REFRESHED,
  AUDIT_AGENT_TOKEN_REUSE_DETECTED,
  AUDIT_AGENT_TOKEN_REVOKED,
  hashCredential,
} from '../../../src';
import {
  CLIENT_SECRET,
  connectedAgent,
  NOW,
  oauthWorld,
  PROJECT,
  USER,
} from './oauth-world';
import type { OAuthWorld } from './oauth-world';

/**
 * Reads whether a use case succeeded, so an awaited result is not dereferenced inline.
 *
 * @param result - The result.
 * @param result.success - Whether it succeeded.
 * @returns Its `success` flag.
 */
function succeeded(result: { success: boolean }): boolean {
  return result.success;
}

/**
 * Lists the audit actions recorded so far, oldest first.
 *
 * @param world - The server.
 * @returns The action names.
 */
async function auditActions(world: OAuthWorld): Promise<string[]> {
  const entries = await world.auditLogs.findAll();
  return entries.map((entry) => entry.action);
}

/**
 * Names the error of a failed result.
 *
 * @param result - The result.
 * @returns The OAuth code, the refusal reason prefixed with `refused:`, the error name, or `success`.
 */
function failure(result: { success: boolean }): string {
  const error: unknown = 'error' in result ? result.error : undefined;
  if (error instanceof AgentOAuthError) return error.code;
  if (error instanceof AgentRefusedError) return `refused:${error.refusal.reason}`;
  if (error instanceof Error) return error.name;
  return 'success';
}

const PUBLIC = { clientId: 'public-agent', clientSecret: null };
const CONFIDENTIAL = { clientId: 'confidential-agent', clientSecret: CLIENT_SECRET };

const refresh = (world: OAuthWorld, refreshToken: string) =>
  world.refresh.execute({ credentials: PUBLIC, refreshToken });

/**
 * Presents an access token where it is valid.
 *
 * @param world - The server.
 * @param accessToken - The access token.
 * @returns The authentication result.
 */
async function call(world: OAuthWorld, accessToken: string) {
  return world.authenticate.execute({ accessToken, audience: 'MCP' });
}

describe('renewing tokens', () => {
  it('replaces the refresh token in the same family and audits the renewal', async () => {
    const world = await oauthWorld();
    const { tokens } = await connectedAgent(world);
    const renewed = await refresh(world, tokens.refreshToken);
    expect(renewed.success).toBe(true);
    if (!renewed.success) return;
    const before = await world.tokens.findByHash(hashCredential(tokens.accessToken));
    const after = await world.tokens.findByHash(hashCredential(renewed.value.refreshToken));
    expect(after?.familyId).toBe(before?.familyId);
    expect(after?.audience).toBe('MCP');
    expect(await auditActions(world)).toContain(AUDIT_AGENT_TOKEN_REFRESHED);
  });

  it('revokes the grant when a replaced refresh token is presented again, and audits the reuse', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    const renewed = await refresh(world, tokens.refreshToken);
    expect(failure(await refresh(world, tokens.refreshToken))).toBe('invalid_grant');
    expect(await world.grants.findById(grant.id)).toMatchObject({ state: 'REVOKED', revokedReason: 'REFRESH_REUSE' });
    expect(renewed.success && (await world.tokens.findByHash(hashCredential(renewed.value.accessToken)))).toBeNull();
    expect(await auditActions(world)).toContain(AUDIT_AGENT_TOKEN_REUSE_DETECTED);
  });

  it('lets one of two concurrent renewals win and treats the other as reuse', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    const results = await Promise.all([refresh(world, tokens.refreshToken), refresh(world, tokens.refreshToken)]);
    expect(results.filter((result) => result.success)).toHaveLength(1);
    expect(await world.grants.findById(grant.id)).toMatchObject({ revokedReason: 'REFRESH_REUSE' });
  });

  it('refuses a paused grant without spending the refresh token, and renews once resumed', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    await world.endAgentGrant.pause(grant.id, 'USER', { actorId: USER });
    expect(failure(await refresh(world, tokens.refreshToken))).toBe('temporarily_unavailable');
    const paused = await world.grants.findById(grant.id);
    if (paused === null) throw new Error('missing grant');
    await world.grants.save(paused.resume(NOW));
    expect(succeeded(await refresh(world, tokens.refreshToken))).toBe(true);
  });

  it('refuses a client suspended since, an access token presented as refresh token, and another client', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    expect(failure(await refresh(world, tokens.accessToken))).toBe('invalid_grant');
    expect(failure(await world.refresh.execute({ credentials: CONFIDENTIAL, refreshToken: tokens.refreshToken }))).toBe('invalid_grant');
    expect(await world.grants.findById(grant.id)).toMatchObject({ state: 'ACTIVE' });
    const client = await world.clients.findByClientId('public-agent');
    if (client === null) throw new Error('missing client');
    await world.clients.save(client.suspend(NOW));
    expect(failure(await refresh(world, tokens.refreshToken))).toBe('unauthorized_client');
  });

  it('refuses while agents are off on the instance', async () => {
    const world = await oauthWorld();
    const { tokens } = await connectedAgent(world);
    await world.settings.setMode('off');
    expect(failure(await refresh(world, tokens.refreshToken))).toBe('refused:instance_setting');
  });
});

describe('revoking a token', () => {
  it('revokes the whole grant when its refresh token is revoked', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    expect(succeeded(await world.revoke.execute({ credentials: PUBLIC, token: tokens.refreshToken }))).toBe(true);
    expect(await world.grants.findById(grant.id)).toMatchObject({ state: 'REVOKED', revokedReason: 'TOKEN_REVOKED' });
    expect(await world.tokens.findByHash(hashCredential(tokens.accessToken))).toBeNull();
  });

  it('revokes only the access token when it is the one presented, and audits it', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    await world.revoke.execute({ credentials: PUBLIC, token: tokens.accessToken });
    expect(await world.tokens.findByHash(hashCredential(tokens.accessToken))).toBeNull();
    expect(await world.grants.findById(grant.id)).toMatchObject({ state: 'ACTIVE' });
    expect(await auditActions(world)).toContain(AUDIT_AGENT_TOKEN_REVOKED);
  });

  it('closes at once the event streams opened with the revoked access token, and leaves the others', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    const stored = await world.tokens.findByHash(hashCredential(tokens.accessToken));
    if (stored === null) throw new Error('expected the access token');
    const closed: string[] = [];
    const register = (id: string, tokenIds: readonly string[]) =>
      world.streams.tryRegister(
        {
          id,
          grantId: grant.id,
          userId: grant.userId,
          projectId: PROJECT,
          agentClientId: grant.agentClientId,
          credentials: tokenIds.map((tokenId) => ({ tokenId, expiresAt: new Date(NOW.getTime() + 3_600_000) })),
          close: (reason) => closed.push(`${id}:${reason}`),
        },
        10,
      );
    register('opened-with-it', [stored.id]);
    register('exchanged-from-it', ['exchanged-token', stored.id]);
    register('another-token', ['another-token']);

    await world.revoke.execute({ credentials: PUBLIC, token: tokens.accessToken });

    expect(closed.toSorted()).toEqual(['exchanged-from-it:grant_state', 'opened-with-it:grant_state']);
  });

  it('answers success and changes nothing for an unknown token or another client’s token', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    expect(succeeded(await world.revoke.execute({ credentials: PUBLIC, token: 'unknown' }))).toBe(true);
    expect(succeeded(await world.revoke.execute({ credentials: CONFIDENTIAL, token: tokens.refreshToken }))).toBe(true);
    expect(await world.grants.findById(grant.id)).toMatchObject({ state: 'ACTIVE' });
  });

  it('refuses a client that fails to authenticate', async () => {
    const world = await oauthWorld();
    const result = await world.revoke.execute({ credentials: { clientId: 'confidential-agent', clientSecret: 'wrong' }, token: 'x' });
    expect(failure(result)).toBe('invalid_client');
  });

  it('stays available while agents are off', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    await world.settings.setMode('off');
    await world.revoke.execute({ credentials: PUBLIC, token: tokens.refreshToken });
    expect(await world.grants.findById(grant.id)).toMatchObject({ state: 'REVOKED' });
  });
});

describe('authenticating an agent request', () => {
  it('accepts a live access token and records the use', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    world.clock.advance(120_000);
    const result = await call(world, tokens.accessToken);
    expect(result.success && result.value.principal.grantId.equals(grant.id)).toBe(true);
    expect(await world.grants.findById(grant.id)).toMatchObject({ lastUsedAt: new Date(NOW.getTime() + 120_000) });
  });

  it('answers the same invalid-token error for an unknown, expired, refresh or other-interface token', async () => {
    const world = await oauthWorld();
    const { tokens } = await connectedAgent(world);
    expect(failure(await call(world, 'unknown'))).toBe('InvalidAgentTokenError');
    expect(failure(await call(world, tokens.refreshToken))).toBe('InvalidAgentTokenError');
    const other = await world.authenticate.execute({ accessToken: tokens.accessToken, audience: 'AGENT_API' });
    expect(failure(other)).toBe('InvalidAgentTokenError');
    world.clock.advance(600_000);
    expect(failure(await call(world, tokens.accessToken))).toBe('InvalidAgentTokenError');
  });

  it('refuses a paused grant with its state, and a client no longer approved', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    await world.endAgentGrant.pause(grant.id, 'USER', { actorId: USER });
    expect(failure(await call(world, tokens.accessToken))).toBe('refused:grant_state');
    const paused = await world.grants.findById(grant.id);
    if (paused === null) throw new Error('missing grant');
    await world.grants.save(paused.resume(NOW));
    const client = await world.clients.findByClientId('public-agent');
    if (client === null) throw new Error('missing client');
    await world.clients.save(client.suspend(NOW));
    expect(failure(await call(world, tokens.accessToken))).toBe('refused:client_not_allowed');
  });

  it('refuses every request while agents are off on the instance', async () => {
    const world = await oauthWorld();
    const { tokens } = await connectedAgent(world);
    await world.settings.setMode('off');
    expect(failure(await call(world, tokens.accessToken))).toBe('refused:instance_setting');
    await world.settings.setMode('on');
    expect(succeeded(await call(world, tokens.accessToken))).toBe(true);
  });

  it('names the grant and client of a refused request, so it can still be counted', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    await world.endAgentGrant.pause(grant.id, 'USER', { actorId: USER });
    const result = await call(world, tokens.accessToken);
    const error = result.success ? null : result.error;
    expect(error).toBeInstanceOf(AgentRequestRefusedError);
    if (!(error instanceof AgentRequestRefusedError)) return;
    expect(error.grantId.equals(grant.id)).toBe(true);
    expect(error.clientId.equals(grant.agentClientId)).toBe(true);
  });

  it('refuses a revoked grant’s token', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    await world.endAgentGrant.revoke(grant.id, 'USER', { actorId: USER });
    expect(failure(await call(world, tokens.accessToken))).toBe('InvalidAgentTokenError');
  });
});
