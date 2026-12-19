import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { GitWorkerTransportError } from '@asciidocollab/infrastructure';
import { gitRemoteBranchesRoutes } from '../../../src/routes/git/remote-branches';
import { errorHandler } from '../../../src/plugins/error-handler';

jest.mock('../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

const TOKEN = 'ghp_typedbutnotyetsubmitted1234567890';
const VALID_BODY = { provider: 'github', remoteUrl: 'https://github.com/acme/handbook.git', token: TOKEN };

interface HarnessOptions {
  /** What the worker's `listRemoteBranches` resolves to; defaults to a two-branch remote. */
  clientResult?: unknown;
  /** When set, `listRemoteBranches` throws this instead of resolving. */
  clientError?: Error;
  /** Requests allowed per window before 429. */
  rateLimitMax?: number;
  /** Installs the real `requireAuth` preHandler over an empty session instead of the mock. */
  unauthenticated?: boolean;
}

async function buildHarness(options: HarnessOptions = {}) {
  const {
    clientResult = { ok: true, data: { defaultBranch: 'main', branches: ['develop', 'main'] } },
    clientError,
    rateLimitMax = 20,
  } = options;
  const listRemoteBranches = jest.fn(async (_input: unknown) => {
    if (clientError) throw clientError;
    return clientResult;
  });

  const app = Fastify();
  app.setErrorHandler(errorHandler);
  await app.register(rateLimit, { global: false });
  if (options.unauthenticated) {
    const { requireAuth: realRequireAuth } = jest.requireActual<typeof import('../../../src/plugins/require-auth')>(
      '../../../src/plugins/require-auth',
    );
    app.addHook('preHandler', async (request) => {
      Object.assign(request, { session: {} });
    });
    app.addHook('preHandler', realRequireAuth);
  }
  app.decorate('config', { git: { rateLimitMax, rateLimitWindow: 60_000 } } as never);
  app.decorate('stores', { gitWorkerClient: { listRemoteBranches } } as never);
  await app.register(gitRemoteBranchesRoutes);
  await app.ready();
  return { app, listRemoteBranches };
}

function listBranches(app: FastifyInstance, payload: Record<string, unknown> = VALID_BODY) {
  return app.inject({ method: 'POST', url: '/api/git/remote-branches', payload });
}

describe('POST /api/git/remote-branches', () => {
  it("answers 200 with the remote's default branch and branches, never echoing the token", async () => {
    const { app, listRemoteBranches } = await buildHarness();

    const response = await listBranches(app);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ defaultBranch: 'main', branches: ['develop', 'main'] });
    expect(response.body).not.toContain(TOKEN);
    expect(listRemoteBranches).toHaveBeenCalledWith({ provider: 'github', remoteUrl: VALID_BODY.remoteUrl, token: TOKEN });

    await app.close();
  });

  it('forwards a Bitbucket Data Center lookup with the account username a personal token belongs to', async () => {
    const { app, listRemoteBranches } = await buildHarness();
    const remoteUrl = 'https://bitbucket.example.com:7990/bitbucket/scm/DOCS/handbook.git';

    const response = await listBranches(app, {
      provider: 'bitbucket-datacenter',
      remoteUrl,
      token: TOKEN,
      accountUsername: 'jsmith',
      serverUrl: 'https://elsewhere.example',
    });

    expect(response.statusCode).toBe(200);
    // The worker derives the server from the clone URL; a server URL a client still sends is dropped.
    expect(listRemoteBranches).toHaveBeenCalledWith({
      provider: 'bitbucket-datacenter',
      remoteUrl,
      token: TOKEN,
      accountUsername: 'jsmith',
    });

    await app.close();
  });

  it('forwards a Bitbucket Cloud lookup under the legacy `bitbucket` provider value', async () => {
    const { app, listRemoteBranches } = await buildHarness();

    const response = await listBranches(app, {
      provider: 'bitbucket',
      remoteUrl: 'https://bitbucket.org/acme/handbook.git',
      token: TOKEN,
    });

    expect(response.statusCode).toBe(200);
    expect(listRemoteBranches).toHaveBeenCalledWith({
      provider: 'bitbucket',
      remoteUrl: 'https://bitbucket.org/acme/handbook.git',
      token: TOKEN,
    });

    await app.close();
  });

  it.each([
    ['a missing provider', { remoteUrl: 'https://github.com/acme/handbook.git', token: TOKEN }],
    ['an unknown provider', { ...VALID_BODY, provider: 'gitea' }],
    ['an over-long account username', { ...VALID_BODY, accountUsername: 'x'.repeat(256) }],
    ['an account username that is not text', { ...VALID_BODY, accountUsername: { name: 'jsmith' } }],
  ])('answers 400 for %s without contacting the worker', async (_label, payload) => {
    const { app, listRemoteBranches } = await buildHarness();

    const response = await listBranches(app, payload);

    expect(response.statusCode).toBe(400);
    expect(listRemoteBranches).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 200 with no branches for an empty remote', async () => {
    const { app } = await buildHarness({ clientResult: { ok: true, data: { defaultBranch: null, branches: [] } } });

    const response = await listBranches(app);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ defaultBranch: null, branches: [] });

    await app.close();
  });

  it.each([
    ['AuthenticationFailedError', 401, 'authentication_failed'],
    ['RemoteAccessDeniedError', 422, 'remote_access_denied'],
    ['RemoteRepositoryNotFoundError', 422, 'remote_repository_not_found'],
    ['RepositoryUnreachableError', 422, 'repository_unreachable'],
    ['RemoteHostNotAllowedError', 422, 'remote_host_not_allowed'],
    ['ValidationError', 400, 'validation_error'],
  ])('maps a %s from the worker to %i %s', async (errorName, status, code) => {
    const { app } = await buildHarness({ clientResult: { ok: false, error: errorName } });

    const response = await listBranches(app);

    expect(response.statusCode).toBe(status);
    expect(response.json().error.code).toBe(code);
    expect(response.body).not.toContain(TOKEN);

    await app.close();
  });

  it('answers 502 when the git worker cannot be reached, without leaking the token', async () => {
    const { app } = await buildHarness({ clientError: new GitWorkerTransportError(`worker down ${TOKEN}`) });

    const response = await listBranches(app);

    expect(response.statusCode).toBe(502);
    expect(response.json().error.code).toBe('git_worker_unavailable');
    expect(response.body).not.toContain(TOKEN);

    await app.close();
  });

  it.each([
    ['malformed', 'https://example.com/x.git; rm -rf /'],
    ['plain HTTP', 'http://example.com/x.git'],
  ])('answers 400 for a %s remote URL without contacting the worker', async (_label, remoteUrl) => {
    const { app, listRemoteBranches } = await buildHarness();

    const response = await listBranches(app, { ...VALID_BODY, remoteUrl });

    expect(response.statusCode).toBe(400);
    expect(listRemoteBranches).not.toHaveBeenCalled();

    await app.close();
  });

  it('refuses a remote URL carrying a user name and token without contacting the worker or repeating it', async () => {
    const { app, listRemoteBranches } = await buildHarness();

    const response = await listBranches(app, { ...VALID_BODY, remoteUrl: 'https://octocat:ghp_inTheUrl@github.com/acme/handbook.git' });

    expect(response.statusCode).toBe(422);
    expect(response.json().error.code).toBe('remote_url_has_credentials');
    expect(response.body).not.toContain('ghp_inTheUrl');
    expect(listRemoteBranches).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 400 when the token is missing or empty, without contacting the worker', async () => {
    const { app, listRemoteBranches } = await buildHarness();

    const missing = await listBranches(app, { provider: 'github', remoteUrl: VALID_BODY.remoteUrl });
    const empty = await listBranches(app, { ...VALID_BODY, token: '' });

    expect(missing.statusCode).toBe(400);
    expect(empty.statusCode).toBe(400);
    expect(listRemoteBranches).not.toHaveBeenCalled();

    await app.close();
  });

  it('refuses a token sent in the query string rather than the body', async () => {
    const { app, listRemoteBranches } = await buildHarness();

    const response = await app.inject({
      method: 'POST',
      url: `/api/git/remote-branches?token=${TOKEN}`,
      payload: VALID_BODY,
    });

    expect(response.statusCode).toBe(400);
    expect(listRemoteBranches).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 401 when the caller is not authenticated', async () => {
    const { app, listRemoteBranches } = await buildHarness({ unauthenticated: true });

    const response = await listBranches(app);

    expect(response.statusCode).toBe(401);
    expect(listRemoteBranches).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 429 once the caller has spent the git rate limit', async () => {
    const { app } = await buildHarness({ rateLimitMax: 1 });

    const first = await listBranches(app);
    const second = await listBranches(app);

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(429);

    await app.close();
  });

  it('is not a GET: a lookup that would put the token in a URL is not routed', async () => {
    const { app } = await buildHarness();

    const response = await app.inject({ method: 'GET', url: '/api/git/remote-branches' });

    expect(response.statusCode).toBe(404);

    await app.close();
  });
});
