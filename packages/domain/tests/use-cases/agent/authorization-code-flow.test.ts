import { AGENT_GRANT_MAX_PATH_PATTERNS, AgentClientNotApprovedError, AgentOAuthError, AgentRefusedError, AUDIT_AGENT_CONSENT_DENIED, AUDIT_AGENT_GRANT_CREATED, AUDIT_AGENT_TOKEN_ISSUED, hashCredential } from '../../../src';
import type { ConsentDecision } from '../../../src';
import {
  ADDRESSES,
  authorizeQuery,
  CLIENT_SECRET,
  connectedAgent,
  DAY_MS,
  DISABLED_PROJECT,
  FOREIGN_PROJECT,
  NOW,
  oauthWorld,
  OTHER_USER,
  PROJECT,
  PUBLIC_CLIENT,
  REDIRECT_URI,
  SECOND_PROJECT,
  USER,
  VERIFIER,
} from './oauth-world';
import type { OAuthWorld } from './oauth-world';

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
 * Reads the OAuth error code of a failed result.
 *
 * @param result - The result.
 * @returns The code, or the refusal reason prefixed with `refused:`.
 */
function failure(result: { success: boolean }): string {
  const error: unknown = 'error' in result ? result.error : undefined;
  if (error instanceof AgentOAuthError) return error.code;
  if (error instanceof AgentRefusedError) return `refused:${error.refusal.reason}`;
  return 'success';
}

/**
 * Opens a consent request for the user.
 *
 * @param world - The server.
 * @param overrides - Authorization parameters to replace.
 * @returns The request id.
 */
async function open(world: OAuthWorld, overrides: Parameters<typeof authorizeQuery>[0] = {}): Promise<string> {
  const started = await world.startAuthorization.execute(authorizeQuery(overrides), USER);
  if (!started.success) throw new Error(started.error.message);
  return started.value.requestId;
}

/**
 * An approval of both allowed projects.
 *
 * @param requestId - The request id.
 * @param overrides - Fields to replace.
 * @returns The decision.
 */
function approval(requestId: string, overrides: Partial<ConsentDecision> = {}): ConsentDecision {
  return {
    requestId,
    userId: USER,
    approve: true,
    scopes: ['files:read', 'review:write'],
    projectIds: [PROJECT.value, SECOND_PROJECT.value],
    pathPatterns: [],
    expiresAt: new Date(NOW.getTime() + 30 * DAY_MS),
    allowRequestsFromEditors: false,
    ...overrides,
  };
}

/**
 * Approves and returns the code from the redirect.
 *
 * @param world - The server.
 * @param overrides - Authorization parameters to replace.
 * @returns The authorization code.
 */
async function codeFor(world: OAuthWorld, overrides: Parameters<typeof authorizeQuery>[0] = {}): Promise<string> {
  const decided = await world.decideConsent.execute(approval(await open(world, overrides)));
  if (!decided.success) throw new Error(decided.error.message);
  return new URL(decided.value.redirectTo).searchParams.get('code') ?? '';
}

const exchange = (world: OAuthWorld, code: string, overrides: Record<string, unknown> = {}) =>
  world.exchangeCode.execute({
    credentials: { clientId: 'public-agent', clientSecret: null },
    code,
    redirectUri: REDIRECT_URI,
    codeVerifier: VERIFIER,
    ...overrides,
  });

/**
 * Writes the authorization detail that asks for the project's paths.
 *
 * @param paths - The path patterns asked for.
 * @returns The `authorization_details` parameter.
 */
function asking(paths: string[]): string {
  return JSON.stringify([{ type: 'asciidocollab_project', projects: [PROJECT.value], paths }]);
}

/**
 * Tells whether a decision went through.
 *
 * @param result - The decision's answer.
 * @returns True on success.
 */
function succeeded(result: { success: boolean }): boolean {
  return result.success;
}

/** One more path pattern than a grant may hold. */
const TOO_MANY_PATTERNS = Array.from({ length: AGENT_GRANT_MAX_PATH_PATTERNS + 1 }, (_, index) => `docs/${index}/**`);

describe('starting an authorization', () => {
  it('validates a well-formed request and opens a consent request for the signed-in user only', async () => {
    const world = await oauthWorld();
    const started = await world.startAuthorization.execute(authorizeQuery(), USER);
    expect(started.success).toBe(true);
    if (!started.success) return;
    expect(started.value.request).toMatchObject({
      redirectUri: REDIRECT_URI,
      state: 'client-state',
      audience: 'MCP',
      scopes: ['files:read', 'review:write'],
      latestExpiry: new Date(NOW.getTime() + 90 * DAY_MS),
    });
    expect(await world.consentRequests.find(started.value.requestId, USER, NOW)).not.toBeNull();
    expect(await world.consentRequests.find(started.value.requestId, OTHER_USER, NOW)).toBeNull();
  });

  it.each([
    ['an unknown client', { clientId: 'nobody' }, 'invalid_client'],
    ['a missing client', { clientId: undefined }, 'invalid_client'],
    ['a redirect URI that is not registered exactly', { redirectUri: `${REDIRECT_URI}/other` }, 'invalid_redirect_uri'],
    ['a redirect URI with a different query', { redirectUri: `${REDIRECT_URI}?x=1` }, 'invalid_redirect_uri'],
    ['another response type', { responseType: 'token' }, 'unsupported_response_type'],
    ['no PKCE', { codeChallenge: undefined, codeChallengeMethod: undefined }, 'invalid_request'],
    ['the plain PKCE method', { codeChallengeMethod: 'plain' }, 'invalid_request'],
    ['a malformed challenge', { codeChallenge: 'short' }, 'invalid_request'],
    ['a resource of another server', { resource: 'https://evil.example.com/agent/v1' }, 'invalid_target'],
    ['the agent interface, which is internal', { resource: ADDRESSES.agentApiResource }, 'invalid_target'],
    ['an unknown scope', { scope: 'files:read admin' }, 'invalid_scope'],
    ['no scope', { scope: '' }, 'invalid_scope'],
    ['malformed authorization details', { authorizationDetails: '{"type":"x"}' }, 'invalid_authorization_details'],
    ['two authorization details', { authorizationDetails: '[{"type":"asciidocollab_project"},{"type":"asciidocollab_project"}]' }, 'invalid_authorization_details'],
    ['a project that is not an id', { authorizationDetails: '[{"type":"asciidocollab_project","projects":["x"]}]' }, 'invalid_authorization_details'],
    ['a lifetime past the instance maximum', { authorizationDetails: `[{"type":"asciidocollab_project","expires_in":${91 * 86_400}}]` }, 'invalid_authorization_details'],
  ])('refuses %s with an error that is never a redirect', async (_label, overrides, code) => {
    const world = await oauthWorld();
    const started = await world.startAuthorization.execute(authorizeQuery(overrides), USER);
    expect(failure(started)).toBe(code);
  });

  it('refuses a client not yet approved, and again when its request is decided', async () => {
    const world = await oauthWorld();
    const query = authorizeQuery({ clientId: 'pending-agent' });
    const started = await world.startAuthorization.execute(query, USER);
    expect(started.success ? null : started.error).toBeInstanceOf(AgentClientNotApprovedError);
    expect(failure(await world.startAuthorization.validate(query))).toBe('unauthorized_client');
  });

  it('requires PKCE from a confidential client too', async () => {
    const world = await oauthWorld();
    const started = await world.startAuthorization.execute(
      authorizeQuery({ clientId: 'confidential-agent', codeChallenge: undefined, codeChallengeMethod: undefined }),
      USER,
    );
    expect(failure(started)).toBe('invalid_request');
  });

  it('refuses a request for more path patterns than a grant may hold, and reads a run of ** as one', async () => {
    const world = await oauthWorld();
    const refused = await world.startAuthorization.execute(authorizeQuery({ authorizationDetails: asking(TOO_MANY_PATTERNS) }), USER);
    expect(failure(refused)).toBe('invalid_authorization_details');
    const started = await world.startAuthorization.execute(authorizeQuery({ authorizationDetails: asking(['docs/**/**/**']) }), USER);
    expect(started.success && started.value.request).toMatchObject({ pathPatterns: ['docs/**'] });
  });

  it('reads a request without a resource as one for the MCP server', async () => {
    const world = await oauthWorld();
    const started = await world.startAuthorization.execute(authorizeQuery({ resource: undefined }), USER);
    expect(started.success && started.value.request.audience).toBe('MCP');
  });

  it('accepts the MCP server as the resource and the requested projects, paths and lifetime', async () => {
    const world = await oauthWorld();
    const details = JSON.stringify([
      { type: 'asciidocollab_project', projects: [PROJECT.value], paths: ['chapters/**'], expires_in: 86_400 },
    ]);
    const started = await world.startAuthorization.execute(
      authorizeQuery({ resource: ADDRESSES.mcpResource, authorizationDetails: details }),
      USER,
    );
    expect(started.success && started.value.request).toMatchObject({
      audience: 'MCP',
      projectIds: [PROJECT],
      pathPatterns: ['chapters/**'],
      latestExpiry: new Date(NOW.getTime() + DAY_MS),
    });
  });

  it('refuses while agents are off on the instance', async () => {
    const world = await oauthWorld();
    await world.settings.setMode('off');
    expect(failure(await world.startAuthorization.execute(authorizeQuery(), USER))).toBe('refused:instance_setting');
  });
});

describe('deciding consent', () => {
  it('creates the grant, audits it and redirects with a single-use code, the state and the issuer', async () => {
    const world = await oauthWorld();
    const decided = await world.decideConsent.execute(approval(await open(world)));
    expect(decided.success).toBe(true);
    if (!decided.success) return;
    const redirect = new URL(decided.value.redirectTo);
    expect(redirect.origin + redirect.pathname).toBe(REDIRECT_URI);
    expect(redirect.searchParams.get('state')).toBe('client-state');
    expect(redirect.searchParams.get('iss')).toBe(ADDRESSES.issuer);
    const [grant] = await world.grants.listForUser(USER);
    expect(grant?.liveProjectIds()).toEqual([PROJECT, SECOND_PROJECT]);
    expect(grant?.quotas.editsPerDay).toBe(2000);
    const audit = await world.auditLogs.findAll();
    expect(audit.map((entry) => entry.action)).toContain(AUDIT_AGENT_GRANT_CREATED);
  });

  it('stores the code only as a hash, expiring after 60 seconds', async () => {
    const world = await oauthWorld();
    const code = await codeFor(world);
    world.clock.advance(60_000);
    expect(failure(await exchange(world, code))).toBe('invalid_grant');
    expect(await world.codes.consume(code, NOW)).toEqual({ outcome: 'unknown' });
  });

  it('answers a denial with access_denied, the state and the issuer, and creates nothing', async () => {
    const world = await oauthWorld();
    const decided = await world.decideConsent.execute(approval(await open(world), { approve: false }));
    expect(decided.success && new URL(decided.value.redirectTo).searchParams.get('error')).toBe('access_denied');
    expect(decided.success && new URL(decided.value.redirectTo).searchParams.get('iss')).toBe(ADDRESSES.issuer);
    expect(await world.grants.listForUser(USER)).toEqual([]);
  });

  it('records a denial in the audit log, naming the agent and what it asked for', async () => {
    const world = await oauthWorld();
    const context = { ipAddress: '192.0.2.1', userAgent: 'Browser' };
    await world.decideConsent.execute({ ...approval(await open(world), { approve: false }), context });
    const entries = await world.auditLogs.findAll();
    const denials = entries.filter((entry) => entry.action === AUDIT_AGENT_CONSENT_DENIED);
    expect(denials).toHaveLength(1);
    expect(denials[0]).toMatchObject({
      userId: USER,
      projectId: null,
      resourceType: 'AgentClient',
      resourceId: PUBLIC_CLIENT.value,
      metadata: expect.objectContaining({
        agentClientId: PUBLIC_CLIENT.value,
        agentName: 'Agent public-agent',
        scopes: ['files:read', 'review:write'],
        projectIds: [],
        origin: { ipAddress: '192.0.2.1', userAgent: 'Browser' },
      }),
    });
  });

  it.each<[string, Partial<ConsentDecision>]>([
    ['a scope that was not requested', { scopes: ['files:read', 'files:delete'] }],
    ['no scope', { scopes: [] }],
    ['an expiry past what was requested', { expiresAt: new Date(NOW.getTime() + 91 * DAY_MS) }],
    ['an expiry in the past', { expiresAt: new Date(NOW.getTime() - 1) }],
    ['no project', { projectIds: [] }],
    ['a path that is not a pattern', { pathPatterns: ['../etc'] }],
    ['a path deeper than a pattern may be', { pathPatterns: ['a/'.repeat(40) + 'b'] }],
    ['more path patterns than a grant may hold', { pathPatterns: TOO_MANY_PATTERNS }],
  ])('refuses a decision with %s', async (_label, overrides) => {
    const world = await oauthWorld();
    expect(failure(await world.decideConsent.execute(approval(await open(world), overrides)))).toBe('invalid_request');
    expect(await world.grants.listForUser(USER)).toEqual([]);
  });

  it('refuses projects and paths beyond those the request named', async () => {
    const world = await oauthWorld();
    const details = JSON.stringify([{ type: 'asciidocollab_project', projects: [PROJECT.value], paths: ['docs/**'] }]);
    const requestId = await open(world, { authorizationDetails: details });
    expect(failure(await world.decideConsent.execute(approval(requestId)))).toBe('invalid_request');
    expect(failure(await world.decideConsent.execute(approval(requestId, { projectIds: [PROJECT.value] })))).toBe(
      'invalid_request',
    );
    for (const pathPatterns of [['notes/**'], ['docs/api/**', 'notes/**'], ['**']]) {
      const wider = await world.decideConsent.execute(approval(requestId, { projectIds: [PROJECT.value], pathPatterns }));
      expect(failure(wider)).toBe('invalid_request');
    }
    const narrowed = await world.decideConsent.execute(
      approval(requestId, { projectIds: [PROJECT.value], pathPatterns: ['docs/**'] }),
    );
    expect(narrowed.success).toBe(true);
  });

  it('lets the user choose a folder inside the paths the request named', async () => {
    const world = await oauthWorld();
    const details = JSON.stringify([{ type: 'asciidocollab_project', projects: [PROJECT.value], paths: ['docs/**'] }]);
    const requestId = await open(world, { authorizationDetails: details });
    const narrowed = await world.decideConsent.execute(
      approval(requestId, { projectIds: [PROJECT.value], pathPatterns: ['docs/api/**'] }),
    );
    expect(narrowed.success).toBe(true);
  });

  it('refuses a project whose agent policy is disabled, and one the user is not a member of', async () => {
    const world = await oauthWorld();
    const requestId = await open(world);
    expect(failure(await world.decideConsent.execute(approval(requestId, { projectIds: [DISABLED_PROJECT.value] })))).toBe(
      'refused:project_policy',
    );
    expect(failure(await world.decideConsent.execute(approval(requestId, { projectIds: [FOREIGN_PROJECT.value] })))).toBe(
      'invalid_request',
    );
  });

  it('refuses another user’s request id, an expired one and an unknown one', async () => {
    const world = await oauthWorld();
    const requestId = await open(world);
    expect(failure(await world.decideConsent.execute(approval(requestId, { userId: OTHER_USER })))).toBe('invalid_request');
    expect(failure(await world.decideConsent.execute(approval('unknown')))).toBe('invalid_request');
    world.clock.advance(600_000);
    expect(failure(await world.decideConsent.execute(approval(requestId)))).toBe('invalid_request');
  });

  describe('a request decided twice', () => {
    const ALREADY = 'The consent request was already decided.';

    it('refuses a second approval, issuing no second grant or code', async () => {
      const world = await oauthWorld();
      const requestId = await open(world);
      expect(succeeded(await world.decideConsent.execute(approval(requestId)))).toBe(true);
      const again = await world.decideConsent.execute(approval(requestId));
      expect(again).toEqual({ success: false, error: expect.objectContaining({ code: 'invalid_request', description: ALREADY }) });
      expect(await world.grants.listForUser(USER)).toHaveLength(1);
    });

    it('refuses an approval after a denial, and a denial after an approval', async () => {
      const world = await oauthWorld();
      const denied = await open(world);
      expect(succeeded(await world.decideConsent.execute(approval(denied, { approve: false })))).toBe(true);
      expect(failure(await world.decideConsent.execute(approval(denied)))).toBe('invalid_request');
      expect(await world.grants.listForUser(USER)).toEqual([]);

      const approved = await open(world);
      expect(succeeded(await world.decideConsent.execute(approval(approved)))).toBe(true);
      expect(failure(await world.decideConsent.execute(approval(approved, { approve: false })))).toBe('invalid_request');
      expect(failure(await world.decideConsent.execute(approval(denied, { approve: false })))).toBe('invalid_request');
      const actions = await auditActions(world);
      const denials = actions.filter((action) => action === AUDIT_AGENT_CONSENT_DENIED);
      expect(denials).toHaveLength(1);
    });

    it('lets exactly one of decisions racing in two tabs stand', async () => {
      const world = await oauthWorld();
      const requestId = await open(world);
      const answers = await Promise.all([
        world.decideConsent.execute(approval(requestId)),
        world.decideConsent.execute(approval(requestId, { approve: false })),
        world.decideConsent.execute(approval(requestId)),
      ]);
      expect(answers.filter((answer) => answer.success)).toHaveLength(1);
      const grants = await world.grants.listForUser(USER);
      expect(grants.length).toBeLessThanOrEqual(1);
    });

    it('still lets a refused choice be corrected on the same request', async () => {
      const world = await oauthWorld();
      const requestId = await open(world);
      expect(failure(await world.decideConsent.execute(approval(requestId, { scopes: [] })))).toBe('invalid_request');
      expect(succeeded(await world.decideConsent.execute(approval(requestId)))).toBe(true);
    });
  });

  it('validates the stored request again: a client suspended meanwhile gets nothing', async () => {
    const world = await oauthWorld();
    const requestId = await open(world);
    const client = await world.clients.findByClientId('public-agent');
    if (client === null) throw new Error('missing client');
    await world.clients.save(client.suspend(NOW));
    expect(failure(await world.decideConsent.execute(approval(requestId)))).toBe('unauthorized_client');
  });

  it('refuses while agents are off on the instance', async () => {
    const world = await oauthWorld();
    const requestId = await open(world);
    await world.settings.setMode('off');
    expect(failure(await world.decideConsent.execute(approval(requestId)))).toBe('refused:instance_setting');
  });
});

describe('exchanging an authorization code', () => {
  it('issues access and refresh tokens valid only at the MCP server, and audits', async () => {
    const world = await oauthWorld();
    const exchanged = await exchange(world, await codeFor(world));
    expect(exchanged.success).toBe(true);
    if (!exchanged.success) return;
    expect(exchanged.value.expiresIn).toBe(600);
    expect(exchanged.value.authorizationDetails).toEqual([
      {
        type: 'asciidocollab_project',
        projects: [PROJECT.value, SECOND_PROJECT.value],
        paths: [],
        expires_at: new Date(NOW.getTime() + 30 * DAY_MS).toISOString(),
      },
    ]);
    const access = await world.tokens.findByHash(hashCredential(exchanged.value.accessToken));
    const refresh = await world.tokens.findByHash(hashCredential(exchanged.value.refreshToken));
    expect(access).toMatchObject({ kind: 'ACCESS', audience: 'MCP', expiresAt: new Date(NOW.getTime() + 600_000) });
    expect(refresh).toMatchObject({ kind: 'REFRESH', audience: 'MCP', familyId: access?.familyId, expiresAt: new Date(NOW.getTime() + 30 * DAY_MS) });
    expect(await auditActions(world)).toContain(AUDIT_AGENT_TOKEN_ISSUED);
  });

  it('never lets the access token outlive the grant', async () => {
    const world = await oauthWorld();
    const decided = await world.decideConsent.execute(approval(await open(world), { expiresAt: new Date(NOW.getTime() + 60_000) }));
    const code = decided.success ? (new URL(decided.value.redirectTo).searchParams.get('code') ?? '') : '';
    const exchanged = await exchange(world, code);
    expect(exchanged.success && exchanged.value.expiresIn).toBe(60);
  });

  it.each<[string, Record<string, unknown>]>([
    ['a wrong PKCE verifier', { codeVerifier: `${VERIFIER}x` }],
    ['a malformed PKCE verifier', { codeVerifier: 'short' }],
    ['another redirect URI', { redirectUri: `${REDIRECT_URI}/x` }],
  ])('refuses %s', async (_label, overrides) => {
    const world = await oauthWorld();
    expect(failure(await exchange(world, await codeFor(world), overrides))).toBe('invalid_grant');
  });

  it('refuses a code issued to another client', async () => {
    const world = await oauthWorld();
    const code = await codeFor(world);
    const result = await exchange(world, code, { credentials: { clientId: 'confidential-agent', clientSecret: CLIENT_SECRET } });
    expect(failure(result)).toBe('invalid_grant');
  });

  describe('a refused exchange leaves the code to the client it was issued for', () => {
    it.each<[string, Record<string, unknown>]>([
      ['a wrong PKCE verifier', { codeVerifier: `${VERIFIER}x` }],
      ['a malformed PKCE verifier', { codeVerifier: 'short' }],
      ['another redirect URI', { redirectUri: `${REDIRECT_URI}/x` }],
      ['another client', { credentials: { clientId: 'confidential-agent', clientSecret: CLIENT_SECRET } }],
    ])('after %s, the real exchange still succeeds and the grant stays active', async (_label, overrides) => {
      const world = await oauthWorld();
      const code = await codeFor(world);
      expect(failure(await exchange(world, code, overrides))).toBe('invalid_grant');
      const real = await exchange(world, code);
      expect(failure(real)).toBe('success');
      const [grant] = await world.grants.listForUser(USER);
      expect(grant?.state).toBe('ACTIVE');
    });

    it('refuses a code nobody issued', async () => {
      const world = await oauthWorld();
      expect(failure(await exchange(world, 'never-issued'))).toBe('invalid_grant');
    });

    it('refuses a code swept away between its checks and its use, and revokes nothing', async () => {
      const world = await oauthWorld();
      const code = await codeFor(world);
      const consume = world.codes.consume.bind(world.codes);
      world.codes.consume = async (hash, at) => {
        await world.codes.expireBefore(new Date(at.getTime() + 3_600_000));
        return consume(hash, at);
      };
      expect(failure(await exchange(world, code))).toBe('invalid_grant');
      const [grant] = await world.grants.listForUser(USER);
      expect(grant?.state).toBe('ACTIVE');
    });

    it('a replay after the real exchange that fails a check is refused and revokes nothing', async () => {
      const world = await oauthWorld();
      const code = await codeFor(world);
      const real = await exchange(world, code);
      expect(real.success).toBe(true);
      expect(failure(await exchange(world, code, { codeVerifier: `${VERIFIER}x` }))).toBe('invalid_grant');
      const [grant] = await world.grants.listForUser(USER);
      expect(grant?.state).toBe('ACTIVE');
      expect(real.success && (await world.tokens.findByHash(hashCredential(real.value.accessToken)))).not.toBeNull();
    });
  });

  it('revokes the grant a code produced when the code is presented a second time', async () => {
    const world = await oauthWorld();
    const code = await codeFor(world);
    const first = await exchange(world, code);
    expect(first.success).toBe(true);
    expect(failure(await exchange(world, code))).toBe('invalid_grant');
    const [grant] = await world.grants.listForUser(USER);
    expect(grant).toMatchObject({ state: 'REVOKED', revokedReason: 'CODE_REUSE' });
    expect(first.success && (await world.tokens.findByHash(hashCredential(first.value.accessToken)))).toBeNull();
  });

  it('lets exactly one of two concurrent exchanges succeed, and the grant is revoked', async () => {
    const world = await oauthWorld();
    const code = await codeFor(world);
    const results = await Promise.all([exchange(world, code), exchange(world, code)]);
    expect(results.filter((result) => result.success)).toHaveLength(1);
    const [grant] = await world.grants.listForUser(USER);
    expect(grant?.revokedReason).toBe('CODE_REUSE');
  });

  it('authenticates a confidential client by its secret and refuses a wrong or missing one', async () => {
    const world = await oauthWorld();
    const code = await codeFor(world, { clientId: 'confidential-agent' });
    expect(failure(await exchange(world, code, { credentials: { clientId: 'confidential-agent', clientSecret: 'wrong' } }))).toBe(
      'invalid_client',
    );
    expect(failure(await exchange(world, code, { credentials: { clientId: 'confidential-agent', clientSecret: null } }))).toBe(
      'invalid_client',
    );
    const ok = await exchange(world, code, { credentials: { clientId: 'confidential-agent', clientSecret: CLIENT_SECRET } });
    expect(ok.success).toBe(true);
  });

  it('refuses a public client that sends a secret, and a client suspended since consent', async () => {
    const world = await oauthWorld();
    const code = await codeFor(world);
    expect(failure(await exchange(world, code, { credentials: { clientId: 'public-agent', clientSecret: 'x' } }))).toBe(
      'invalid_client',
    );
    const client = await world.clients.findByClientId('public-agent');
    if (client === null) throw new Error('missing client');
    await world.clients.save(client.suspend(NOW));
    expect(failure(await exchange(world, code))).toBe('unauthorized_client');
  });

  it('refuses while agents are off on the instance', async () => {
    const world = await oauthWorld();
    const code = await codeFor(world);
    await world.settings.setMode('off');
    expect(failure(await exchange(world, code))).toBe('refused:instance_setting');
  });

  it('runs the whole flow through the helper the other suites use', async () => {
    const world = await oauthWorld();
    const { grant, tokens } = await connectedAgent(world);
    expect(grant.state).toBe('ACTIVE');
    expect(tokens.refreshToken).not.toBe('');
  });
});
