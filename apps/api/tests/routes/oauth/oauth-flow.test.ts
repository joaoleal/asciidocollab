import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { startTestContainer, stopTestContainer } from '@asciidocollab/testing';
import { buildServer, registerAllRoutes } from '../../../src/index';
import { installAgentAuthentication } from '../../../src/plugins/agent-auth';
import { agentReadRequest } from '../../../src/routes/agent/v1/agent-http';
import { setupTestEnvironment } from '../../helpers/test-environment';

const ISSUER = 'https://docs.example.test';
const AGENT_RESOURCE = `${ISSUER}/agent/v1`;
const MCP_RESOURCE = `${ISSUER}/mcp`;
const TOKEN_EXCHANGE_GRANT = 'urn:ietf:params:oauth:grant-type:token-exchange';
const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token';
const TOKEN_URL = `${ISSUER}/oauth/token`;
const PROBE_PATH = '/agent/v1/probe';
const REDIRECT_URI = 'https://agent.example.test/callback';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const PASSWORD = 'ValidP@ssw0rd123!';
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

/** A DPoP signing key and its public JWK. */
interface ProofKey {
  privateKey: KeyObject;
  jwk: Record<string, unknown>;
}

/** What the token endpoint answers on success. */
interface TokenResponse {
  access_token: string;
  token_type: string;
  refresh_token?: string;
  scope: string;
  expires_in: number;
  issued_token_type?: string;
}

/**
 * Encodes bytes or text as base64url without padding.
 *
 * @param value - What to encode.
 * @returns The encoding.
 */
function base64url(value: Buffer | string): string {
  return Buffer.from(value).toString('base64url');
}

/**
 * Generates an ES256 proof key.
 *
 * @returns The private key and the public JWK a proof carries.
 */
function newProofKey(): ProofKey {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { kty, crv, x, y } = publicKey.export({ format: 'jwk' });
  return { privateKey, jwk: { kty, crv, x, y } };
}

/**
 * Signs a DPoP proof issued now (RFC 9449 §4.2).
 *
 * @param key - The agent's key.
 * @param method - The request method.
 * @param url - The `htu`: the public URL of the request, without query.
 * @param nonce - The server nonce, when the agent has one.
 * @param accessToken - The access token the request carries, hashed into `ath`.
 * @returns The compact JWS.
 */
function proofFor(key: ProofKey, method: string, url: string, nonce?: string, accessToken?: string): string {
  const header = base64url(JSON.stringify({ typ: 'dpop+jwt', alg: 'ES256', jwk: key.jwk }));
  const claims = {
    jti: randomUUID(),
    htm: method,
    htu: url,
    iat: Math.floor(Date.now() / 1000),
    ...(nonce === undefined ? {} : { nonce }),
    ...(accessToken === undefined ? {} : { ath: base64url(createHash('sha256').update(accessToken).digest()) }),
  };
  const payload = base64url(JSON.stringify(claims));
  const signature = sign('sha256', Buffer.from(`${header}.${payload}`), { key: key.privateKey, dsaEncoding: 'ieee-p1363' });
  return `${header}.${payload}.${base64url(signature)}`;
}

/**
 * Signs the proof an agent sends with an MCP request.
 *
 * @param key - The agent's key.
 * @param mcpToken - The MCP token the request carries.
 * @returns The proof.
 */
function mcpRequestProof(key: ProofKey, mcpToken: string): string {
  return proofFor(key, 'POST', MCP_RESOURCE, undefined, mcpToken);
}

/**
 * Encodes a form body.
 *
 * @param fields - The parameters.
 * @returns The `application/x-www-form-urlencoded` body.
 */
function form(fields: Record<string, string>): string {
  return new URLSearchParams(fields).toString();
}

/**
 * The OAuth flows end to end against a real database: discovery, registration and approval, the code
 * flow with PKCE and consent, the device flow, the DPoP nonce exchange at the token endpoint, refresh
 * rotation with reuse detection, revocation and the agent authentication hook every agent scope runs.
 */
describe('agent authorization server', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;
  let testContext: Awaited<ReturnType<typeof startTestContainer>>;
  let adminCookie = '';
  let memberCookie = '';
  let projectId = '';
  let clientId = '';
  let clientRowId = '';
  let nonce = '';

  /**
   * Inserts a user, verified unless told otherwise, and signs them in.
   *
   * @param email - The address.
   * @param isAdmin - Whether the user administers the instance.
   * @param emailVerified - Whether the user has confirmed the address.
   * @returns The session cookie.
   */
  async function signedInUser(email: string, isAdmin: boolean, emailVerified = true): Promise<string> {
    await testContext.client.user.create({
      data: {
        id: randomUUID(),
        email,
        displayName: email,
        passwordHash: await app.services.passwordHasher.hash(PASSWORD),
        passwordHistory: [],
        isAdmin,
        emailVerified,
      },
    });
    const login = await app.inject({ method: 'POST', url: '/auth/login', payload: { email, password: PASSWORD } });
    const cookie = login.cookies.find((candidate) => candidate.name === 'sessionId');
    if (cookie === undefined) throw new Error(`No session for ${email}: ${login.statusCode} ${login.body}`);
    return `${cookie.name}=${cookie.value}`;
  }

  /**
   * Posts to the token endpoint with a fresh proof under the current nonce.
   *
   * @param key - The agent's key.
   * @param fields - The form.
   * @returns The response.
   */
  async function tokenRequest(key: ProofKey, fields: Record<string, string>) {
    return app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { ...FORM, dpop: proofFor(key, 'POST', TOKEN_URL, nonce) },
      payload: form(fields),
    });
  }

  /**
   * Calls the probe route of an agent scope.
   *
   * @param key - The agent's key.
   * @param accessToken - The access token.
   * @param headers - Headers to add.
   * @returns The response.
   */
  async function probe(key: ProofKey, accessToken: string, headers: Record<string, string> = {}) {
    return app.inject({
      method: 'GET',
      url: PROBE_PATH,
      headers: {
        authorization: `DPoP ${accessToken}`,
        dpop: proofFor(key, 'GET', `${ISSUER}${PROBE_PATH}`, nonce, accessToken),
        ...headers,
      },
    });
  }

  /**
   * Asks for an exchange as the MCP server, with its own key.
   *
   * @param serverKey - The MCP server's key.
   * @param mcpToken - The subject token.
   * @param subjectDpop - The agent's proof of its MCP request.
   * @returns The response.
   */
  async function exchange(serverKey: ProofKey, mcpToken: string, subjectDpop: string) {
    return tokenRequest(serverKey, {
      grant_type: TOKEN_EXCHANGE_GRANT,
      subject_token: mcpToken,
      subject_token_type: ACCESS_TOKEN_TYPE,
      resource: AGENT_RESOURCE,
      subject_dpop: subjectDpop,
    });
  }

  /**
   * Calls the probe route and reads only its status.
   *
   * @param key - The agent's key.
   * @param accessToken - The access token.
   * @returns The status code.
   */
  async function probeStatus(key: ProofKey, accessToken: string): Promise<number> {
    const response = await probe(key, accessToken);
    return response.statusCode;
  }

  /**
   * Runs the code flow as the admin user up to the redirect that carries the code.
   *
   * @param resource - The interface the tokens are for.
   * @returns The code from the redirect and the PKCE verifier it was requested with.
   */
  async function approvedCode(resource: string): Promise<{ code: string; verifier: string }> {
    const verifier = base64url(randomBytes(32));
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      scope: 'projects:read files:read',
      state: 'agent-state',
      code_challenge: base64url(createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
      resource,
    });
    const authorize = await app.inject({ method: 'GET', url: `/oauth/authorize?${query}`, headers: { cookie: adminCookie } });
    expect(authorize.statusCode).toBe(302);
    const consent = new URL(String(authorize.headers.location));
    expect(`${consent.origin}${consent.pathname}`).toBe(`${ISSUER}/agent-consent`);
    const requestId = consent.searchParams.get('requestId') ?? '';

    const decision = await app.inject({
      method: 'POST',
      url: '/oauth/authorize/decision',
      headers: { cookie: adminCookie },
      payload: {
        requestId,
        approve: true,
        scopes: ['projects:read', 'files:read'],
        projects: [projectId],
        expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      },
    });
    expect(decision.statusCode).toBe(200);
    const redirect = new URL(decision.json<{ redirectTo: string }>().redirectTo);
    expect(`${redirect.origin}${redirect.pathname}`).toBe(REDIRECT_URI);
    expect(redirect.searchParams.get('state')).toBe('agent-state');
    expect(redirect.searchParams.get('iss')).toBe(ISSUER);
    return { code: redirect.searchParams.get('code') ?? '', verifier };
  }

  /**
   * Exchanges an authorization code at the token endpoint.
   *
   * @param key - The agent's key.
   * @param code - The authorization code.
   * @param verifier - The PKCE verifier sent with it.
   * @param redirectUri - The redirect URI sent with it.
   * @returns The response.
   */
  async function codeExchange(key: ProofKey, code: string, verifier: string, redirectUri = REDIRECT_URI) {
    return tokenRequest(key, {
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
  }

  /**
   * Runs the code flow as the admin user up to the token response.
   *
   * @param key - The agent's key.
   * @param resource - The interface the tokens are for; the agent interface by default.
   * @returns The issued tokens.
   */
  async function connectWithCode(key: ProofKey, resource = AGENT_RESOURCE): Promise<TokenResponse> {
    const { code, verifier } = await approvedCode(resource);
    const token = await codeExchange(key, code, verifier);
    expect(token.statusCode).toBe(200);
    return token.json<TokenResponse>();
  }

  beforeAll(async () => {
    setupTestEnvironment();
    process.env.ASCIIDOCOLLAB_API_FRONTEND_URL = ISSUER;
    process.env.ASCIIDOCOLLAB_AGENT_DEVICE_POLL_INTERVAL_SECONDS = '1';
    testContext = await startTestContainer();
    app = await buildServer({ prisma: testContext.client });
    await registerAllRoutes(app);
    await app.register(async (scope) => {
      installAgentAuthentication(scope, { audience: 'AGENT_API' });
      scope.get(PROBE_PATH, async (request) => ({ grantId: request.agentAuth?.grant.id.value, via: agentReadRequest(request).context?.via ?? null }));
    });
    await app.ready();

    adminCookie = await signedInUser('admin@example.com', true);
    memberCookie = await signedInUser('member@example.com', false);
    const project = await app.inject({ method: 'POST', url: '/api/projects', headers: { cookie: adminCookie }, payload: { name: 'Handbook' } });
    projectId = project.json<{ data: { id: string } }>().data.id;
    await testContext.client.projectAgentPolicy.upsert({
      where: { projectId },
      create: { projectId, mode: 'ALLOWED' },
      update: { mode: 'ALLOWED' },
    });
    await app.agent.settings.setMode('on');
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await stopTestContainer(testContext);
  });

  it('hides the registration endpoint and answers 404 there while self-registration is closed', async () => {
    const metadata = await app.inject({ method: 'GET', url: '/.well-known/oauth-authorization-server' });
    expect(metadata.statusCode).toBe(200);
    expect(metadata.json()).toMatchObject({ issuer: ISSUER, token_endpoint: TOKEN_URL });
    expect(metadata.json()).not.toHaveProperty('registration_endpoint');

    const register = await app.inject({ method: 'POST', url: '/oauth/register', payload: { client_name: 'Closed', redirect_uris: [REDIRECT_URI] } });
    expect(register.statusCode).toBe(404);
  });

  it('describes the agent interface as a protected resource bound to DPoP', async () => {
    const response = await app.inject({ method: 'GET', url: '/.well-known/oauth-protected-resource/agent/v1' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      resource: AGENT_RESOURCE,
      authorization_servers: [ISSUER],
      dpop_bound_access_tokens_required: true,
    });
  });

  it('registers a public client as pending, which cannot be authorized until an administrator approves it', async () => {
    await app.agent.settings.setClientSelfRegistration(true);
    const metadata = await app.inject({ method: 'GET', url: '/.well-known/oauth-authorization-server' });
    expect(metadata.json()).toMatchObject({ registration_endpoint: `${ISSUER}/oauth/register` });

    const register = await app.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: {
        client_name: 'Writing assistant',
        redirect_uris: [REDIRECT_URI],
        grant_types: ['authorization_code', 'refresh_token', DEVICE_GRANT],
        token_endpoint_auth_method: 'none',
      },
    });
    expect(register.statusCode).toBe(201);
    const registered = register.json<Record<string, unknown>>();
    expect(registered).not.toHaveProperty('client_secret');
    expect(registered['grant_types']).toEqual(['authorization_code', 'refresh_token', DEVICE_GRANT]);
    clientId = String(registered['client_id']);

    const query = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      code_challenge: base64url(createHash('sha256').update('v'.repeat(43)).digest()),
      code_challenge_method: 'S256',
      resource: AGENT_RESOURCE,
    });
    const authorize = await app.inject({ method: 'GET', url: `/oauth/authorize?${query}`, headers: { cookie: adminCookie } });
    expect(authorize.statusCode).toBe(400);
    expect(authorize.headers['content-type']).toContain('text/html');
    expect(authorize.headers.location).toBeUndefined();
  });

  it('refuses the client list to a user who does not administer the instance', async () => {
    const response = await app.inject({ method: 'GET', url: '/admin/agents/clients', headers: { cookie: memberCookie } });
    expect(response.statusCode).toBe(403);
  });

  it('answers 404 for approving a client that does not exist', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/admin/agents/clients/550e8400-e29b-41d4-a716-446655440099/approve',
      headers: { cookie: adminCookie },
    });
    expect(response.statusCode).toBe(404);
  });

  it('lets an administrator find and approve the pending client', async () => {
    const list = await app.inject({ method: 'GET', url: '/admin/agents/clients?state=PENDING', headers: { cookie: adminCookie } });
    expect(list.statusCode).toBe(200);
    const items = list.json<{ items: { id: string; clientId: string; grantCount: number }[] }>().items;
    const listed = items.find((item) => item.clientId === clientId);
    expect(listed?.grantCount).toBe(0);
    clientRowId = listed?.id ?? '';

    const approve = await app.inject({ method: 'POST', url: `/admin/agents/clients/${clientRowId}/approve`, headers: { cookie: adminCookie } });
    expect(approve.statusCode).toBe(200);
    expect(approve.json()).toMatchObject({ client: { state: 'APPROVED' } });
  });

  it('registers a native client at http://localhost and sends its code to any port there, refusing look-alike hosts', async () => {
    await app.agent.settings.setClientSelfRegistration(true);
    const lookAlike = await app.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: { client_name: 'Look-alike', redirect_uris: ['http://localhost.evil.example/callback'], token_endpoint_auth_method: 'none' },
    });
    expect(lookAlike.statusCode).toBe(400);
    const register = await app.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: { client_name: 'Local assistant', redirect_uris: ['http://localhost/callback'], token_endpoint_auth_method: 'none' },
    });
    expect(register.statusCode).toBe(201);
    const nativeClientId = String(register.json<Record<string, unknown>>()['client_id']);
    const list = await app.inject({ method: 'GET', url: '/admin/agents/clients?state=PENDING', headers: { cookie: adminCookie } });
    const pending = list.json<{ items: { id: string; clientId: string }[] }>().items.find((item) => item.clientId === nativeClientId);
    const approve = await app.inject({ method: 'POST', url: `/admin/agents/clients/${pending?.id ?? ''}/approve`, headers: { cookie: adminCookie } });
    expect(approve.statusCode).toBe(200);

    const authorize = (redirectUri: string) =>
      app.inject({
        method: 'GET',
        url: `/oauth/authorize?${new URLSearchParams({
          response_type: 'code',
          client_id: nativeClientId,
          redirect_uri: redirectUri,
          scope: 'projects:read',
          state: 'native-state',
          code_challenge: base64url(createHash('sha256').update('v'.repeat(43)).digest()),
          code_challenge_method: 'S256',
          resource: AGENT_RESOURCE,
        })}`,
        headers: { cookie: adminCookie },
      });
    for (const elsewhere of ['http://127.0.0.1:33418/callback', 'http://localhost.evil.example:33418/callback']) {
      const refused = await authorize(elsewhere);
      expect(refused.statusCode).toBe(400);
      expect(refused.headers.location).toBeUndefined();
    }
    const started = await authorize('http://localhost:33418/callback');
    expect(started.statusCode).toBe(302);
    const requestId = new URL(String(started.headers.location)).searchParams.get('requestId') ?? '';
    const decision = await app.inject({
      method: 'POST',
      url: '/oauth/authorize/decision',
      headers: { cookie: adminCookie },
      payload: { requestId, approve: false },
    });
    expect(decision.statusCode).toBe(200);
    const redirect = new URL(decision.json<{ redirectTo: string }>().redirectTo);
    expect(`${redirect.origin}${redirect.pathname}`).toBe('http://localhost:33418/callback');
    expect(redirect.searchParams.get('error')).toBe('access_denied');
    const denials = await testContext.client.auditLog.findMany({ where: { action: 'agent.consent_denied', resourceId: pending?.id ?? '' } });
    expect(denials).toHaveLength(1);
    expect(denials[0]?.metadata).toMatchObject({ flow: 'authorize', agentName: 'Local assistant', scopes: ['projects:read'] });
  });

  it('sends a person who is not signed in to sign in and back to the authorization request', async () => {
    const url = `/oauth/authorize?client_id=${clientId}&response_type=code`;
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe(`${ISSUER}/login?redirect=${encodeURIComponent(url)}`);
  });

  it('sends a signed-in person who has not confirmed their email to confirm it, keeping the authorization request', async () => {
    const cookie = await signedInUser('unconfirmed@example.test', false, false);
    const url = `/oauth/authorize?client_id=${clientId}&response_type=code`;
    const response = await app.inject({ method: 'GET', url, headers: { cookie } });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe(`${ISSUER}/verify-email-required?redirect=${encodeURIComponent(url)}`);
  });

  it('goes on with the authorization request once the email is confirmed, even in another browser', async () => {
    const cookie = await signedInUser('confirmed-elsewhere@example.test', false, false);
    await testContext.client.user.update({ where: { email: 'confirmed-elsewhere@example.test' }, data: { emailVerified: true } });
    const url = `/oauth/authorize?client_id=${clientId}&response_type=code`;
    const response = await app.inject({ method: 'GET', url, headers: { cookie } });
    // The request itself is checked now: it names no redirect URI, so it is refused on the error page.
    expect(response.statusCode).toBe(400);
    expect(response.headers.location).toBeUndefined();
    expect(response.body).toContain('invalid_redirect_uri');
  });

  it('asks for a server nonce before it issues anything, then refuses a replayed proof', async () => {
    const key = newProofKey();
    const fields = { grant_type: 'authorization_code', client_id: clientId, code: 'x', redirect_uri: REDIRECT_URI, code_verifier: 'v' };
    const first = await app.inject({ method: 'POST', url: '/oauth/token', headers: { ...FORM, dpop: proofFor(key, 'POST', TOKEN_URL) }, payload: form(fields) });
    expect(first.statusCode).toBe(400);
    expect(first.json()).toMatchObject({ error: 'use_dpop_nonce' });
    nonce = String(first.headers['dpop-nonce']);
    expect(nonce).not.toBe('undefined');

    const replayed = proofFor(key, 'POST', TOKEN_URL, nonce);
    const once = await app.inject({ method: 'POST', url: '/oauth/token', headers: { ...FORM, dpop: replayed }, payload: form(fields) });
    expect(once.json()).toMatchObject({ error: 'invalid_grant' });
    const twice = await app.inject({ method: 'POST', url: '/oauth/token', headers: { ...FORM, dpop: replayed }, payload: form(fields) });
    expect(twice.statusCode).toBe(400);
    expect(twice.json()).toMatchObject({ error: 'invalid_dpop_proof' });
  });

  it('refuses a token request without a proof', async () => {
    const response = await app.inject({ method: 'POST', url: '/oauth/token', headers: FORM, payload: form({ grant_type: 'refresh_token', client_id: clientId }) });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: 'invalid_dpop_proof' });
  });

  it('refuses a form that repeats a parameter', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { ...FORM, dpop: proofFor(newProofKey(), 'POST', TOKEN_URL, nonce) },
      payload: 'grant_type=refresh_token&grant_type=authorization_code',
    });
    expect(response.statusCode).toBe(400);
  });

  it('issues DPoP-bound tokens through the code flow that authenticate an agent request signed by the same key', async () => {
    const key = newProofKey();
    const tokens = await connectWithCode(key);
    expect(tokens.token_type).toBe('DPoP');
    expect(tokens.scope).toBe('projects:read files:read');

    const response = await probe(key, tokens.access_token);
    expect(response.statusCode).toBe(200);
    expect(response.json<{ grantId: string }>().grantId).toMatch(/^[\da-f-]{36}$/);
  });

  it('keeps a code usable after exchanges that fail its checks, and ends the grant when the code is replayed', async () => {
    const key = newProofKey();
    const { code, verifier } = await approvedCode(AGENT_RESOURCE);
    const wrongVerifier = await codeExchange(newProofKey(), code, base64url(randomBytes(32)));
    expect(wrongVerifier.statusCode).toBe(400);
    expect(wrongVerifier.json()).toMatchObject({ error: 'invalid_grant' });
    const wrongRedirect = await codeExchange(newProofKey(), code, verifier, `${REDIRECT_URI}/elsewhere`);
    expect(wrongRedirect.json()).toMatchObject({ error: 'invalid_grant' });

    const real = await codeExchange(key, code, verifier);
    expect(real.statusCode).toBe(200);
    const tokens = real.json<TokenResponse>();
    expect(await probeStatus(key, tokens.access_token)).toBe(200);

    const replay = await codeExchange(key, code, verifier);
    expect(replay.json()).toMatchObject({ error: 'invalid_grant' });
    expect(await probeStatus(key, tokens.access_token)).toBe(401);
  });

  it('refuses an agent request that carries the browser session cookie or an Origin, or no token', async () => {
    const key = newProofKey();
    const tokens = await connectWithCode(key);

    const withCookie = await probe(key, tokens.access_token, { cookie: adminCookie });
    expect(withCookie.statusCode).toBe(401);
    expect(withCookie.json()).toMatchObject({ type: expect.stringContaining('agent_credentials_required') });

    const withOrigin = await probe(key, tokens.access_token, { origin: ISSUER });
    expect(withOrigin.statusCode).toBe(403);

    const without = await app.inject({ method: 'GET', url: PROBE_PATH });
    expect(without.statusCode).toBe(401);
    expect(without.headers['www-authenticate']).toBe('DPoP algs="ES256 EdDSA"');

    const stillWorks = await probe(key, tokens.access_token);
    expect(stillWorks.statusCode).toBe(200);
  });

  it('never lets an agent token stand in for a session on a browser route', async () => {
    const key = newProofKey();
    const tokens = await connectWithCode(key);
    const response = await app.inject({
      method: 'GET',
      url: '/api/projects',
      headers: {
        authorization: `DPoP ${tokens.access_token}`,
        dpop: proofFor(key, 'GET', `${ISSUER}/api/projects`, nonce, tokens.access_token),
      },
    });
    expect(response.statusCode).toBe(401);
  });

  it('decides a consent request once: a second answer from another tab is refused and nothing more is issued', async () => {
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      scope: 'projects:read',
      state: 'twice',
      code_challenge: base64url(createHash('sha256').update(base64url(randomBytes(32))).digest()),
      code_challenge_method: 'S256',
      resource: AGENT_RESOURCE,
    });
    const authorize = await app.inject({ method: 'GET', url: `/oauth/authorize?${query}`, headers: { cookie: adminCookie } });
    const requestId = new URL(String(authorize.headers.location)).searchParams.get('requestId') ?? '';
    const decide = (approve: boolean) =>
      app.inject({
        method: 'POST',
        url: '/oauth/authorize/decision',
        headers: { cookie: adminCookie },
        payload: { requestId, approve, scopes: ['projects:read'], projects: [projectId], expiresAt: new Date(Date.now() + 86_400_000).toISOString() },
      });
    const grantsBefore = await testContext.client.agentGrant.count();

    const answers = await Promise.all([decide(true), decide(false), decide(true)]);

    expect(answers.map(({ statusCode }) => statusCode).toSorted()).toEqual([200, 400, 400]);
    for (const refused of answers.filter(({ statusCode }) => statusCode === 400)) {
      expect(refused.json()).toEqual({ error: { code: 'invalid_request', message: 'The consent request was already decided.' } });
    }
    expect((await testContext.client.agentGrant.count()) - grantsBefore).toBeLessThanOrEqual(1);
    expect(await testContext.client.agentConsentDecision.count()).toBeGreaterThan(0);
  });

  it('ends the grant when a token is presented with a proof from another key', async () => {
    const key = newProofKey();
    const tokens = await connectWithCode(key);

    const stolen = await probe(newProofKey(), tokens.access_token);
    expect(stolen.statusCode).toBe(401);

    const owner = await probe(key, tokens.access_token);
    expect(owner.statusCode).toBe(401);
  });

  it('rotates the refresh token and ends the grant when a spent one comes back', async () => {
    const key = newProofKey();
    const first = await connectWithCode(key);

    const rotated = await tokenRequest(key, { grant_type: 'refresh_token', client_id: clientId, refresh_token: first.refresh_token ?? '' });
    expect(rotated.statusCode).toBe(200);
    const second = rotated.json<TokenResponse>();
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect(await probeStatus(key, second.access_token)).toBe(200);

    const reused = await tokenRequest(key, { grant_type: 'refresh_token', client_id: clientId, refresh_token: first.refresh_token ?? '' });
    expect(reused.statusCode).toBe(400);
    expect(reused.json()).toMatchObject({ error: 'invalid_grant' });
    expect(await probeStatus(key, second.access_token)).toBe(401);
  });

  it('connects a device after its person types the code, and revoking the refresh token ends the grant', async () => {
    const key = newProofKey();
    const started = await app.inject({
      method: 'POST',
      url: '/oauth/device_authorization',
      headers: FORM,
      payload: form({ client_id: clientId, scope: 'projects:read', resource: AGENT_RESOURCE }),
    });
    expect(started.statusCode).toBe(200);
    const device = started.json<{ device_code: string; user_code: string; verification_uri: string }>();
    expect(device.verification_uri).toBe(`${ISSUER}/device`);

    const pending = await tokenRequest(key, { grant_type: DEVICE_GRANT, client_id: clientId, device_code: device.device_code });
    expect(pending.json()).toMatchObject({ error: 'authorization_pending' });

    const verified = await app.inject({
      method: 'POST',
      url: '/oauth/device/verify',
      headers: { cookie: adminCookie },
      payload: { userCode: device.user_code.toLowerCase() },
    });
    expect(verified.statusCode).toBe(200);
    const decision = await app.inject({
      method: 'POST',
      url: '/oauth/authorize/decision',
      headers: { cookie: adminCookie },
      payload: {
        requestId: verified.json<{ requestId: string }>().requestId,
        approve: true,
        scopes: ['projects:read'],
        projects: [projectId],
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      },
    });
    expect(decision.statusCode).toBe(200);
    expect(decision.json()).toEqual({ redirectTo: `${ISSUER}/device?status=approved` });

    // The client polls no faster than the interval it was given.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const issued = await tokenRequest(key, { grant_type: DEVICE_GRANT, client_id: clientId, device_code: device.device_code });
    expect(issued.statusCode).toBe(200);
    const tokens = issued.json<TokenResponse>();
    expect(await probeStatus(key, tokens.access_token)).toBe(200);

    const revoked = await app.inject({
      method: 'POST',
      url: '/oauth/revoke',
      headers: FORM,
      payload: form({ client_id: clientId, token: tokens.refresh_token ?? '' }),
    });
    expect(revoked.statusCode).toBe(200);
    expect(await probeStatus(key, tokens.access_token)).toBe(401);
  }, 15_000);

  it('answers introspection for confidential clients only', async () => {
    const response = await app.inject({ method: 'POST', url: '/oauth/introspect', headers: FORM, payload: form({ client_id: clientId, token: 'anything' }) });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: 'invalid_client' });
  });

  it('locks typed device codes after repeated wrong guesses from one session', async () => {
    const statuses: number[] = [];
    let code: unknown;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const response = await app.inject({ method: 'POST', url: '/oauth/device/verify', headers: { cookie: memberCookie }, payload: { userCode: 'ZZZZ-ZZZZ' } });
      statuses.push(response.statusCode);
      code = response.json<{ error: { code: unknown } }>().error.code;
    }
    expect(statuses).toEqual([400, 400, 400, 400, 429, 429]);
    expect(code).toBe('DEVICE_CODE_LOCKED');
  });

  describe('the MCP server trading an MCP token for an agent-interface token', () => {
    it('describes the MCP server as a protected resource of this authorization server, and lists the exchange', async () => {
      const resource = await app.inject({ method: 'GET', url: '/.well-known/oauth-protected-resource/mcp' });
      const metadata = await app.inject({ method: 'GET', url: '/.well-known/oauth-authorization-server' });

      expect(resource.statusCode).toBe(200);
      expect(resource.json()).toMatchObject({
        resource: MCP_RESOURCE,
        authorization_servers: [ISSUER],
        dpop_bound_access_tokens_required: true,
      });
      expect(metadata.json<{ grant_types_supported: string[] }>().grant_types_supported).toContain(TOKEN_EXCHANGE_GRANT);
    });

    it('issues a short-lived token without refresh, bound to the caller key, whose requests count as coming through MCP', async () => {
      const agentKey = newProofKey();
      const serverKey = newProofKey();
      const mcp = await connectWithCode(agentKey, MCP_RESOURCE);

      const response = await exchange(serverKey, mcp.access_token, mcpRequestProof(agentKey, mcp.access_token));

      expect(response.statusCode).toBe(200);
      const exchanged = response.json<TokenResponse>();
      expect(exchanged).toMatchObject({ token_type: 'DPoP', issued_token_type: ACCESS_TOKEN_TYPE, scope: mcp.scope });
      expect(exchanged).not.toHaveProperty('refresh_token');
      expect(exchanged.expires_in).toBeLessThanOrEqual(300);
      const call = await probe(serverKey, exchanged.access_token);
      expect(call.statusCode).toBe(200);
      expect(call.json()).toMatchObject({ via: 'mcp' });
    });

    it('takes the proof of a GET or DELETE on the MCP URL, and refuses one of another method or address', async () => {
      const agentKey = newProofKey();
      const mcp = await connectWithCode(agentKey, MCP_RESOURCE);
      const forwarded = (method: string, url = MCP_RESOURCE) => proofFor(agentKey, method, url, undefined, mcp.access_token);

      const listening = await exchange(newProofKey(), mcp.access_token, forwarded('GET'));
      const ending = await exchange(newProofKey(), mcp.access_token, forwarded('DELETE'));
      const put = await exchange(newProofKey(), mcp.access_token, forwarded('PUT'));
      const elsewhere = await exchange(newProofKey(), mcp.access_token, forwarded('GET', AGENT_RESOURCE));

      expect([listening.statusCode, ending.statusCode, put.statusCode, elsewhere.statusCode]).toEqual([200, 200, 400, 400]);
      expect(put.json()).toMatchObject({ error: 'invalid_grant' });
    });

    it('never lets the MCP token itself call the agent interface', async () => {
      const agentKey = newProofKey();
      const mcp = await connectWithCode(agentKey, MCP_RESOURCE);

      expect(await probeStatus(agentKey, mcp.access_token)).toBe(401);
    });

    it('refuses an exchange whose forwarded proof is replayed, and needs no client credentials from the caller', async () => {
      const agentKey = newProofKey();
      const mcp = await connectWithCode(agentKey, MCP_RESOURCE);
      const subjectDpop = mcpRequestProof(agentKey, mcp.access_token);

      const first = await exchange(newProofKey(), mcp.access_token, subjectDpop);
      const replayed = await exchange(newProofKey(), mcp.access_token, subjectDpop);

      expect(first.statusCode).toBe(200);
      expect(replayed.statusCode).toBe(400);
      expect(replayed.json()).toMatchObject({ error: 'invalid_grant' });
    });

    it('ends the exchanged token with the MCP token it came from', async () => {
      const agentKey = newProofKey();
      const serverKey = newProofKey();
      const mcp = await connectWithCode(agentKey, MCP_RESOURCE);
      const exchangeResponse = await exchange(serverKey, mcp.access_token, mcpRequestProof(agentKey, mcp.access_token));
      const exchanged = exchangeResponse.json<TokenResponse>();

      const revoked = await app.inject({
        method: 'POST',
        url: '/oauth/revoke',
        headers: FORM,
        payload: form({ client_id: clientId, token: mcp.access_token }),
      });

      expect(revoked.statusCode).toBe(200);
      expect(await probeStatus(serverKey, exchanged.access_token)).toBe(401);
    });
  });

  it('removes a client only with the state the administrator was shown, revoking its grants', async () => {
    const stale = await app.inject({
      method: 'POST',
      url: `/admin/agents/clients/${clientRowId}/remove`,
      headers: { cookie: adminCookie },
      payload: { updatedAt: new Date(0).toISOString(), grantCount: 0 },
    });
    expect(stale.statusCode).toBe(409);

    const key = newProofKey();
    const tokens = await connectWithCode(key);
    const list = await app.inject({ method: 'GET', url: '/admin/agents/clients', headers: { cookie: adminCookie } });
    const shown = list.json<{ items: { id: string; updatedAt: string; grantCount: number }[] }>().items.find((item) => item.id === clientRowId);
    const removed = await app.inject({
      method: 'POST',
      url: `/admin/agents/clients/${clientRowId}/remove`,
      headers: { cookie: adminCookie },
      payload: { updatedAt: shown?.updatedAt, grantCount: shown?.grantCount },
    });
    expect(removed.statusCode).toBe(200);
    expect(await probeStatus(key, tokens.access_token)).toBe(401);
  });
});
