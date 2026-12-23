import Fastify, { type FastifyInstance } from 'fastify';
import { contentWriteTrackerPlugin } from '../../src/plugins/content-write-tracker';
import { waitUntil } from '../helpers/wait-until';

const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';
const OTHER_PROJECT_ID = '550e8400-e29b-41d4-a716-446655440003';

describe('tracking the writes to a project that are still running', () => {
  let app: FastifyInstance;
  let finishWrite: () => void;
  let running: number;

  beforeEach(async () => {
    const write = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    running = 0;
    app = Fastify();
    await app.register(contentWriteTrackerPlugin);
    // Registered in a nested scope, as every real route is.
    await app.register(async (scope) => {
      scope.delete('/projects/:projectId/files/:fileNodeId', async (_request, reply) => {
        running += 1;
        await write;
        return reply.status(204).send();
      });
      scope.put('/projects/:projectId/files/:fileNodeId/content', async () => {
        running += 1;
        await write;
        throw new Error('disk full');
      });
      scope.get('/projects/:projectId/files', async () => {
        running += 1;
        await write;
        return [];
      });
      scope.post('/api/projects/:projectId/git/commit', async () => {
        running += 1;
        await write;
        return {};
      });
    });
    await app.ready();
  });

  afterEach(async () => {
    finishWrite();
    await app.close();
  });

  it('is settled at once when nothing is being written', async () => {
    await expect(app.contentWrites.settled(PROJECT_ID, 10)).resolves.toBe(true);
  });

  it('waits for a delete that is still running, then reports it settled', async () => {
    const request = app.inject({ method: 'DELETE', url: `/projects/${PROJECT_ID}/files/f1` }).then((response) => response);
    await waitUntil(() => running === 1);
    await expect(app.contentWrites.settled(PROJECT_ID, 20)).resolves.toBe(false);

    const settled = app.contentWrites.settled(PROJECT_ID, 5000);
    finishWrite();

    await expect(settled).resolves.toBe(true);
    const response = await request;
    expect(response.statusCode).toBe(204);
    await expect(app.contentWrites.settled(PROJECT_ID, 10)).resolves.toBe(true);
  });

  it('releases a write that failed', async () => {
    const request = app.inject({ method: 'PUT', url: `/projects/${PROJECT_ID}/files/f1/content` }).then((response) => response);
    await waitUntil(() => running === 1);
    await expect(app.contentWrites.settled(PROJECT_ID, 20)).resolves.toBe(false);

    finishWrite();

    const response = await request;
    expect(response.statusCode).toBe(500);
    await expect(app.contentWrites.settled(PROJECT_ID, 10)).resolves.toBe(true);
  });

  it('ignores reads, git actions and other projects', async () => {
    const requests = [
      app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/files` }).then((response) => response),
      app.inject({ method: 'POST', url: `/api/projects/${PROJECT_ID}/git/commit` }).then((response) => response),
      app.inject({ method: 'DELETE', url: `/projects/${OTHER_PROJECT_ID}/files/f1` }).then((response) => response),
    ];
    await waitUntil(() => running === 3);

    await expect(app.contentWrites.settled(PROJECT_ID, 10)).resolves.toBe(true);

    finishWrite();
    await Promise.all(requests);
  });
});
