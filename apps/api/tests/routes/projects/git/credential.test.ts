import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { GitWorkerTransportError } from '@asciidocollab/infrastructure';
import { gitCredentialRoutes } from '../../../../src/routes/projects/git/credential';
import { errorHandler } from '../../../../src/plugins/error-handler';

jest.mock('../../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => ACTOR_ID),
}));

const ACTOR_ID = '550e8400-e29b-41d4-a716-446655440001';
const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';
const NEW_TOKEN = 'ghp_brandnewtoken';

interface HarnessOptions {
  /** The caller's role on `PROJECT_ID`, or null for "not a member". */
  role?: string | null;
  /** What the worker's `rotateCredential` resolves to; defaults to a verified rotation. */
  clientResult?: unknown;
  /** When set, `rotateCredential` throws this instead of resolving. */
  clientError?: Error;
  /** Requests allowed per window before 429. */
  rateLimitMax?: number;
}

async function buildHarness(options: HarnessOptions = {}) {
  const { role = 'owner', clientResult = { ok: true, data: { tokenHint: '...oken' } }, clientError, rateLimitMax = 20 } =
    options;
  const rotateCredential = jest.fn(async (_input: unknown) => {
    if (clientError) throw clientError;
    return clientResult;
  });

  const app = Fastify();
  app.setErrorHandler(errorHandler);
  await app.register(rateLimit, { global: false });
  app.decorate('config', { git: { rateLimitMax, rateLimitWindow: 60_000 } } as never);
  app.decorate('repos', {
    projectMember: {
      findByCompositeKey: jest.fn(async () => (role === null ? null : { role: { value: role } })),
    },
    auditLog: { save: jest.fn() },
  } as never);
  app.decorate('stores', { gitWorkerClient: { rotateCredential } } as never);
  await app.register(gitCredentialRoutes);
  await app.ready();
  return { app, rotateCredential };
}

function rotateCredential(app: FastifyInstance, projectId: string, token = NEW_TOKEN) {
  return app.inject({ method: 'PUT', url: `/api/projects/${projectId}/git/credential`, payload: { token } });
}

describe('PUT /projects/:projectId/git/credential', () => {
  it('answers 200 {tokenHint} once the worker has verified and stored the new token', async () => {
    const { app, rotateCredential: workerRotate } = await buildHarness();

    const response = await rotateCredential(app, PROJECT_ID);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ tokenHint: '...oken' });
    expect(workerRotate).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID, token: NEW_TOKEN });

    await app.close();
  });

  it('forwards the account username a Bitbucket Data Center personal token belongs to', async () => {
    const { app, rotateCredential: workerRotate } = await buildHarness();

    const response = await app.inject({
      method: 'PUT',
      url: `/api/projects/${PROJECT_ID}/git/credential`,
      payload: { token: NEW_TOKEN, accountUsername: 'jsmith' },
    });

    expect(response.statusCode).toBe(200);
    expect(workerRotate).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      token: NEW_TOKEN,
      accountUsername: 'jsmith',
    });

    await app.close();
  });

  it('answers 400 for an over-long account username and never reaches the worker', async () => {
    const { app, rotateCredential: workerRotate } = await buildHarness();

    const response = await app.inject({
      method: 'PUT',
      url: `/api/projects/${PROJECT_ID}/git/credential`,
      payload: { token: NEW_TOKEN, accountUsername: 'x'.repeat(256) },
    });

    expect(response.statusCode).toBe(400);
    expect(workerRotate).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 200 {tokenHint: null} when the store reports no hint', async () => {
    const { app } = await buildHarness({ clientResult: { ok: true, data: { tokenHint: null } } });

    const response = await rotateCredential(app, PROJECT_ID);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ tokenHint: null });

    await app.close();
  });

  it('never returns the raw token in the response body', async () => {
    const { app } = await buildHarness();

    const response = await rotateCredential(app, PROJECT_ID);

    expect(response.body).not.toContain(NEW_TOKEN);

    await app.close();
  });

  it.each([
    ['AuthenticationFailedError', 401, 'authentication_failed'],
    ['RemoteAccessDeniedError', 422, 'remote_access_denied'],
    ['RepositoryUnreachableError', 422, 'repository_unreachable'],
    ['RemoteRepositoryNotFoundError', 422, 'remote_repository_not_found'],
    ['RemoteHostNotAllowedError', 422, 'remote_host_not_allowed'],
  ])('refuses a token the remote check rejects with %s as %i %s', async (errorName, status, code) => {
    const { app } = await buildHarness({ clientResult: { ok: false, error: errorName } });

    const response = await rotateCredential(app, PROJECT_ID);

    expect(response.statusCode).toBe(status);
    expect(response.json().error.code).toBe(code);
    expect(response.body).not.toContain(NEW_TOKEN);

    await app.close();
  });

  it('answers 404 repository_not_connected when the project has no repository to rotate for', async () => {
    const { app } = await buildHarness({ clientResult: { ok: false, error: 'RepositoryNotConnectedError' } });

    const response = await rotateCredential(app, PROJECT_ID);

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('repository_not_connected');

    await app.close();
  });

  it('answers 502 when the git worker cannot be reached, without leaking the token', async () => {
    const { app } = await buildHarness({ clientError: new GitWorkerTransportError(`down ${NEW_TOKEN}`) });

    const response = await rotateCredential(app, PROJECT_ID);

    expect(response.statusCode).toBe(502);
    expect(response.json().error.code).toBe('git_worker_unavailable');
    expect(response.body).not.toContain(NEW_TOKEN);

    await app.close();
  });

  it('answers 403 for a non-owner and never reaches the worker', async () => {
    const { app, rotateCredential: workerRotate } = await buildHarness({ role: 'editor' });

    const response = await rotateCredential(app, PROJECT_ID);

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('insufficient_role');
    expect(workerRotate).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 403 for a non-member and never reaches the worker', async () => {
    const { app, rotateCredential: workerRotate } = await buildHarness({ role: null });

    const response = await rotateCredential(app, PROJECT_ID);

    expect(response.statusCode).toBe(403);
    expect(workerRotate).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 400 when the token is missing', async () => {
    const { app, rotateCredential: workerRotate } = await buildHarness();

    const response = await app.inject({ method: 'PUT', url: `/api/projects/${PROJECT_ID}/git/credential`, payload: {} });

    expect(response.statusCode).toBe(400);
    expect(workerRotate).not.toHaveBeenCalled();

    await app.close();
  });

  it('answers 429 once the caller has spent the git rate limit', async () => {
    const { app } = await buildHarness({ rateLimitMax: 1 });

    const first = await rotateCredential(app, PROJECT_ID);
    const second = await rotateCredential(app, PROJECT_ID);

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(429);

    await app.close();
  });
});
