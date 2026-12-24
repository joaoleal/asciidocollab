import Fastify from 'fastify';
import { ProjectId, ProjectMember, Role, UserId } from '@asciidocollab/domain';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileTreeEventBusPlugin } from '../../src/plugins/file-tree-event-bus';
import { eventsRoutes } from '../../src/routes/projects/events';
import { HELD_EVENTS_MAX } from '../../src/lib/recheck-gate';
import { decorateApp } from '../helpers/decorate-app';
import { waitUntil } from '../helpers/wait-until';

// Mock requireAuth and project member check
jest.mock('../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

const PROJECT_ID = '770e8400-e29b-41d4-a716-446655440003';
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

/**
 * Builds the membership the stand-in repository finds for the signed-in person.
 *
 * @returns An editor's membership of the project.
 */
function member(): ProjectMember {
  return new ProjectMember(ProjectId.create(PROJECT_ID), UserId.create('550e8400-e29b-41d4-a716-446655440001'), Role.create('editor'));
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

  it('sends an agent request without its text or who asked', async () => {
    const app = await buildTestServer(true);
    const pending = app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/events` });
    await new Promise((resolve) => setTimeout(resolve, 50));
    app.fileTreeEventBus.emit(PROJECT_ID, {
      type: 'agent-request',
      requestId: 'r1',
      grantId: 'g1',
      threadId: 't1',
      from: { displayName: 'Ana', kind: 'person' },
      text: 'Fix it',
    });
    openReplies[0].end();
    const response = await pending;
    expect(response.body).toContain('data: {"type":"agent-request","requestId":"r1","grantId":"g1","threadId":"t1"}\n\n');
    await app.close();
  });

  it('ends a removed member’s stream when the members change, and no one else’s', async () => {
    const app = await buildTestServer(true);
    const url = `/projects/${PROJECT_ID}/events`;
    const removed = app.inject({ method: 'GET', url });
    await new Promise((resolve) => setTimeout(resolve, 50));
    app.fileTreeEventBus.emit(PROJECT_ID, { type: 'members-changed' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(openReplies[0].writableEnded).toBe(false);

    jest.mocked(app.repos.projectMember.findByCompositeKey).mockResolvedValue(null);
    app.fileTreeEventBus.emit(PROJECT_ID, { type: 'members-changed' });
    const response = await removed;
    app.fileTreeEventBus.emit(PROJECT_ID, { type: 'content-changed', fileNodeId: 'node-after-removal' });
    expect(response.body).not.toContain('node-after-removal');
    await app.close();
  });

  it('holds back events published while the membership is checked again, so a removed member hears none of them', async () => {
    const app = await buildTestServer(true);
    const pending = app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/events` });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const lookup = Promise.withResolvers<ProjectMember | null>();
    jest.mocked(app.repos.projectMember.findByCompositeKey).mockReturnValue(lookup.promise);
    app.fileTreeEventBus.emit(PROJECT_ID, { type: 'members-changed' });
    app.fileTreeEventBus.emit(PROJECT_ID, { type: 'content-changed', fileNodeId: 'node-during-check' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    lookup.resolve(null);
    const response = await pending;
    expect(response.body).not.toContain('node-during-check');
    expect(response.body).not.toContain('members-changed');
    await app.close();
  });

  it('delivers the held-back events in order once the membership is confirmed', async () => {
    const app = await buildTestServer(true);
    const pending = app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/events` });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const lookup = Promise.withResolvers<ProjectMember | null>();
    jest.mocked(app.repos.projectMember.findByCompositeKey).mockReturnValue(lookup.promise);
    app.fileTreeEventBus.emit(PROJECT_ID, { type: 'members-changed' });
    app.fileTreeEventBus.emit(PROJECT_ID, { type: 'content-changed', fileNodeId: 'node-during-check' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    lookup.resolve(new ProjectMember(ProjectId.create(PROJECT_ID), UserId.create('550e8400-e29b-41d4-a716-446655440001'), Role.create('editor')));
    await new Promise((resolve) => setTimeout(resolve, 10));
    app.fileTreeEventBus.emit(PROJECT_ID, { type: 'content-changed', fileNodeId: 'node-after-check' });
    openReplies[0].end();
    const response = await pending;
    const order = ['"members-changed"', 'node-during-check', 'node-after-check'].map((text) => response.body.indexOf(text));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order.toSorted((a, b) => a - b)).toEqual(order);
    await app.close();
  });

  describe('when a membership check cannot be made', () => {
    /**
     * Opens a member's stream and finds its keepalive.
     *
     * @param app - The server the stream is opened on.
     * @param setIntervalSpy - Watches the keepalive timer being set.
     * @returns The pending response and a function that runs one keepalive.
     */
    async function openStream(app: Awaited<ReturnType<typeof buildTestServer>>, setIntervalSpy: jest.SpyInstance) {
      const pending = app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/events` });
      await new Promise((resolve) => setTimeout(resolve, 50));
      const keepalive = setIntervalSpy.mock.calls.find(([, delay]) => delay === 30_000)?.[0];
      if (typeof keepalive !== 'function') throw new Error('no keepalive');
      return { pending, keepalive: (): void => keepalive() };
    }

    let setIntervalSpy: jest.SpyInstance;
    beforeEach(() => {
      setIntervalSpy = jest.spyOn(globalThis, 'setInterval');
    });
    afterEach(() => {
      setIntervalSpy.mockRestore();
    });

    it('keeps holding what was published meanwhile, delivering none of it', async () => {
      const app = await buildTestServer(true);
      const { pending } = await openStream(app, setIntervalSpy);
      jest.mocked(app.repos.projectMember.findByCompositeKey).mockRejectedValue(new Error('the database is away'));
      app.fileTreeEventBus.emit(PROJECT_ID, { type: 'members-changed' });
      app.fileTreeEventBus.emit(PROJECT_ID, { type: 'content-changed', fileNodeId: 'node-during-check' });
      await new Promise((resolve) => setTimeout(resolve, 10));
      app.fileTreeEventBus.emit(PROJECT_ID, { type: 'content-changed', fileNodeId: 'node-after-failure' });
      await new Promise((resolve) => setTimeout(resolve, 10));
      openReplies[0].end();
      const response = await pending;
      expect(response.body).not.toContain('members-changed');
      expect(response.body).not.toContain('node-during-check');
      expect(response.body).not.toContain('node-after-failure');
      await app.close();
    });

    it('delivers the held events in order once a later check confirms the membership', async () => {
      const app = await buildTestServer(true);
      const { pending, keepalive } = await openStream(app, setIntervalSpy);
      jest.mocked(app.repos.projectMember.findByCompositeKey).mockRejectedValueOnce(new Error('the database is away'));
      app.fileTreeEventBus.emit(PROJECT_ID, { type: 'members-changed' });
      app.fileTreeEventBus.emit(PROJECT_ID, { type: 'content-changed', fileNodeId: 'node-during-check' });
      await new Promise((resolve) => setTimeout(resolve, 10));
      app.fileTreeEventBus.emit(PROJECT_ID, { type: 'content-changed', fileNodeId: 'node-after-failure' });
      jest.mocked(app.repos.projectMember.findByCompositeKey).mockResolvedValue(member());
      keepalive();
      await new Promise((resolve) => setTimeout(resolve, 10));
      app.fileTreeEventBus.emit(PROJECT_ID, { type: 'content-changed', fileNodeId: 'node-after-confirmation' });
      openReplies[0].end();
      const response = await pending;
      const order = ['"members-changed"', 'node-during-check', 'node-after-failure', 'node-after-confirmation'].map((text) =>
        response.body.indexOf(text),
      );
      expect(order.every((at) => at >= 0)).toBe(true);
      expect(order.toSorted((a, b) => a - b)).toEqual(order);
      await app.close();
    });

    it('runs one check while another hangs and queues at most one more', async () => {
      const app = await buildTestServer(true);
      const { pending, keepalive } = await openStream(app, setIntervalSpy);
      const lookup = jest.mocked(app.repos.projectMember.findByCompositeKey);
      const hanging = Promise.withResolvers<ProjectMember | null>();
      lookup.mockClear();
      lookup.mockReturnValueOnce(hanging.promise).mockResolvedValue(member());
      app.fileTreeEventBus.emit(PROJECT_ID, { type: 'members-changed' });
      for (let tick = 0; tick < 5; tick += 1) keepalive();
      app.fileTreeEventBus.emit(PROJECT_ID, { type: 'members-changed' });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(lookup).toHaveBeenCalledTimes(1);
      hanging.resolve(member());
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(lookup).toHaveBeenCalledTimes(2);
      openReplies[0].end();
      await pending;
      await app.close();
    });

    it('ends the stream once more events wait than it holds, rather than drop some', async () => {
      const app = await buildTestServer(true);
      const { pending } = await openStream(app, setIntervalSpy);
      jest.mocked(app.repos.projectMember.findByCompositeKey).mockReturnValue(new Promise(() => undefined));
      app.fileTreeEventBus.emit(PROJECT_ID, { type: 'members-changed' });
      for (let index = 0; index < HELD_EVENTS_MAX; index += 1) {
        app.fileTreeEventBus.emit(PROJECT_ID, { type: 'content-changed', fileNodeId: `node-${index}` });
      }
      const ended = await Promise.race([
        pending.then(() => 'ended'),
        new Promise((resolve) => setTimeout(() => resolve('still open'), 500)),
      ]);
      expect(ended).toBe('ended');
      const response = await pending;
      expect(response.body).not.toContain('node-');
      await app.close();
    });
  });

  it('checks the membership with every keepalive, ending the stream after three checks in a row failed', async () => {
    const app = await buildTestServer(true);
    const setIntervalSpy = jest.spyOn(globalThis, 'setInterval');
    const pending = app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/events` });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const keepalive = setIntervalSpy.mock.calls.find(([, delay]) => delay === 30_000)?.[0];
    if (keepalive === undefined) throw new Error('no keepalive');
    jest.mocked(app.repos.projectMember.findByCompositeKey).mockRejectedValue(new Error('the database is away'));
    for (let failures = 1; failures <= 3; failures += 1) {
      expect(openReplies[0].writableEnded).toBe(false);
      keepalive();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await expect(pending).resolves.toMatchObject({ statusCode: 200 });
    setIntervalSpy.mockRestore();
    await app.close();
  });

  it('subscribes nobody for a client that left while its membership was looked up', async () => {
    const app = await buildTestServer(true);
    const subscribe = jest.spyOn(app.fileTreeEventBus, 'subscribe');
    const lookup = Promise.withResolvers<ProjectMember | null>();
    jest.mocked(app.repos.projectMember.findByCompositeKey).mockReturnValue(lookup.promise);
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const leaving = new AbortController();
    const abandoned = fetch(`${address}/projects/${PROJECT_ID}/events`, { signal: leaving.signal });
    await waitUntil(() => jest.mocked(app.repos.projectMember.findByCompositeKey).mock.calls.length > 0);
    leaving.abort();
    await expect(abandoned).rejects.toThrow();
    await waitUntil(() => openReplies[0].destroyed);
    lookup.resolve(member());
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(subscribe).not.toHaveBeenCalled();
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
