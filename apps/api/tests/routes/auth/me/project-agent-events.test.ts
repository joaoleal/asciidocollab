import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import type { ProjectAgentsSummary } from '@asciidocollab/domain';
import { fileTreeEventBusPlugin } from '../../../../src/plugins/file-tree-event-bus';
import { requireAuth } from '../../../../src/plugins/require-auth';
import { projectAgentEventsRoutes } from '../../../../src/routes/auth/me/project-agent-events';
import { decorateApp } from '../../../helpers/decorate-app';

const USER_ID = '550e8400-e29b-41d4-a716-446655440001';
const BOOK = '550e8400-e29b-41d4-a716-446655440011';
const ARTICLES = '550e8400-e29b-41d4-a716-446655440012';
const URL_PATH = '/auth/me/project-agent-events';
const ALLOWED: ProjectAgentsSummary = { policyMode: 'SUGGEST_ONLY', activeUntil: [new Date('2026-12-20T12:00:00.000Z'), null] };
const SENT = { policyMode: 'SUGGEST_ONLY', activeUntil: ['2026-12-20T12:00:00.000Z', null] };

const summarize = jest.fn<Promise<ProjectAgentsSummary | null>, [{ actorId: { value: string }; projectId: { value: string } }]>();

/**
 * Starts a listening server with the route behind the session check.
 *
 * @param options - How the server differs from a signed-in one with a generous limit.
 * @param options.signedIn - Whether requests carry a session.
 * @param options.rateLimitMax - Streams the limiter lets one address open per minute.
 * @returns The server and its address.
 */
async function startServer({ signedIn = true, rateLimitMax = 100 }: { signedIn?: boolean; rateLimitMax?: number } = {}) {
  const app = Fastify();
  await app.register(rateLimit, { global: false });
  await app.register(fileTreeEventBusPlugin);
  app.decorateRequest('session');
  app.addHook('onRequest', async (request) => {
    Object.assign(request, { session: signedIn ? { userId: USER_ID } : {} });
  });
  app.addHook('preHandler', requireAuth);
  decorateApp(app, 'config', { agent: { browser: { projectAgentEvents: { rateLimitMax, rateLimitWindow: 60_000 } } } });
  decorateApp(app, 'agent', { summarizeMemberProjectAgents: { execute: summarize } });
  await app.register(projectAgentEventsRoutes);
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  return { app, url: `${address}${URL_PATH}` };
}

/**
 * Opens the stream and reads its events one at a time.
 *
 * @param url - The route's address.
 * @returns The response, a reader of the next event and a way to disconnect.
 */
async function openStream(url: string) {
  const controller = new AbortController();
  const response = await fetch(url, { signal: controller.signal });
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error('the stream has no body');
  let buffered = '';
  return {
    response,
    close: () => controller.abort(),
    async next(): Promise<unknown> {
      for (;;) {
        const end = buffered.indexOf('\n\n');
        if (end !== -1) {
          const block = buffered.slice(0, end);
          buffered = buffered.slice(end + 2);
          if (block.startsWith('data: ')) return JSON.parse(block.slice('data: '.length));
          continue;
        }
        const { value, done } = await reader.read();
        if (done) throw new Error('the stream ended');
        buffered += Buffer.from(value).toString('utf8');
      }
    },
  };
}

beforeEach(() => {
  summarize.mockReset().mockResolvedValue(ALLOWED);
});

describe('GET /auth/me/project-agent-events', () => {
  it('streams what a card shows when the agents or the policy of any of the person’s projects change', async () => {
    const { app, url } = await startServer();
    const stream = await openStream(url);
    expect(stream.response.status).toBe(200);
    expect(stream.response.headers.get('content-type')).toContain('text/event-stream');
    app.fileTreeEventBus.emit(BOOK, { type: 'agents-changed' });
    expect(await stream.next()).toEqual({ projectId: BOOK, agents: SENT });
    app.fileTreeEventBus.emit(ARTICLES, { type: 'agent-policy-changed' });
    expect(await stream.next()).toEqual({ projectId: ARTICLES, agents: SENT });
    expect(summarize.mock.calls.map(([input]) => [input.actorId.value, input.projectId.value])).toEqual([[USER_ID, BOOK], [USER_ID, ARTICLES]]);
    stream.close();
    await app.close();
  });

  it('answers 401 without a session', async () => {
    const { app } = await startServer({ signedIn: false });
    const response = await app.inject({ method: 'GET', url: URL_PATH });
    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it('sends nothing of a project the person is not in, and stops once they are removed from one', async () => {
    const { app, url } = await startServer();
    const stream = await openStream(url);
    summarize.mockImplementation(async (input) => (input.projectId.value === BOOK ? null : ALLOWED));
    app.fileTreeEventBus.emit(BOOK, { type: 'agents-changed' });
    app.fileTreeEventBus.emit(ARTICLES, { type: 'agents-changed' });
    expect(await stream.next()).toEqual({ projectId: ARTICLES, agents: SENT });
    summarize.mockResolvedValue(null);
    app.fileTreeEventBus.emit(ARTICLES, { type: 'agents-changed' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    summarize.mockResolvedValue(ALLOWED);
    app.fileTreeEventBus.emit(BOOK, { type: 'agents-changed' });
    // The next event is of the project they were added to: nothing of the one they left came between.
    expect(await stream.next()).toEqual({ projectId: BOOK, agents: SENT });
    stream.close();
    await app.close();
  });

  it('ignores every other project event', async () => {
    const { app, url } = await startServer();
    const stream = await openStream(url);
    app.fileTreeEventBus.emit(BOOK, { type: 'content-changed', fileNodeId: 'n1' });
    app.fileTreeEventBus.emit(BOOK, { type: 'tree-changed' });
    app.fileTreeEventBus.emit(ARTICLES, { type: 'agents-changed' });
    expect(await stream.next()).toEqual({ projectId: ARTICLES, agents: SENT });
    expect(summarize).toHaveBeenCalledTimes(1);
    stream.close();
    await app.close();
  });

  it('reads a project once more, not once per event, when it changes while being read', async () => {
    const { app, url } = await startServer();
    const stream = await openStream(url);
    const reading = Promise.withResolvers<ProjectAgentsSummary>();
    summarize.mockImplementationOnce(() => reading.promise);
    for (let count = 0; count < 5; count += 1) app.fileTreeEventBus.emit(BOOK, { type: 'agents-changed' });
    reading.resolve({ policyMode: 'SUGGEST_ONLY', activeUntil: [] });
    expect(await stream.next()).toEqual({ projectId: BOOK, agents: { policyMode: 'SUGGEST_ONLY', activeUntil: [] } });
    expect(await stream.next()).toEqual({ projectId: BOOK, agents: SENT });
    expect(summarize).toHaveBeenCalledTimes(2);
    stream.close();
    await app.close();
  });

  it('keeps streaming after a project could not be read', async () => {
    const { app, url } = await startServer();
    const stream = await openStream(url);
    summarize.mockRejectedValueOnce(new Error('the database is away'));
    app.fileTreeEventBus.emit(BOOK, { type: 'agents-changed' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    app.fileTreeEventBus.emit(BOOK, { type: 'agents-changed' });
    expect(await stream.next()).toEqual({ projectId: BOOK, agents: SENT });
    stream.close();
    await app.close();
  });

  it('stops listening once the person leaves', async () => {
    const { app, url } = await startServer();
    const stream = await openStream(url);
    stream.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    app.fileTreeEventBus.emit(BOOK, { type: 'agents-changed' });
    expect(summarize).not.toHaveBeenCalled();
    await app.close();
  });

  it('ends open streams so the server can close', async () => {
    const { app, url } = await startServer();
    await openStream(url);
    const timedOut = new Promise((resolve) => setTimeout(() => resolve('still open'), 2000).unref());
    expect(await Promise.race([app.close().then(() => 'closed'), timedOut])).toBe('closed');
  });

  it('limits how often the stream may be opened', async () => {
    const { app, url } = await startServer({ rateLimitMax: 1 });
    const stream = await openStream(url);
    const refused = await fetch(url);
    expect(refused.status).toBe(429);
    stream.close();
    await app.close();
  });
});
