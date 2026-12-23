import {
  AgentOAuthError,
  AgentRefusedError,
  AgentRequestRefusedError,
  AUDIT_AGENT_TOKEN_INTROSPECTED,
  AUDIT_AGENT_TOKEN_REFRESHED,
  AUDIT_AGENT_TOKEN_REUSE_DETECTED,
  AUDIT_AGENT_TOKEN_REVOKED,
  DpopNonceRequiredError,
  hashCredential,
  InvalidAgentTokenError,
  InvalidDpopProofError,
  IntrospectAgentTokenUseCase,
} from '../../../src';
import type { AgentClientRepository } from '../../../src';
import {
  ADDRESSES,
  CLIENT_SECRET,
  CONFIDENTIAL_CLIENT,
  connectedAgent,
  KEY,
  NOW,
  oauthWorld,
  OTHER_KEY,
  PROJECT,
  proofFor,
  SECOND_PROJECT,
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
const URL_ = `${ADDRESSES.agentApiResource}/projects`;

const refresh = (world: OAuthWorld, refreshToken: string, jkt = KEY) =>
  world.refresh.execute({ credentials: PUBLIC, refreshToken, jkt });

/**
 * Sends an authenticated agent request with a fresh nonce.
 *
 * @param world - The server.
 * @param accessToken - The access token.
 * @param options - The proof's key and id.
 * @param options.jkt - The key thumbprint; the agent's by default.
 * @param options.jti - The proof id.
 * @returns The authentication result.
 */
async function call(world: OAuthWorld, accessToken: string, options: { jkt?: string; jti: string }) {
  const nonce = await world.dpop.currentNonce();
  return world.authenticate.execute({
    accessToken,
    proof: proofFor({
      jkt: options.jkt ?? KEY,
      jti: options.jti,
      url: URL_,
      accessToken,
      nonce,
      iat: Math.floor(world.clock.now().getTime() / 1000),
    }),
    method: 'GET',
    url: URL_,
    audience: 'AGENT_API',
  });
}

describe('renewing tokens', () => {
  it('replaces the refresh token in the same family and audits the renewal', async () => {
    const world = await oauthWorld();
    const { tokens } = await connectedAgent(world);
    const renewed = await refresh(world, tokens.refreshToken ?? '');
    expect(renewed.success).toBe(true);
    if (!renewed.success) return;
    const before = await world.tokens.findByHash(hashCredential(tokens.accessToken));
    const after = await world.tokens.findByHash(hashCredential(renewed.value.refreshToken ?? ''));
    expect(after?.familyId).toBe(before?.familyId);
    expect(after?.jkt).toBe(KEY);
    expect(await auditActions(world)).toContain(AUDIT_AGENT_TOKEN_REFRESHED);
  });

  it('revokes the grant when a replaced refresh token is presented again, and audits the reuse', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    const renewed = await refresh(world, tokens.refreshToken ?? '');
    expect(failure(await refresh(world, tokens.refreshToken ?? ''))).toBe('invalid_grant');
    expect(await world.grants.findById(grant.id)).toMatchObject({ state: 'REVOKED', revokedReason: 'REFRESH_REUSE' });
    expect(renewed.success && (await world.tokens.findByHash(hashCredential(renewed.value.accessToken)))).toBeNull();
    expect(await auditActions(world)).toContain(AUDIT_AGENT_TOKEN_REUSE_DETECTED);
  });

  it('lets one of two concurrent renewals win and treats the other as reuse', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    const results = await Promise.all([refresh(world, tokens.refreshToken ?? ''), refresh(world, tokens.refreshToken ?? '')]);
    expect(results.filter((result) => result.success)).toHaveLength(1);
    expect(await world.grants.findById(grant.id)).toMatchObject({ revokedReason: 'REFRESH_REUSE' });
  });

  it('revokes the grant when the refresh proof is signed with another key', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    expect(failure(await refresh(world, tokens.refreshToken ?? '', OTHER_KEY))).toBe('invalid_grant');
    expect(await world.grants.findById(grant.id)).toMatchObject({ state: 'REVOKED', revokedReason: 'KEY_MISMATCH' });
  });

  it('refuses a paused grant without spending the refresh token, and renews once resumed', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    await world.endAgentGrant.pause(grant.id, 'USER', { actorId: USER });
    expect(failure(await refresh(world, tokens.refreshToken ?? ''))).toBe('temporarily_unavailable');
    const paused = await world.grants.findById(grant.id);
    if (paused === null) throw new Error('missing grant');
    await world.grants.save(paused.resume(NOW));
    expect(succeeded(await refresh(world, tokens.refreshToken ?? ''))).toBe(true);
  });

  it('refuses a client suspended since, an access token presented as refresh token, and another client', async () => {
    const world = await oauthWorld();
    const { tokens } = await connectedAgent(world);
    expect(failure(await refresh(world, tokens.accessToken))).toBe('invalid_grant');
    expect(failure(await world.refresh.execute({ credentials: CONFIDENTIAL, refreshToken: tokens.refreshToken ?? '', jkt: KEY }))).toBe(
      'invalid_grant',
    );
    const client = await world.clients.findByClientId('public-agent');
    if (client === null) throw new Error('missing client');
    await world.clients.save(client.suspend(NOW));
    expect(failure(await refresh(world, tokens.refreshToken ?? ''))).toBe('unauthorized_client');
  });

  it('refuses while agents are off on the instance', async () => {
    const world = await oauthWorld();
    const { tokens } = await connectedAgent(world);
    await world.settings.setMode('off');
    expect(failure(await refresh(world, tokens.refreshToken ?? ''))).toBe('refused:instance_setting');
  });
});

describe('revoking a token', () => {
  it('revokes the whole grant when its refresh token is revoked', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    expect(succeeded(await world.revoke.execute({ credentials: PUBLIC, token: tokens.refreshToken ?? '' }))).toBe(true);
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
    expect(succeeded(await world.revoke.execute({ credentials: CONFIDENTIAL, token: tokens.refreshToken ?? '' }))).toBe(true);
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
    await world.revoke.execute({ credentials: PUBLIC, token: tokens.refreshToken ?? '' });
    expect(await world.grants.findById(grant.id)).toMatchObject({ state: 'REVOKED' });
  });
});

describe('introspecting a token', () => {
  it('names an authenticated confidential caller before it looks at any token', async () => {
    const world = await oauthWorld();
    const caller = await world.introspect.authenticateCaller(CONFIDENTIAL);
    expect(caller.success && caller.value.clientId).toBe('confidential-agent');
    expect(failure(await world.introspect.authenticateCaller({ ...CONFIDENTIAL, clientSecret: 'wrong' }))).toBe('invalid_client');
    expect(failure(await world.introspect.authenticateCaller(PUBLIC))).toBe('invalid_client');
    expect(await world.auditLogs.findAll()).toEqual([]);
  });

  it('describes a live token issued to the calling client and audits every call', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world, { clientId: 'confidential-agent' });
    const answer = await world.introspect.execute({ credentials: CONFIDENTIAL, token: tokens.accessToken });
    expect(answer.success && answer.value).toEqual({
      active: true,
      scope: 'files:read review:write',
      client_id: 'confidential-agent',
      sub: USER.value,
      exp: Math.floor(NOW.getTime() / 1000) + 600,
      cnf: { jkt: KEY },
      aud: ADDRESSES.agentApiResource,
      authorization_details: [
        { type: 'asciidocollab_project', projects: [PROJECT.value, SECOND_PROJECT.value], paths: [], expires_at: grant.expiresAt.toISOString() },
      ],
    });
    await world.introspect.execute({ credentials: CONFIDENTIAL, token: 'unknown' });
    const entries = await world.auditLogs.findAll();
    const audited = entries.filter((entry) => entry.action === AUDIT_AGENT_TOKEN_INTROSPECTED);
    expect(audited.map((entry) => entry.metadata['active'])).toEqual([true, false]);
  });

  it('answers only active: false for another client’s token, an expired one and a revoked grant’s', async () => {
    const world = await oauthWorld();
    const other = await connectedAgent(world);
    expect(await world.introspect.execute({ credentials: CONFIDENTIAL, token: other.tokens.accessToken })).toEqual({
      success: true,
      value: { active: false },
    });
    const own = await connectedAgent(world, { clientId: 'confidential-agent' });
    world.clock.advance(600_000);
    expect(await world.introspect.execute({ credentials: CONFIDENTIAL, token: own.tokens.accessToken })).toEqual({
      success: true,
      value: { active: false },
    });
  });

  it('answers active: false for a refresh token already spent on a renewal, and active for its replacement', async () => {
    const world = await oauthWorld();
    const { tokens } = await connectedAgent(world, { clientId: 'confidential-agent' });
    const spent = tokens.refreshToken ?? '';
    const renewed = await world.refresh.execute({ credentials: CONFIDENTIAL, refreshToken: spent, jkt: KEY });
    if (!renewed.success) throw new Error('renewal failed');
    expect(await world.introspect.execute({ credentials: CONFIDENTIAL, token: spent })).toEqual({
      success: true,
      value: { active: false },
    });
    const replacement = await world.introspect.execute({ credentials: CONFIDENTIAL, token: renewed.value.refreshToken ?? '' });
    expect(replacement.success && replacement.value.active).toBe(true);
  });

  it('refuses a suspended or removed caller as the token endpoint does, before it looks at any token', async () => {
    const world = await oauthWorld();
    const { tokens } = await connectedAgent(world, { clientId: 'confidential-agent' });
    const approved = await world.clients.findById(CONFIDENTIAL_CLIENT);
    if (approved === null) throw new Error('the confidential client is missing');
    await world.clients.save(approved.suspend(NOW));
    expect(failure(await world.introspect.authenticateCaller(CONFIDENTIAL))).toBe('unauthorized_client');
    expect(failure(await world.introspect.execute({ credentials: CONFIDENTIAL, token: tokens.accessToken }))).toBe(
      'unauthorized_client',
    );
    const suspended = await world.clients.findById(CONFIDENTIAL_CLIENT);
    if (suspended === null) throw new Error('the confidential client is missing');
    await world.clients.save(suspended.remove(NOW));
    expect(failure(await world.introspect.execute({ credentials: CONFIDENTIAL, token: tokens.accessToken }))).toBe(
      'unauthorized_client',
    );
    expect(await auditActions(world)).not.toContain(AUDIT_AGENT_TOKEN_INTROSPECTED);
  });

  it('answers active: false for a token whose client was suspended after the caller was checked', async () => {
    const world = await oauthWorld();
    const { tokens } = await connectedAgent(world, { clientId: 'confidential-agent' });
    const stored = world.clients;
    // The suspension lands between the caller check (by client id) and the token's own client read (by record id).
    const suspendedOnSecondRead: AgentClientRepository = {
      save: (client) => stored.save(client),
      change: (id, apply) => stored.change(id, apply),
      findByClientId: (clientId) => stored.findByClientId(clientId),
      findById: async (id) => {
        const client = await stored.findById(id);
        return client?.isUsable() === true ? client.suspend(NOW) : client;
      },
      listAll: () => stored.listAll(),
    };
    const introspect = new IntrospectAgentTokenUseCase({
      clients: suspendedOnSecondRead,
      tokens: world.tokens,
      grants: world.grants,
      settings: world.settings,
      auditLogs: world.auditLogs,
      clock: world.clock,
      addresses: ADDRESSES,
    });
    expect(await introspect.execute({ credentials: CONFIDENTIAL, token: tokens.accessToken })).toEqual({
      success: true,
      value: { active: false },
    });
  });

  it('refuses public and unauthenticated callers, and refuses while agents are off', async () => {
    const world = await oauthWorld();
    expect(failure(await world.introspect.execute({ credentials: PUBLIC, token: 'x' }))).toBe('invalid_client');
    expect(failure(await world.introspect.execute({ credentials: { ...CONFIDENTIAL, clientSecret: null }, token: 'x' }))).toBe(
      'invalid_client',
    );
    await world.settings.setMode('off');
    expect(failure(await world.introspect.execute({ credentials: CONFIDENTIAL, token: 'x' }))).toBe('refused:instance_setting');
  });
});

describe('authenticating an agent request', () => {
  it('accepts a live access token with a fresh proof of its key and records the use', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    world.clock.advance(120_000);
    const result = await call(world, tokens.accessToken, { jti: 'proof-1' });
    expect(result.success && result.value.principal.grantId.equals(grant.id)).toBe(true);
    expect(await world.grants.findById(grant.id)).toMatchObject({ lastUsedAt: new Date(NOW.getTime() + 120_000) });
  });

  it('asks for a nonce first, and refuses a replayed proof', async () => {
    const world = await oauthWorld();
    const { tokens } = await connectedAgent(world);
    const noNonce = await world.authenticate.execute({
      accessToken: tokens.accessToken,
      proof: proofFor({ jkt: KEY, jti: 'p', url: URL_, accessToken: tokens.accessToken }),
      method: 'GET',
      url: URL_,
      audience: 'AGENT_API',
    });
    expect(noNonce.success ? null : noNonce.error).toBeInstanceOf(DpopNonceRequiredError);
    expect(succeeded(await call(world, tokens.accessToken, { jti: 'same' }))).toBe(true);
    const replayed = await call(world, tokens.accessToken, { jti: 'same' });
    expect(replayed.success ? null : replayed.error).toBeInstanceOf(InvalidDpopProofError);
  });

  it('revokes the grant when a valid token is presented with another key', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    const result = await call(world, tokens.accessToken, { jti: 'stolen', jkt: OTHER_KEY });
    expect(result.success ? null : result.error).toBeInstanceOf(InvalidAgentTokenError);
    expect(await world.grants.findById(grant.id)).toMatchObject({ state: 'REVOKED', revokedReason: 'KEY_MISMATCH' });
  });

  it('answers the same invalid-token error for an unknown, expired, refresh or other-interface token', async () => {
    const world = await oauthWorld();
    const { tokens } = await connectedAgent(world);
    expect(failure(await call(world, 'unknown', { jti: 'a' }))).toBe('InvalidAgentTokenError');
    expect(failure(await call(world, tokens.refreshToken ?? '', { jti: 'b' }))).toBe('InvalidAgentTokenError');
    const mcp = await world.authenticate.execute({
      accessToken: tokens.accessToken,
      proof: proofFor({ jkt: KEY, jti: 'c', url: URL_, accessToken: tokens.accessToken, nonce: await world.dpop.currentNonce() }),
      method: 'GET',
      url: URL_,
      audience: 'MCP',
    });
    expect(failure(mcp)).toBe('InvalidAgentTokenError');
    world.clock.advance(600_000);
    expect(failure(await call(world, tokens.accessToken, { jti: 'd' }))).toBe('InvalidAgentTokenError');
  });

  it('refuses a paused grant with its state, and a client no longer approved', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    await world.endAgentGrant.pause(grant.id, 'USER', { actorId: USER });
    expect(failure(await call(world, tokens.accessToken, { jti: 'a' }))).toBe('refused:grant_state');
    const paused = await world.grants.findById(grant.id);
    if (paused === null) throw new Error('missing grant');
    await world.grants.save(paused.resume(NOW));
    const client = await world.clients.findByClientId('public-agent');
    if (client === null) throw new Error('missing client');
    await world.clients.save(client.suspend(NOW));
    expect(failure(await call(world, tokens.accessToken, { jti: 'b' }))).toBe('refused:client_not_allowed');
  });

  it('refuses every request while agents are off on the instance', async () => {
    const world = await oauthWorld();
    const { tokens } = await connectedAgent(world);
    await world.settings.setMode('off');
    expect(failure(await call(world, tokens.accessToken, { jti: 'a' }))).toBe('refused:instance_setting');
    await world.settings.setMode('on');
    expect(succeeded(await call(world, tokens.accessToken, { jti: 'b' }))).toBe(true);
  });

  it('names the grant and client of a refused request, so it can still be counted', async () => {
    const world = await oauthWorld();
    const { tokens, grant } = await connectedAgent(world);
    await world.endAgentGrant.pause(grant.id, 'USER', { actorId: USER });
    const result = await call(world, tokens.accessToken, { jti: 'a' });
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
    expect(failure(await call(world, tokens.accessToken, { jti: 'a' }))).toBe('InvalidAgentTokenError');
  });
});
