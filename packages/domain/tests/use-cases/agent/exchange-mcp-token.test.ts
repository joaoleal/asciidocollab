import {
  ACCESS_TOKEN_TYPE,
  AgentOAuthError,
  AgentRefusedError,
  AUDIT_AGENT_TOKEN_ISSUED,
  hashCredential,
} from '../../../src';
import { accessTokenHash, fakeDpopProof } from '../../ports/agent/fake-dpop-proof-verifier';
import { ADDRESSES, connectedAgent, EXCHANGED_TOKEN_TTL_MS, KEY, NOW, oauthWorld, OTHER_KEY } from './oauth-world';
import type { OAuthWorld } from './oauth-world';

/** Thumbprint of the MCP server's own key, to which exchanged tokens are bound. */
const MCP_SERVER_KEY = 'thumbprint-of-the-mcp-server-key';

/** The agent-interface URL a request with an exchanged token signs. */
const PROJECTS_URL = `${ADDRESSES.agentApiResource}/projects`;

/**
 * Names the error of a failed result.
 *
 * @param result - The result.
 * @param result.success - Whether it succeeded.
 * @returns The OAuth code, the refusal reason prefixed with `refused:`, or `success`.
 */
function failure(result: { success: boolean }): string {
  const error: unknown = 'error' in result ? result.error : undefined;
  if (error instanceof AgentOAuthError) return error.code;
  if (error instanceof AgentRefusedError) return `refused:${error.refusal.reason}`;
  return 'success';
}

/**
 * Writes the proof an agent sends with an MCP request.
 *
 * @param mcpToken - The MCP token it carries.
 * @param overrides - Claims to change.
 * @returns The proof.
 */
function mcpProof(mcpToken: string, overrides: Partial<Parameters<typeof fakeDpopProof>[0]> = {}): string {
  return fakeDpopProof({
    jkt: KEY,
    jti: 'mcp-request-1',
    htm: 'POST',
    htu: ADDRESSES.mcpResource,
    iat: Math.floor(NOW.getTime() / 1000),
    ath: accessTokenHash(mcpToken),
    ...overrides,
  });
}

/**
 * Connects an agent to the MCP server: consent for the MCP resource, then the code exchange.
 *
 * @param world - The server.
 * @returns The MCP access token and the grant.
 */
async function mcpAgent(world: OAuthWorld) {
  const { tokens, grant } = await connectedAgent(world, { resource: ADDRESSES.mcpResource });
  return { mcpToken: tokens.accessToken, grant };
}

/**
 * Asks for an exchange as the MCP server does.
 *
 * @param world - The server.
 * @param mcpToken - The subject token.
 * @param overrides - Parameters to change.
 * @returns The use case's result.
 */
async function exchange(world: OAuthWorld, mcpToken: string, overrides: Partial<Parameters<OAuthWorld['exchangeMcp']['execute']>[0]> = {}) {
  return world.exchangeMcp.execute({
    subjectToken: mcpToken,
    subjectTokenType: ACCESS_TOKEN_TYPE,
    resource: ADDRESSES.agentApiResource,
    subjectDpop: mcpProof(mcpToken),
    jkt: MCP_SERVER_KEY,
    ...overrides,
  });
}

/**
 * Authenticates an agent-interface request made with an exchanged token and the MCP server's key.
 *
 * @param world - The server.
 * @param accessToken - The exchanged token.
 * @param jti - The proof's id.
 * @returns The authentication result.
 */
async function callAgentApi(world: OAuthWorld, accessToken: string, jti = 'api-request-1') {
  const nonce = await world.dpop.currentNonce();
  return world.authenticate.execute({
    accessToken,
    proof: fakeDpopProof({
      jkt: MCP_SERVER_KEY,
      jti,
      htm: 'GET',
      htu: PROJECTS_URL,
      iat: Math.floor(world.clock.now().getTime() / 1000),
      ath: accessTokenHash(accessToken),
      nonce,
    }),
    method: 'GET',
    url: PROJECTS_URL,
    audience: 'AGENT_API',
  });
}

describe('ExchangeMcpTokenUseCase', () => {
  it('issues an agent-interface token for the same grant, bound to the caller key, without a refresh token', async () => {
    const world = await oauthWorld();
    const { mcpToken, grant } = await mcpAgent(world);

    const result = await exchange(world, mcpToken);

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.refreshToken).toBeNull();
    expect(result.value.expiresIn).toBe(EXCHANGED_TOKEN_TTL_MS / 1000);
    expect(result.value.scopes).toEqual(grant.scopes);
    const stored = await world.tokens.findByHash(hashCredential(result.value.accessToken));
    const subject = await world.tokens.findByHash(hashCredential(mcpToken));
    expect(stored).toEqual(
      expect.objectContaining({ kind: 'ACCESS', audience: 'AGENT_API', jkt: MCP_SERVER_KEY, subjectTokenId: subject?.id }),
    );
    expect(stored?.grantId.equals(grant.id)).toBe(true);
  });

  it('gives a token the agent interface accepts with the caller key, marked as coming through MCP', async () => {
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

    const result = await exchange(world, mcpToken, {
      subjectDpop: mcpProof(mcpToken, { iat: Math.floor(world.clock.now().getTime() / 1000) }),
    });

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
    const { tokens: agentApiTokens } = await connectedAgent(world);
    const { mcpToken } = await mcpAgent(world);
    const issued = await exchange(world, mcpToken);
    if (!issued.success) throw new Error('exchange failed');
    const second = await connectedAgent(world, { resource: ADDRESSES.mcpResource });
    const mcpRefresh = second.tokens.refreshToken ?? '';

    for (const subject of [agentApiTokens.accessToken, issued.value.accessToken, mcpRefresh, 'not-a-token']) {
      const result = await exchange(world, subject, { subjectDpop: mcpProof(subject, { jti: `jti-${subject}` }) });
      expect(failure(result)).toBe('invalid_grant');
    }
  });

  it('refuses an expired MCP token', async () => {
    const world = await oauthWorld();
    const { mcpToken } = await mcpAgent(world);
    world.clock.advance(10 * 60_000);

    const result = await exchange(world, mcpToken, {
      subjectDpop: mcpProof(mcpToken, { iat: Math.floor(world.clock.now().getTime() / 1000) }),
    });

    expect(failure(result)).toBe('invalid_grant');
  });

  it('refuses a resource other than the agent interface, and a subject that is not named an access token', async () => {
    const world = await oauthWorld();
    const { mcpToken } = await mcpAgent(world);

    const otherResource = await exchange(world, mcpToken, { resource: ADDRESSES.mcpResource });
    const otherType = await exchange(world, mcpToken, {
      subjectTokenType: 'urn:ietf:params:oauth:token-type:refresh_token',
      subjectDpop: mcpProof(mcpToken, { jti: 'mcp-request-2' }),
    });

    expect(failure(otherResource)).toBe('invalid_target');
    expect(failure(otherType)).toBe('invalid_request');
  });

  it('refuses a forwarded proof that is missing, for another address, for another token, too old or replayed', async () => {
    const world = await oauthWorld();
    const { mcpToken } = await mcpAgent(world);
    const accepted = await exchange(world, mcpToken);
    expect(accepted.success).toBe(true);

    const proofs: (string | null)[] = [
      null,
      mcpProof(mcpToken, { jti: 'p2', htu: `${ADDRESSES.issuer}/agent/v1/projects` }),
      mcpProof(mcpToken, { jti: 'p3', ath: accessTokenHash('another-token') }),
      mcpProof(mcpToken, { jti: 'p4', iat: Math.floor(NOW.getTime() / 1000) - 61 }),
      mcpProof(mcpToken),
    ];
    for (const subjectDpop of proofs) {
      expect(failure(await exchange(world, mcpToken, { subjectDpop }))).toBe('invalid_grant');
    }
  });

  it('accepts the proof of whichever request of the MCP transport it came with: a stream it opens or a session it ends', async () => {
    const world = await oauthWorld();
    const { mcpToken } = await mcpAgent(world);
    for (const [jti, htm] of [['get-1', 'GET'], ['delete-1', 'DELETE'], ['post-1', 'POST']]) {
      const exchanged = await exchange(world, mcpToken, { subjectDpop: mcpProof(mcpToken, { jti, htm }) });
      expect(exchanged.success).toBe(true);
    }
  });

  it('refuses the proof of a method the MCP transport does not use, and of a GET of another address', async () => {
    const world = await oauthWorld();
    const { mcpToken } = await mcpAgent(world);
    const proofs = [
      mcpProof(mcpToken, { jti: 'put-1', htm: 'PUT' }),
      mcpProof(mcpToken, { jti: 'patch-1', htm: 'PATCH' }),
      mcpProof(mcpToken, { jti: 'get-2', htm: 'GET', htu: `${ADDRESSES.issuer}/agent/v1/projects` }),
    ];
    for (const subjectDpop of proofs) {
      expect(failure(await exchange(world, mcpToken, { subjectDpop }))).toBe('invalid_grant');
    }
  });

  it('revokes the grant when the forwarded proof is signed by a key other than the MCP token holder', async () => {
    const world = await oauthWorld();
    const { mcpToken, grant } = await mcpAgent(world);

    const result = await exchange(world, mcpToken, { subjectDpop: mcpProof(mcpToken, { jkt: OTHER_KEY }) });

    expect(failure(result)).toBe('invalid_grant');
    const after = await world.grants.findById(grant.id);
    expect(after?.state).toBe('REVOKED');
  });

  it('refuses while the grant is paused, and while agents are off on the instance', async () => {
    const world = await oauthWorld();
    const { mcpToken, grant } = await mcpAgent(world);
    await world.grants.save(grant.pause('USER', NOW));

    const paused = await exchange(world, mcpToken);
    await world.settings.setMode('off');
    const off = await exchange(world, mcpToken, { subjectDpop: mcpProof(mcpToken, { jti: 'mcp-request-2' }) });

    expect(failure(paused)).toBe('temporarily_unavailable');
    expect(failure(off)).toBe('refused:instance_setting');
  });
});
