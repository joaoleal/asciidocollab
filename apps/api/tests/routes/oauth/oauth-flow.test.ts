import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { startTestContainer, stopTestContainer } from '@asciidocollab/testing';
import { buildServer, registerAllRoutes } from '../../../src/index';
import { PRECONFIGURED_AGENT_CLIENTS } from '../../../src/config/preconfigured-agent-clients';
import { installAgentAuthentication } from '../../../src/plugins/agent-auth';
import { installAgentInternalSecretGuard } from '../../../src/plugins/agent-internal-secret';
import { agentReadRequest } from '../../../src/routes/agent/v1/agent-http';
import { setupTestEnvironment } from '../../helpers/test-environment';

const ISSUER = 'https://docs.example.test';
const AGENT_RESOURCE = `${ISSUER}/agent/v1`;
const MCP_RESOURCE = `${ISSUER}/mcp`;
const TOKEN_URL = `${ISSUER}/oauth/token`;
const INTERNAL_SECRET = 'an internal secret of forty characters!!'.replaceAll(' ', '-');
const PROBE_PATH = '/agent/v1/probe';
const REDIRECT_URI = 'https://agent.example.test/callback';
const ID_PAGE = 'https://tool.example.test/oauth/client.json';
const PASSWORD = 'ValidP@ssw0rd123!';
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

/** What the token endpoint answers on success. */
interface TokenResponse {
  access_token: string;
  token_type: string;
  refresh_token?: string;
  scope: string;
  expires_in: number;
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
 * flow with PKCE and consent, programs known by an ID page, refresh rotation with reuse detection, the MCP
 * server's exchange, revocation and the agent authentication hook every agent scope runs.
 */
describe('agent authorization server', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;
  let testContext: Awaited<ReturnType<typeof startTestContainer>>;
  let adminCookie = '';
  let memberCookie = '';
  let projectId = '';
  let clientId = '';
  let clientRowId = '';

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
   * Posts a form to the token endpoint.
   *
   * @param fields - The form.
   * @returns The response.
   */
  async function tokenRequest(fields: Record<string, string>) {
    return app.inject({ method: 'POST', url: '/oauth/token', headers: FORM, payload: form(fields) });
  }

  /**
   * Calls the probe route of an agent scope as the MCP server does.
   *
   * @param accessToken - The access token.
   * @param headers - Headers to add.
   * @returns The response.
   */
  async function probe(accessToken: string, headers: Record<string, string> = {}) {
    return app.inject({
      method: 'GET',
      url: PROBE_PATH,
      headers: { 'x-agent-internal-secret': INTERNAL_SECRET, authorization: `Bearer ${accessToken}`, ...headers },
    });
  }

  /**
   * Trades a token as the MCP server does.
   *
   * @param token - The token an assistant presented to the MCP server.
   * @returns The response.
   */
  async function exchange(token: string) {
    return app.inject({
      method: 'POST',
      url: '/internal/agent/exchange',
      headers: { 'x-agent-internal-secret': INTERNAL_SECRET },
      payload: { token },
    });
  }

  /**
   * Trades a token that must be good.
   *
   * @param token - The token an assistant presented to the MCP server.
   * @returns The token for the agent interface.
   */
  async function exchanged(token: string): Promise<string> {
    const response = await exchange(token);
    expect(response.statusCode).toBe(200);
    return response.json<{ accessToken: string }>().accessToken;
  }

  /**
   * Trades a token and reads only the status.
   *
   * @param token - The token an assistant presented to the MCP server.
   * @returns The status code.
   */
  async function exchangeStatus(token: string): Promise<number> {
    const response = await exchange(token);
    return response.statusCode;
  }

  /**
   * Calls the probe route and reads only its status.
   *
   * @param accessToken - The access token.
   * @returns The status code.
   */
  async function probeStatus(accessToken: string): Promise<number> {
    const response = await probe(accessToken);
    return response.statusCode;
  }

  /**
   * Opens the authorization address in a browser.
   *
   * @param cookie - The person's session.
   * @param parameters - What differs from a valid request of the registered client.
   * @returns The response.
   */
  async function openAuthorize(cookie: string, parameters: Record<string, string> = {}) {
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      scope: 'projects:read',
      state: 'agent-state',
      code_challenge: base64url(createHash('sha256').update('v'.repeat(43)).digest()),
      code_challenge_method: 'S256',
      resource: MCP_RESOURCE,
      ...parameters,
    });
    return app.inject({ method: 'GET', url: `/oauth/authorize?${query}`, headers: { cookie } });
  }

  /**
   * Finds a client in the administrators' list.
   *
   * @param publicId - Its public id.
   * @returns The client as listed, or undefined.
   */
  async function listed(publicId: string) {
    const list = await app.inject({ method: 'GET', url: '/admin/agents/clients', headers: { cookie: adminCookie } });
    expect(list.statusCode).toBe(200);
    return list
      .json<{ data: { id: string; clientId: string; name: string; state: string; updatedAt: string; grantCount: number }[] }>()
      .data.find((item) => item.clientId === publicId);
  }

  /**
   * Approves a client as listed now.
   *
   * @param publicId - Its public id.
   * @returns The response.
   */
  async function approve(publicId: string) {
    const shown = await listed(publicId);
    return app.inject({
      method: 'POST',
      url: `/admin/agents/clients/${shown?.id ?? ''}/approve`,
      headers: { cookie: adminCookie },
      payload: { updatedAt: shown?.updatedAt },
    });
  }

  /**
   * Runs the code flow as the admin user up to the redirect that carries the code.
   *
   * @returns The code from the redirect and the PKCE verifier it was requested with.
   */
  async function approvedCode(): Promise<{ code: string; verifier: string }> {
    const verifier = base64url(randomBytes(32));
    const authorize = await openAuthorize(adminCookie, {
      scope: 'projects:read files:read',
      code_challenge: base64url(createHash('sha256').update(verifier).digest()),
    });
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
   * @param code - The authorization code.
   * @param verifier - The PKCE verifier sent with it.
   * @param redirectUri - The redirect URI sent with it.
   * @returns The response.
   */
  async function codeExchange(code: string, verifier: string, redirectUri = REDIRECT_URI) {
    return tokenRequest({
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
   * @returns The issued tokens.
   */
  async function connectWithCode(): Promise<TokenResponse> {
    const { code, verifier } = await approvedCode();
    const token = await codeExchange(code, verifier);
    expect(token.statusCode).toBe(200);
    return token.json<TokenResponse>();
  }

  beforeAll(async () => {
    setupTestEnvironment();
    process.env.ASCIIDOCOLLAB_API_FRONTEND_URL = ISSUER;
    process.env.ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET = INTERNAL_SECRET;
    // Every test here opens the address from one peer within one window.
    process.env.ASCIIDOCOLLAB_AGENT_OAUTH_AUTHORIZE_RATE_LIMIT_MAX = '200';
    testContext = await startTestContainer();
    app = await buildServer({ prisma: testContext.client });
    await registerAllRoutes(app);
    await app.register(async (scope) => {
      installAgentInternalSecretGuard(scope);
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
    expect(metadata.json()).toEqual({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/oauth/authorize`,
      token_endpoint: TOKEN_URL,
      revocation_endpoint: `${ISSUER}/oauth/revoke`,
      revocation_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
      scopes_supported: expect.arrayContaining(['projects:read']),
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
      code_challenge_methods_supported: ['S256'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
      authorization_details_types_supported: ['asciidocollab_project'],
    });

    const register = await app.inject({ method: 'POST', url: '/oauth/register', payload: { client_name: 'Closed', redirect_uris: [REDIRECT_URI] } });
    expect(register.statusCode).toBe(404);
  });

  it('describes the MCP server as the one protected resource', async () => {
    const response = await app.inject({ method: 'GET', url: '/.well-known/oauth-protected-resource/mcp' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      resource: MCP_RESOURCE,
      authorization_servers: [ISSUER],
      scopes_supported: expect.arrayContaining(['projects:read']),
      bearer_methods_supported: ['header'],
    });
    for (const path of ['', '/agent/v1']) {
      const other = await app.inject({ method: 'GET', url: `/.well-known/oauth-protected-resource${path}` });
      expect(other.statusCode).toBe(404);
    }
  });

  it.each(['/oauth/device_authorization', '/oauth/device/verify', '/oauth/introspect'])('has no route at %s', async (url) => {
    const response = await app.inject({ method: 'POST', url, headers: { cookie: adminCookie }, payload: {} });
    expect(response.statusCode).toBe(404);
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
        redirect_uris: ['cursor://callback', REDIRECT_URI, 'http://localhost.evil.example/callback'],
        grant_types: ['authorization_code', 'urn:ietf:params:oauth:grant-type:device_code'],
        token_endpoint_auth_method: 'none',
      },
    });
    expect(register.statusCode).toBe(201);
    const registered = register.json<Record<string, unknown>>();
    expect(registered).not.toHaveProperty('client_secret');
    expect(registered['grant_types']).toEqual(['authorization_code', 'refresh_token']);
    expect(registered['redirect_uris']).toEqual([REDIRECT_URI]);
    clientId = String(registered['client_id']);

    const authorize = await openAuthorize(adminCookie);
    expect(authorize.statusCode).toBe(302);
    expect(authorize.headers.location).toBe(`${ISSUER}/agent-request?client_id=${clientId}`);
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
      payload: { updatedAt: new Date().toISOString() },
    });
    expect(response.statusCode).toBe(404);
  });

  it('lets an administrator find and approve the pending client', async () => {
    const list = await app.inject({ method: 'GET', url: '/admin/agents/clients?state=PENDING', headers: { cookie: adminCookie } });
    expect(list.statusCode).toBe(200);
    const items = list.json<{ data: { id: string; clientId: string; grantCount: number }[] }>().data;
    const pending = items.find((item) => item.clientId === clientId);
    expect(pending?.grantCount).toBe(0);
    clientRowId = pending?.id ?? '';

    const stale = await app.inject({
      method: 'POST',
      url: `/admin/agents/clients/${clientRowId}/approve`,
      headers: { cookie: adminCookie },
      payload: { updatedAt: new Date(0).toISOString() },
    });
    expect(stale.statusCode).toBe(409);
    const approved = await approve(clientId);
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({ client: { state: 'APPROVED', grantCount: 0 } });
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
    const pending = await listed(nativeClientId);
    const approved = await approve(nativeClientId);
    expect(approved.statusCode).toBe(200);

    const authorize = (redirectUri: string) => openAuthorize(adminCookie, { client_id: nativeClientId, redirect_uri: redirectUri });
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
    expect(denials[0]?.metadata).toMatchObject({ agentName: 'Local assistant', scopes: ['projects:read'] });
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
    // The page loads nothing and may show its own style alone, by the hash of exactly that text.
    const style = /<style>(.*)<\/style>/.exec(response.body)?.[1] ?? '';
    const policy = response.headers['content-security-policy'];
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain(`style-src 'sha256-${createHash('sha256').update(style).digest('base64')}'`);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['content-type']).toContain('text/html');
  });

  it('stores nothing when the address of an unknown program is opened, and leads the person to our own page', async () => {
    const before = await testContext.client.auditLog.count();
    for (const cookie of [memberCookie, adminCookie]) {
      const opened = await openAuthorize(cookie, { client_id: ID_PAGE });
      expect(opened.statusCode).toBe(302);
      expect(opened.headers.location).toBe(`${ISSUER}/agent-request?client_id=${encodeURIComponent(ID_PAGE)}`);
      expect(opened.headers['cache-control']).toBe('no-store');
    }
    expect(await testContext.client.agentClient.count({ where: { clientId: ID_PAGE } })).toBe(0);
    expect(await testContext.client.auditLog.count()).toBe(before);
  });

  it.each(['image', 'iframe', 'embed', 'empty', 'script'])('refuses the address of a program named by an %s in a document', async (destination) => {
    for (const cookie of [memberCookie, '']) {
      const query = new URLSearchParams({ client_id: ID_PAGE, response_type: 'code' });
      const response = await app.inject({
        method: 'GET',
        url: `/oauth/authorize?${query}`,
        headers: { cookie, 'sec-fetch-dest': destination, 'sec-fetch-site': 'same-origin' },
      });
      expect(response.statusCode).toBe(403);
      expect(response.headers.location).toBeUndefined();
    }
    expect(await testContext.client.agentClient.count({ where: { clientId: ID_PAGE } })).toBe(0);
  });

  it.each([
    ['/oauth/authorize?client_id=x', 302],
    ['/.well-known/oauth-authorization-server', 200],
    ['/.well-known/oauth-protected-resource/mcp', 200],
    ['/auth/me/agents/connect', 401],
    ['/auth/me/agent-request?clientId=x', 401],
    ['/auth/me/project-agent-events', 401],
    ['/projects/550e8400-e29b-41d4-a716-446655440099/review-queue/count', 401],
  ])('refuses images of %s without spending the limit of the address they come from', async (url, normal) => {
    const load = (remoteAddress: string, headers: Record<string, string>) => app.inject({ method: 'GET', url, remoteAddress, headers });
    const page = { 'sec-fetch-dest': url.startsWith('/oauth') ? 'document' : 'empty', 'sec-fetch-mode': url.startsWith('/oauth') ? 'navigate' : 'cors' };
    const fresh = await load('198.51.100.1', page);
    const images = await Promise.all(
      Array.from({ length: 40 }, () => load('198.51.100.2', { 'sec-fetch-dest': 'image', 'sec-fetch-mode': 'no-cors' })),
    );
    expect(new Set(images.map(({ statusCode }) => statusCode))).toEqual(new Set([403]));
    const blind = await load('198.51.100.2', { 'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'no-cors' });
    expect(blind.statusCode).toBe(403);
    const after = await load('198.51.100.2', page);
    expect([fresh.statusCode, after.statusCode]).toEqual([normal, normal]);
    expect(Number(fresh.headers['x-ratelimit-remaining'])).toBeGreaterThan(0);
    expect(after.headers['x-ratelimit-remaining']).toBe(fresh.headers['x-ratelimit-remaining']);
  });

  it.each([
    '/auth/me/agents/connect',
    '/auth/me/agent-request?clientId=x',
    '/auth/me/project-agent-events',
    '/projects/550e8400-e29b-41d4-a716-446655440099/review-queue/count',
  ])('refuses fetches of %s by another site without spending the limit of the address they come from', async (url) => {
    const load = (remoteAddress: string, headers: Record<string, string>) => app.inject({ method: 'GET', url, remoteAddress, headers });
    const fetched = { 'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'cors' };
    const fresh = await load('198.51.100.3', fetched);
    for (const origin of ['https://evil.example', 'null', `${ISSUER}.evil.example`]) {
      const foreign = await Promise.all(Array.from({ length: 15 }, () => load('198.51.100.4', { ...fetched, origin, 'sec-fetch-site': 'cross-site' })));
      expect(new Set(foreign.map(({ statusCode }) => statusCode))).toEqual(new Set([403]));
    }
    const own = await load('198.51.100.4', { ...fetched, origin: ISSUER });
    const sameOrigin = await load('198.51.100.4', fetched);
    expect([own.statusCode, sameOrigin.statusCode]).toEqual([401, 401]);
    expect(Number(fresh.headers['x-ratelimit-remaining'])).toBeGreaterThan(0);
    expect(own.headers['x-ratelimit-remaining']).toBe(fresh.headers['x-ratelimit-remaining']);
  });

  it('lets a program that runs in a browser on another site read the discovery documents', async () => {
    for (const url of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource/mcp']) {
      const headers = { origin: 'https://assistant.example', 'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'cors', 'sec-fetch-site': 'cross-site' };
      const response = await app.inject({ method: 'GET', url, headers });
      expect(response.statusCode).toBe(200);
    }
  });

  it('starts from a page the person opens', async () => {
    const query = new URLSearchParams({ client_id: ID_PAGE });
    const response = await app.inject({ method: 'GET', url: `/oauth/authorize?${query}`, headers: { cookie: memberCookie, 'sec-fetch-dest': 'document' } });
    expect(response.statusCode).toBe(302);
  });

  it('records an unknown program once for an administrator when people ask for it, without reading its page', async () => {
    const waiting = { clientId: ID_PAGE, host: 'tool.example.test', name: null, status: 'waiting' };
    const url = `/auth/me/agent-request?clientId=${encodeURIComponent(ID_PAGE)}`;
    const before = await app.inject({ method: 'GET', url, headers: { cookie: memberCookie } });
    expect(before.json()).toEqual({ data: { ...waiting, status: 'unknown' } });
    for (const cookie of [memberCookie, adminCookie, memberCookie]) {
      const answer = await app.inject({ method: 'POST', url: '/auth/me/agent-request', headers: { cookie }, payload: { clientId: ID_PAGE } });
      expect(answer.statusCode).toBe(200);
      expect(answer.json()).toEqual({ data: waiting });
    }
    expect(await testContext.client.agentClient.count({ where: { clientId: ID_PAGE } })).toBe(1);
    expect(await listed(ID_PAGE)).toMatchObject({
      state: 'PENDING',
      createdVia: 'METADATA_DOCUMENT',
      redirectUris: [],
      reviewedAt: null,
      idPageHost: 'tool.example.test',
      requestedBy: { displayName: 'member@example.com' },
    });
  });

  it('refuses to approve a program whose ID page was never read', async () => {
    const response = await approve(ID_PAGE);
    expect(response.statusCode).toBe(409);
    expect(await listed(ID_PAGE)).toMatchObject({ state: 'PENDING' });
  });

  it('leads to the same page for a removed program, which cannot be asked for again', async () => {
    const shown = await listed(ID_PAGE);
    const removed = await app.inject({
      method: 'POST',
      url: `/admin/agents/clients/${shown?.id ?? ''}/remove`,
      headers: { cookie: adminCookie },
      payload: { updatedAt: shown?.updatedAt, grantCount: 0 },
    });
    expect(removed.statusCode).toBe(200);
    const page = await openAuthorize(memberCookie, { client_id: ID_PAGE });
    expect(page.headers.location).toBe(`${ISSUER}/agent-request?client_id=${encodeURIComponent(ID_PAGE)}`);
    const again = await app.inject({ method: 'POST', url: '/auth/me/agent-request', headers: { cookie: memberCookie }, payload: { clientId: ID_PAGE } });
    expect(again.json()).toMatchObject({ data: { status: 'removed' } });
    const rows = await testContext.client.agentClient.findMany({ where: { clientId: ID_PAGE } });
    expect(rows.map(({ state }) => state)).toEqual(['REMOVED']);
  });

  it('keeps a person who is not signed in on our own sign-in page, and refuses an address that is no ID page', async () => {
    const before = await testContext.client.agentClient.count();
    const visitor = await openAuthorize('', { client_id: 'https://other.example.test/client.json' });
    expect(visitor.headers.location).toContain('/login?redirect=');
    for (const address of ['https://127.0.0.1/client.json', 'http://tool.example.test/client.json', 'https://tool.example.test/<script>']) {
      const page = await openAuthorize(memberCookie, { client_id: address });
      expect(page.statusCode).toBe(400);
      expect(page.headers.location).toBeUndefined();
      expect(page.body).not.toContain('<script>');
    }
    expect(await testContext.client.agentClient.count()).toBe(before);
  });

  it('lets a preconfigured program start at once, and not while it is suspended', async () => {
    await app.agent.seedClients.execute(PRECONFIGURED_AGENT_CLIENTS);
    const program = { client_id: 'asciidocollab-gemini-cli', redirect_uri: 'http://localhost:41000/oauth/callback' };
    const started = await openAuthorize(memberCookie, program);
    expect(started.statusCode).toBe(302);
    expect(started.headers.location).toContain(`${ISSUER}/agent-consent?requestId=`);

    const shown = await listed(program.client_id);
    const lifecycle = async (action: string, payload?: object) => {
      const response = await app.inject({
        method: 'POST',
        url: `/admin/agents/clients/${shown?.id ?? ''}/${action}`,
        headers: { cookie: adminCookie },
        payload,
      });
      expect(response.statusCode).toBe(200);
    };
    await lifecycle('suspend');
    const suspended = await openAuthorize(memberCookie, program);
    expect(suspended.headers.location).toBe(`${ISSUER}/agent-request?client_id=${program.client_id}`);
    expect(await listed(program.client_id)).toMatchObject({ state: 'SUSPENDED' });
    const now = await listed(program.client_id);
    await lifecycle('reinstate', { updatedAt: now?.updatedAt });
    const again = await openAuthorize(memberCookie, program);
    expect(again.statusCode).toBe(302);
  });

  it('issues nothing for the internal agent interface', async () => {
    const page = await openAuthorize(adminCookie, { resource: AGENT_RESOURCE });
    expect(page.statusCode).toBe(400);
    expect(page.body).toContain('invalid_target');
  });

  it.each(['/oauth/token', '/oauth/revoke', '/oauth/register'])('reads at most 64 KiB at %s, which anyone may call', async (url) => {
    const send = (type: string, payload: string) => app.inject({ method: 'POST', url, remoteAddress: '198.51.100.5', headers: { 'content-type': type }, payload });
    const bodies: [string, string][] = [
      ['application/json', '{"client_name":"Agent"}'],
      ['application/x-www-form-urlencoded', 'grant_type=x&client_id=nobody&pad='],
    ];
    for (const [type, body] of bodies) {
      const long = await send(type, `${body}${' '.repeat(65_536)}`);
      expect([long.statusCode, long.json()]).toEqual([400, { error: 'invalid_request' }]);
      const short = await send(type, body);
      expect(short.json()).not.toEqual({ error: 'invalid_request' });
    }
  });

  it('refuses a form that repeats a parameter', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: FORM,
      payload: 'grant_type=refresh_token&grant_type=authorization_code',
    });
    expect(response.statusCode).toBe(400);
  });

  it('issues Bearer tokens through the code flow, which the MCP server trades for a short-lived one of its own', async () => {
    const { code, verifier } = await approvedCode();
    const issued = await codeExchange(code, verifier);
    expect(issued.headers['cache-control']).toBe('no-store');
    const tokens = issued.json<TokenResponse>();
    expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 600, scope: 'projects:read files:read' });
    expect(tokens.refresh_token).toEqual(expect.any(String));

    const traded = await exchange(tokens.access_token);
    expect(traded.statusCode).toBe(200);
    const { accessToken, expiresIn } = traded.json<{ accessToken: string; expiresIn: number }>();
    expect(Object.keys(traded.json())).toEqual(['accessToken', 'expiresIn', 'personId']);
    expect(expiresIn).toBeGreaterThan(0);
    expect(expiresIn).toBeLessThanOrEqual(300);

    const response = await probe(accessToken);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ grantId: expect.stringMatching(/^[\da-f-]{36}$/), via: 'mcp' });
  });

  it('takes each token only where it belongs', async () => {
    const tokens = await connectWithCode();
    const inner = await exchanged(tokens.access_token);
    expect(await probeStatus(tokens.access_token)).toBe(401);
    expect(await exchangeStatus(inner)).toBe(401);
    expect(await exchangeStatus(tokens.refresh_token ?? '')).toBe(401);
  });

  it('keeps a code usable after exchanges that fail its checks, and ends the grant when the code is replayed', async () => {
    const { code, verifier } = await approvedCode();
    const wrongVerifier = await codeExchange(code, base64url(randomBytes(32)));
    expect(wrongVerifier.statusCode).toBe(400);
    expect(wrongVerifier.json()).toMatchObject({ error: 'invalid_grant' });
    const wrongRedirect = await codeExchange(code, verifier, `${REDIRECT_URI}/elsewhere`);
    expect(wrongRedirect.json()).toMatchObject({ error: 'invalid_grant' });

    const real = await codeExchange(code, verifier);
    expect(real.statusCode).toBe(200);
    const tokens = real.json<TokenResponse>();
    const inner = await exchanged(tokens.access_token);
    expect(await probeStatus(inner)).toBe(200);

    const replay = await codeExchange(code, verifier);
    expect(replay.json()).toMatchObject({ error: 'invalid_grant' });
    expect(await probeStatus(inner)).toBe(401);
    expect(await exchangeStatus(tokens.access_token)).toBe(401);
  });

  it('refuses an agent request that carries the browser session cookie or an Origin, or no token', async () => {
    const tokens = await connectWithCode();
    const inner = await exchanged(tokens.access_token);

    const withCookie = await probe(inner, { cookie: adminCookie });
    expect(withCookie.statusCode).toBe(401);
    expect(withCookie.json()).toMatchObject({ type: expect.stringContaining('agent_credentials_required') });

    const withOrigin = await probe(inner, { origin: ISSUER });
    expect(withOrigin.statusCode).toBe(403);

    const without = await app.inject({ method: 'GET', url: PROBE_PATH, headers: { 'x-agent-internal-secret': INTERNAL_SECRET } });
    expect(without.statusCode).toBe(401);
    expect(without.headers['www-authenticate']).toBe('Bearer');

    expect(await probeStatus(inner)).toBe(200);
  });

  it('answers a good token without the service secret as an unknown route', async () => {
    const tokens = await connectWithCode();
    const inner = await exchanged(tokens.access_token);
    const response = await app.inject({ method: 'GET', url: PROBE_PATH, headers: { authorization: `Bearer ${inner}` } });
    expect(response.statusCode).toBe(404);
  });

  it('never lets an agent token stand in for a session on a browser route', async () => {
    const tokens = await connectWithCode();
    for (const token of [tokens.access_token, await exchanged(tokens.access_token)]) {
      const response = await app.inject({
        method: 'GET',
        url: '/api/projects',
        headers: { authorization: `Bearer ${token}`, 'x-agent-internal-secret': INTERNAL_SECRET },
      });
      expect(response.statusCode).toBe(401);
    }
  });

  it('decides a consent request once: a second answer from another tab is refused and nothing more is issued', async () => {
    const authorize = await openAuthorize(adminCookie);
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

  it('rotates the refresh token and ends the grant when a spent one comes back', async () => {
    const first = await connectWithCode();
    const refresh = { grant_type: 'refresh_token', client_id: clientId, refresh_token: first.refresh_token ?? '' };

    const rotated = await tokenRequest(refresh);
    expect(rotated.statusCode).toBe(200);
    const second = rotated.json<TokenResponse>();
    expect(second.refresh_token).not.toBe(first.refresh_token);
    const inner = await exchanged(second.access_token);
    expect(await probeStatus(inner)).toBe(200);

    const reused = await tokenRequest(refresh);
    expect(reused.statusCode).toBe(400);
    expect(reused.json()).toMatchObject({ error: 'invalid_grant' });
    expect(await probeStatus(inner)).toBe(401);
  });

  it.each(['access_token', 'refresh_token'] as const)('ends the token of the MCP server when the %s it came from is revoked', async (kind) => {
    const tokens = await connectWithCode();
    const inner = await exchanged(tokens.access_token);

    const revoked = await app.inject({
      method: 'POST',
      url: '/oauth/revoke',
      headers: FORM,
      payload: form({ client_id: clientId, token: tokens[kind] ?? '' }),
    });

    expect(revoked.statusCode).toBe(200);
    expect(await probeStatus(inner)).toBe(401);
    expect(await exchangeStatus(tokens.access_token)).toBe(401);
  });

  it('removes a client only with the state the administrator was shown, revoking its grants', async () => {
    const stale = await app.inject({
      method: 'POST',
      url: `/admin/agents/clients/${clientRowId}/remove`,
      headers: { cookie: adminCookie },
      payload: { updatedAt: new Date(0).toISOString(), grantCount: 0 },
    });
    expect(stale.statusCode).toBe(409);

    const tokens = await connectWithCode();
    const inner = await exchanged(tokens.access_token);
    const shown = await listed(clientId);
    const removed = await app.inject({
      method: 'POST',
      url: `/admin/agents/clients/${clientRowId}/remove`,
      headers: { cookie: adminCookie },
      payload: { updatedAt: shown?.updatedAt, grantCount: shown?.grantCount },
    });
    expect(removed.statusCode).toBe(200);
    expect(await probeStatus(inner)).toBe(401);
  });
});
