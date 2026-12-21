import Fastify from 'fastify';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileTreeEventBusPlugin } from '../../src/plugins/file-tree-event-bus';
import { eventsRoutes } from '../../src/routes/projects/events';
import { decorateApp } from '../helpers/decorate-app';
import { waitUntil } from '../helpers/wait-until';

// Mock requireAuth and project member check
jest.mock('../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

const openRequests: IncomingMessage[] = [];
const openReplies: ServerResponse[] = [];

async function buildTestServer(isMember: boolean) {
  const app = Fastify();
  openRequests.length = 0;
  openReplies.length = 0;
  // The SSE handler writes straight to the raw streams and only returns once the client
  // disconnects, so a test needs both halves of the connection to drive it to completion.
  app.addHook('onRequest', async (request, reply) => {
    openRequests.push(request.raw);
    openReplies.push(reply.raw);
  });
  await app.register(fileTreeEventBusPlugin);
  decorateApp(app, 'gitOperationWatcher', { watch: jest.fn(), watchActive: jest.fn().mockResolvedValue(undefined), watchConnect: jest.fn() });

  // Mock repos
  decorateApp(app, 'repos', {
    projectMember: {
      findByCompositeKey: jest.fn().mockResolvedValue(isMember ? { role: { value: 'editor' } } : null),
    },
  });
  decorateApp(app, 'config', { storage: { maxUploadSizeBytes: 20_971_520, path: '/tmp' } });
  decorateApp(app, 'stores', { fileStore: {}, yjsStateStore: {} });
  decorateApp(app, 'services', {});
  decorateApp(app, 'prisma', null);

  await app.register(eventsRoutes);
  await app.ready();
  return app;
}

describe('GET /projects/:projectId/events', () => {
  it('answers 400 for an id that names no project, without asking for a membership', async () => {
    const app = await buildTestServer(true);
    const response = await app.inject({ method: 'GET', url: '/projects/new/events' });
    expect(response.statusCode).toBe(400);
    expect(app.repos.projectMember.findByCompositeKey).not.toHaveBeenCalled();
    await app.close();
  });

  it('returns 403 for non-member', async () => {
    const app = await buildTestServer(false);
    const response = await app.inject({
      method: 'GET',
      url: '/projects/770e8400-e29b-41d4-a716-446655440003/events',
    });
    expect(response.statusCode).toBe(403);
    await app.close();
  });

  it('returns 200 with text/event-stream and cache-control headers for member', async () => {
    const app = await buildTestServer(true);

    // SSE connections keep open, so we test headers without waiting for the full response
    const pending = app.inject({
      method: 'GET',
      url: '/projects/770e8400-e29b-41d4-a716-446655440003/events',
    });
    // The stream stays open until the client goes away, so end it to read the response.
    await waitUntil(() => jest.mocked(app.gitOperationWatcher.watchActive).mock.calls.length > 0);
    openRequests[0].emit('close');
    openReplies[0].end();
    const response = await pending;

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/text\/event-stream/i);
    expect(response.headers['cache-control']).toMatch(/no-cache/i);

    await app.close();
  });

  it('calls fileTreeEventBus.subscribe with correct projectId', async () => {
    const app = await buildTestServer(true);
    const subscribeSpy = jest.spyOn(app.fileTreeEventBus, 'subscribe');

    const pending = app.inject({
      method: 'GET',
      url: '/projects/770e8400-e29b-41d4-a716-446655440003/events',
    });
    await waitUntil(() => jest.mocked(app.gitOperationWatcher.watchActive).mock.calls.length > 0);
    openRequests[0].emit('close');
    openReplies[0].end();
    await pending;

    expect(subscribeSpy).toHaveBeenCalledWith('770e8400-e29b-41d4-a716-446655440003', expect.any(Function));
    // A git operation may already be under way when the client connects.
    expect(app.gitOperationWatcher.watchActive).toHaveBeenCalledWith(
      expect.objectContaining({ value: '770e8400-e29b-41d4-a716-446655440003' }),
    );
    await app.close();
  });

  it('writes bus events and keepalive comments to the stream, then unsubscribes on disconnect', async () => {
    const app = await buildTestServer(true);
    const projectId = '770e8400-e29b-41d4-a716-446655440003';
    const setIntervalSpy = jest.spyOn(globalThis, 'setInterval');

    const pending = app.inject({ method: 'GET', url: `/projects/${projectId}/events` });
    await waitUntil(() => setIntervalSpy.mock.calls.some(([, delay]) => delay === 30_000));

    app.fileTreeEventBus.emit(projectId, { type: 'content-changed', fileNodeId: 'node-9' });

    const keepalive = setIntervalSpy.mock.calls.find(([, delay]) => delay === 30_000);
    expect(keepalive).toBeDefined();
    keepalive?.[0]();

    // A disconnect stops the keepalive timer and releases the bus subscription.
    openRequests[0].emit('close');
    await new Promise((resolve) => setTimeout(resolve, 10));
    app.fileTreeEventBus.emit(projectId, { type: 'content-changed', fileNodeId: 'node-after-close' });

    openReplies[0].end();
    const response = await pending;

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('data: {"type":"content-changed","fileNodeId":"node-9"}');
    expect(response.body).toContain(': keepalive');
    expect(response.body).not.toContain('node-after-close');

    setIntervalSpy.mockRestore();
    await app.close();
  });

  it('ends open streams so the server can close while clients are still connected', async () => {
    const app = await buildTestServer(true);
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const response = await fetch(`${address}/projects/770e8400-e29b-41d4-a716-446655440003/events`);
    expect(response.status).toBe(200);

    const closed = app.close().then(() => 'closed');
    const timedOut = new Promise((resolve) => setTimeout(() => resolve('still open'), 2000).unref());

    expect(await Promise.race([closed, timedOut])).toBe('closed');
    await expect(response.text()).resolves.toBe('');
  });
});
