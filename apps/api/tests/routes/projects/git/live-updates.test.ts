import Fastify, { type FastifyInstance } from 'fastify';
import {
  GitProvider,
  GitRepositoryId,
  ProjectId,
  RepositoryWebhook,
  RepositoryWebhookId,
} from '@asciidocollab/domain';
import { gitLiveUpdatesRoutes } from '../../../../src/routes/projects/git/live-updates';
import { errorHandler } from '../../../../src/plugins/error-handler';
import { decorateApp } from '../../../helpers/decorate-app';

jest.mock('../../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => ACTOR_ID),
}));

const ACTOR_ID = '550e8400-e29b-41d4-a716-446655440001';
const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';

function webhook(status: 'ACTIVE' | 'FAILED'): RepositoryWebhook {
  return new RepositoryWebhook(
    RepositoryWebhookId.create('550e8400-e29b-41d4-a716-446655440061'),
    ProjectId.create(PROJECT_ID),
    GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440063'),
    GitProvider.create('github'),
    status,
    status === 'ACTIVE' ? '42' : null,
    status === 'FAILED' ? 'insufficient_permission' : null,
  );
}

interface ServerOptions {
  role?: string | null;
  connected?: boolean;
  stored?: RepositoryWebhook | null;
  database?: boolean;
}

async function buildServer(options: ServerOptions = {}): Promise<FastifyInstance> {
  const { role = 'viewer', connected = true, stored = null, database = true } = options;
  const app = Fastify();
  app.setErrorHandler(errorHandler);
  decorateApp(app, 'repos', {
    projectMember: {
      findByCompositeKey: jest.fn(async () => (role === null ? null : { role: { value: role } })),
    },
    auditLog: { save: jest.fn() },
    gitRepository: {
      findByProjectId: jest.fn(async () => (connected ? { provider: GitProvider.create('github') } : null)),
    },
  });
  decorateApp(app, 'services', {
    repositoryWebhookRepository: database ? { findByProjectId: jest.fn(async () => stored) } : undefined,
  });
  await app.register(gitLiveUpdatesRoutes);
  await app.ready();
  return app;
}

function getLiveUpdates(app: FastifyInstance, projectId: string = PROJECT_ID) {
  return app.inject({ method: 'GET', url: `/api/projects/${projectId}/git/live-updates` });
}

describe('GET /api/projects/:projectId/git/live-updates', () => {
  it('reports webhook delivery for a repository whose hook is registered', async () => {
    const app = await buildServer({ stored: webhook('ACTIVE') });

    const response = await getLiveUpdates(app);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      mode: 'webhook',
      reason: null,
      delivery: 'awaiting_first',
      failureDetail: null,
      lastDeliveryAt: null,
      provider: 'github',
    });
    await app.close();
  });

  it('says when the last verified delivery arrived', async () => {
    const deliveredAt = new Date('2026-12-01T10:00:00.000Z');
    const app = await buildServer({ stored: webhook('ACTIVE').withDelivery(deliveredAt, false) });

    const response = await getLiveUpdates(app);

    expect(response.json()).toMatchObject({ delivery: 'arriving', lastDeliveryAt: '2026-12-01T10:00:00.000Z' });
    await app.close();
  });

  it("passes on the provider's explanation of a refused registration", async () => {
    const refused = webhook('FAILED').failed('provider_rejected', new Date(), 'Not an allowed webhook destination: URL resolution failed');
    const app = await buildServer({ stored: refused });

    const response = await getLiveUpdates(app);

    expect(response.json()).toMatchObject({
      mode: 'polling',
      reason: 'provider_rejected',
      failureDetail: 'Not an allowed webhook destination: URL resolution failed',
    });
    await app.close();
  });

  it('reports polling with the refusal reason when registration failed', async () => {
    const app = await buildServer({ stored: webhook('FAILED') });

    const response = await getLiveUpdates(app);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      mode: 'polling',
      reason: 'insufficient_permission',
      delivery: null,
      failureDetail: null,
      lastDeliveryAt: null,
      provider: 'github',
    });
    await app.close();
  });

  it('reports polling as pending before the worker has attempted registration', async () => {
    const app = await buildServer({ stored: null });

    const response = await getLiveUpdates(app);

    expect(response.json()).toEqual({
      mode: 'polling',
      reason: 'pending',
      delivery: null,
      failureDetail: null,
      lastDeliveryAt: null,
      provider: 'github',
    });
    await app.close();
  });

  it('returns 403 to a caller who is not a project member', async () => {
    const app = await buildServer({ role: null, stored: webhook('ACTIVE') });

    const response = await getLiveUpdates(app);

    expect(response.statusCode).toBe(403);
    await app.close();
  });

  it('returns 404 when the project has no connected repository', async () => {
    const app = await buildServer({ connected: false });

    const response = await getLiveUpdates(app);

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { code: 'repository_not_connected' } });
    await app.close();
  });

  it('answers 503 when the server has no webhook store to read', async () => {
    const app = await buildServer({ database: false });

    const response = await getLiveUpdates(app);

    expect(response.statusCode).toBe(503);
    await app.close();
  });
});
