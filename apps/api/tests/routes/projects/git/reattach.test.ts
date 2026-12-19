import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { GitWorkerTransportError } from '@asciidocollab/infrastructure';
import { gitReattachRoutes } from '../../../../src/routes/projects/git/reattach';
import { errorHandler } from '../../../../src/plugins/error-handler';

jest.mock('../../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => ACTOR_ID),
}));

const ACTOR_ID = '550e8400-e29b-41d4-a716-446655440001';
const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';

interface HarnessOptions {
  /** The caller's role on `PROJECT_ID`, or null for "not a member". */
  role?: string | null;
  /** What the worker's `reattach` resolves to; defaults to a created working tree. */
  clientResult?: unknown;
  /** When set, `reattach` throws this instead of resolving. */
  clientError?: Error;
}

async function buildHarness(options: HarnessOptions = {}) {
  const { role = 'editor', clientResult = { ok: true, data: { reattached: true, branch: 'main' } }, clientError } = options;
  const reattach = jest.fn(async (_input: unknown) => {
    if (clientError) throw clientError;
    return clientResult;
  });

  const app = Fastify();
  app.setErrorHandler(errorHandler);
  await app.register(rateLimit, { global: false });
  app.decorate('config', { git: { rateLimitMax: 20, rateLimitWindow: 60_000 } } as never);
  app.decorate('repos', {
    projectMember: {
      findByCompositeKey: jest.fn(async () => (role === null ? null : { role: { value: role } })),
    },
    auditLog: { save: jest.fn() },
  } as never);
  app.decorate('stores', { gitWorkerClient: { reattach } } as never);
  await app.register(gitReattachRoutes);
  await app.ready();
  return { app, reattach };
}

const URL = `/api/projects/${PROJECT_ID}/git/reattach`;

describe('POST /projects/:projectId/git/reattach', () => {
  it('answers 200 with the branch once the worker has re-attached the working tree', async () => {
    const { app, reattach } = await buildHarness();

    const response = await app.inject({ method: 'POST', url: URL });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ reattached: true, branch: 'main' });
    expect(reattach).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID });
    await app.close();
  });

  it('answers 403 for a viewer and never reaches the worker', async () => {
    const { app, reattach } = await buildHarness({ role: 'viewer' });

    const response = await app.inject({ method: 'POST', url: URL });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('insufficient_role');
    expect(reattach).not.toHaveBeenCalled();
    await app.close();
  });

  it('answers 403 for a caller who is not a member', async () => {
    const { app, reattach } = await buildHarness({ role: null });

    const response = await app.inject({ method: 'POST', url: URL });

    expect(response.statusCode).toBe(403);
    expect(reattach).not.toHaveBeenCalled();
    await app.close();
  });

  it('answers 404 when the project has no connected repository', async () => {
    const { app } = await buildHarness({ clientResult: { ok: false, error: 'RepositoryNotConnectedError' } });

    const response = await app.inject({ method: 'POST', url: URL });

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('repository_not_connected');
    await app.close();
  });

  it("answers the remote's refusal when the stored token no longer works", async () => {
    const { app } = await buildHarness({ clientResult: { ok: false, error: 'AuthenticationFailedError' } });

    const response = await app.inject({ method: 'POST', url: URL });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('authentication_failed');
    await app.close();
  });

  it('answers 502 when the git worker cannot be reached', async () => {
    const { app } = await buildHarness({ clientError: new GitWorkerTransportError('worker down') });

    const response = await app.inject({ method: 'POST', url: URL });

    expect(response.statusCode).toBe(502);
    expect(response.json().error.code).toBe('git_worker_unavailable');
    await app.close();
  });
});
