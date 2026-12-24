import {
  AgentOAuthError,
  AgentRefusedError,
  AUDIT_AGENT_TOKEN_ISSUED,
  hashCredential,
  InvalidAgentTokenError,
} from '../../../src';
import { ADDRESSES, connectedAgent, EXCHANGED_TOKEN_TTL_MS, NOW, oauthWorld, USER } from './oauth-world';
import type { OAuthWorld } from './oauth-world';

/**
 * Names the error of a failed result.
 *
 * @param result - The result.
 * @param result.success - Whether it succeeded.
 * @returns The OAuth code, the refusal reason prefixed with `refused:`, `invalid_token`, or `success`.
 */
function failure(result: { success: boolean }): string {
  const error: unknown = 'error' in result ? result.error : undefined;
  if (error instanceof AgentOAuthError) return error.code;
  if (error instanceof AgentRefusedError) return `refused:${error.refusal.reason}`;
  if (error instanceof InvalidAgentTokenError) return 'invalid_token';
  return 'success';
}

/**
 * Connects an agent to the MCP server: consent for the MCP resource, then the code exchange.
 *
 * @param world - The server.
 * @returns The MCP access token and the grant.
 */
async function mcpAgent(world: OAuthWorld) {
  const { tokens, grant } = await connectedAgent(world);
  return { mcpToken: tokens.accessToken, grant };
}

/**
 * Asks for an exchange as the MCP server does.
 *
 * @param world - The server.
 * @param mcpToken - The subject token.
 * @returns The use case's result.
 */
async function exchange(world: OAuthWorld, mcpToken: string) {
  return world.exchangeMcp.execute({ token: mcpToken });
}

/**
 * Authenticates an agent-interface request made with an exchanged token.
 *
 * @param world - The server.
 * @param accessToken - The exchanged token.
 * @returns The authentication result.
 */
async function callAgentApi(world: OAuthWorld, accessToken: string) {
  return world.authenticate.execute({ accessToken, audience: 'AGENT_API' });
}

describe('ExchangeMcpTokenUseCase', () => {
  it('issues an agent-interface token for the same grant, and nothing that renews it', async () => {
    const world = await oauthWorld();
    const { mcpToken, grant } = await mcpAgent(world);

    const result = await exchange(world, mcpToken);

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.expiresIn).toBe(EXCHANGED_TOKEN_TTL_MS / 1000);
    expect(Object.keys(result.value).toSorted()).toEqual(['accessToken', 'expiresIn', 'personId']);
    expect(result.value.personId).toEqual(USER);
    const stored = await world.tokens.findByHash(hashCredential(result.value.accessToken));
    const subject = await world.tokens.findByHash(hashCredential(mcpToken));
    expect(stored).toEqual(
      expect.objectContaining({ kind: 'ACCESS', audience: 'AGENT_API', subjectTokenId: subject?.id }),
    );
    expect(stored?.grantId.equals(grant.id)).toBe(true);
  });

  it('gives a token the agent interface accepts, marked as coming through MCP', async () => {
    const world = await oauthWorld();
    const { mcpToken, grant } = await mcpAgent(world);
    const issued = await exchange(world, mcpToken);
    if (!issued.success) throw new Error('exchange failed');

    const authenticated = await callAgentApi(world, issued.value.accessToken);

    expect(authenticated.success).toBe(true);
    if (!authenticated.success) return;
    expect(authenticated.value.grant.id.equals(grant.id)).toBe(true);
    expect(authenticated.value.via).toBe('mcp');
  });

  it('never lets the exchanged token outlive the MCP token it came from', async () => {
    const world = await oauthWorld();
    const { mcpToken } = await mcpAgent(world);
    world.clock.advance(8 * 60_000);

    const result = await exchange(world, mcpToken);

    expect(result.success).toBe(true);
    if (result.success) expect(result.value.expiresIn).toBe(120);
  });

  it('revokes the exchanged token with the MCP token', async () => {
    const world = await oauthWorld();
    const { mcpToken } = await mcpAgent(world);
    const issued = await exchange(world, mcpToken);
    if (!issued.success) throw new Error('exchange failed');

    await world.revoke.execute({ credentials: { clientId: 'public-agent', clientSecret: null }, token: mcpToken });

    expect(await world.tokens.findByHash(hashCredential(issued.value.accessToken))).toBeNull();
    const call = await callAgentApi(world, issued.value.accessToken);
    expect(call.success).toBe(false);
  });

  it('records the issue as coming through MCP', async () => {
    const world = await oauthWorld();
    const { mcpToken, grant } = await mcpAgent(world);

    await exchange(world, mcpToken);

    const entries = await world.auditLogs.findAll();
    const last = entries.at(-1);
    expect(last?.action).toBe(AUDIT_AGENT_TOKEN_ISSUED);
    expect(last?.metadata).toEqual(
      expect.objectContaining({ via: 'mcp', grantId: grant.id.value, resource: ADDRESSES.agentApiResource }),
    );
  });

  it('refuses a subject token that is not an access token for the MCP server', async () => {
    const world = await oauthWorld();
    const { mcpToken } = await mcpAgent(world);
    const issued = await exchange(world, mcpToken);
    if (!issued.success) throw new Error('exchange failed');
    const second = await connectedAgent(world);

    for (const subject of [issued.value.accessToken, second.tokens.refreshToken, 'not-a-token']) {
      const result = await exchange(world, subject);
      expect(failure(result)).toBe('invalid_token');
    }
  });

  it('refuses an expired MCP token', async () => {
    const world = await oauthWorld();
    const { mcpToken } = await mcpAgent(world);
    world.clock.advance(10 * 60_000);

    const result = await exchange(world, mcpToken);

    expect(failure(result)).toBe('invalid_token');
  });

  it('refuses a token whose grant was revoked or expired, or whose client is no longer approved', async () => {
    const revoked = await oauthWorld();
    const first = await mcpAgent(revoked);
    await revoked.grants.save(first.grant.revoke('USER', NOW));
    expect(failure(await exchange(revoked, first.mcpToken))).toBe('invalid_token');

    const suspended = await oauthWorld();
    const second = await mcpAgent(suspended);
    const client = await suspended.clients.findByClientId('public-agent');
    if (client === null) throw new Error('missing client');
    await suspended.clients.save(client.suspend(NOW));
    expect(failure(await exchange(suspended, second.mcpToken))).toBe('invalid_token');
  });

  it('refuses while the grant is paused, and while agents are off on the instance', async () => {
    const world = await oauthWorld();
    const { mcpToken, grant } = await mcpAgent(world);
    await world.grants.save(grant.pause('USER', NOW));

    const paused = await exchange(world, mcpToken);
    await world.settings.setMode('off');
    const off = await exchange(world, mcpToken);

    expect(failure(paused)).toBe('temporarily_unavailable');
    expect(failure(off)).toBe('refused:instance_setting');
  });
});
