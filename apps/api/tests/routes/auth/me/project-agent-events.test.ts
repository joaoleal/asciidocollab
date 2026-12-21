import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import type { MemberProjectAgentsSummary, ProjectAgentsSummary, ProjectId, UserId } from '@asciidocollab/domain';
import { fileTreeEventBusPlugin } from '../../../../src/plugins/file-tree-event-bus';
import { requireAuth } from '../../../../src/plugins/require-auth';
import { projectAgentEventsRoutes } from '../../../../src/routes/auth/me/project-agent-events';
import { decorateApp } from '../../../helpers/decorate-app';

const USER_ID = '550e8400-e29b-41d4-a716-446655440001';
const COLLEAGUE_ID = '550e8400-e29b-41d4-a716-446655440002';
const STRANGER_ID = '550e8400-e29b-41d4-a716-446655440003';
const BOOK = '550e8400-e29b-41d4-a716-446655440011';
const ARTICLES = '550e8400-e29b-41d4-a716-446655440012';
const URL_PATH = '/auth/me/project-agent-events';
const ALLOWED: ProjectAgentsSummary = { policyMode: 'SUGGEST_ONLY', activeUntil: [new Date('2026-12-20T12:00:00.000Z'), null] };
const SENT = { policyMode: 'SUGGEST_ONLY', activeUntil: ['2026-12-20T12:00:00.000Z', null] };

const summarize = jest.fn<Promise<MemberProjectAgentsSummary | null>, [ProjectId, readonly UserId[]]>();

/**
 * Answers a read with every listener a member.
 *
 * @param summary - What the project's card shows.
 * @returns The answer to script the shared read with.
 */
function toEveryone(summary: ProjectAgentsSummary) {
  return async (_projectId: ProjectId, listenerIds: readonly UserId[]): Promise<MemberProjectAgentsSummary> => ({ memberIds: listenerIds, summary });
}

/**
 * Starts a listening server with the route behind the session check.
 *
 * @param options - How the server differs from a signed-in one with a generous limit.
 * @param options.signedIn - Whether requests carry a session.
 * @param options.rateLimitMax - Streams the limiter lets one address open per minute.
 * @param options.perUserCap - Streams one person may hold open.
 * @param options.maxAgeMs - How long a stream lasts.
 * @returns The server and its address.
 */
async function startServer({
  signedIn = true,
  rateLimitMax = 100,
  perUserCap = 10,
  maxAgeMs = 60_000,
}: { signedIn?: boolean; rateLimitMax?: number; perUserCap?: number; maxAgeMs?: number } = {}) {
  const app = Fastify();
  await app.register(rateLimit, { global: false });
  await app.register(fileTreeEventBusPlugin);
  app.decorateRequest('session');
  app.addHook('onRequest', async (request) => {
    const asked = request.headers['x-user'];
    Object.assign(request, { session: signedIn ? { userId: typeof asked === 'string' ? asked : USER_ID } : {} });
  });
  app.addHook('preHandler', requireAuth);
  decorateApp(app, 'config', { agent: { browser: { projectAgentEvents: { rateLimitMax, rateLimitWindow: 60_000 } }, browserStreams: { perUserCap, maxAgeMs } } });
  decorateApp(app, 'agent', { summarizeForMembers: { execute: summarize } });
  await app.register(projectAgentEventsRoutes);
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  return { app, url: `${address}${URL_PATH}` };
}

/**
 * Opens the stream and reads its events one at a time.
 *
 * @param url - The route's address.
 * @param userId - Whose session opens it.
 * @returns The response, a reader of the next event and a way to disconnect.
 */
async function openStream(url: string, userId = USER_ID) {
  const controller = new AbortController();
  const response = await fetch(url, { signal: controller.signal, headers: { 'x-user': userId } });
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
  summarize.mockReset().mockImplementation(toEveryone(ALLOWED));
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
    expect(summarize.mock.calls.map(([projectId, listeners]) => [projectId.value, listeners.map((id) => id.value)])).toEqual([
      [BOOK, [USER_ID]],
      [ARTICLES, [USER_ID]],
    ]);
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
    summarize.mockImplementation(async (projectId, listenerIds) => (projectId.value === BOOK ? null : { memberIds: listenerIds, summary: ALLOWED }));
    app.fileTreeEventBus.emit(BOOK, { type: 'agents-changed' });
    app.fileTreeEventBus.emit(ARTICLES, { type: 'agents-changed' });
    expect(await stream.next()).toEqual({ projectId: ARTICLES, agents: SENT });
    summarize.mockResolvedValue(null);
    app.fileTreeEventBus.emit(ARTICLES, { type: 'agents-changed' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    summarize.mockImplementation(toEveryone(ALLOWED));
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
    summarize.mockImplementationOnce(async (_projectId, listenerIds) => ({ memberIds: listenerIds, summary: await reading.promise }));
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

  it('reads a changed project once for every open stream, and sends it only to its members', async () => {
    const { app, url } = await startServer();
    const first = await openStream(url);
    const second = await openStream(url);
    const colleague = await openStream(url, COLLEAGUE_ID);
    const stranger = await openStream(url, STRANGER_ID);
    summarize.mockImplementation(async (_projectId, listenerIds) => ({
      memberIds: listenerIds.filter((id) => id.value !== STRANGER_ID),
      summary: ALLOWED,
    }));
    app.fileTreeEventBus.emit(BOOK, { type: 'agents-changed' });
    for (const stream of [first, second, colleague]) expect(await stream.next()).toEqual({ projectId: BOOK, agents: SENT });
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(summarize.mock.calls[0][1].map((id) => id.value)).toEqual([USER_ID, COLLEAGUE_ID, STRANGER_ID]);
    summarize.mockImplementation(toEveryone(ALLOWED));
    app.fileTreeEventBus.emit(ARTICLES, { type: 'agents-changed' });
    // The stranger's first event is of another project: nothing of the one they are not in came before.
    expect(await stranger.next()).toEqual({ projectId: ARTICLES, agents: SENT });
    for (const stream of [first, second, colleague, stranger]) stream.close();
    await app.close();
  });

  it('refuses a person holding their most streams until one closes, leaving others alone', async () => {
    const { app, url } = await startServer({ perUserCap: 2 });
    const first = await openStream(url);
    const second = await openStream(url);
    const refused = await fetch(url);
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('30');
    expect(await refused.json()).toMatchObject({ error: { code: 'TOO_MANY_STREAMS' } });
    const colleague = await openStream(url, COLLEAGUE_ID);
    expect(colleague.response.status).toBe(200);
    first.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const again = await openStream(url);
    expect(again.response.status).toBe(200);
    for (const stream of [second, colleague, again]) stream.close();
    await app.close();
  });

  it('ends a stream at its age limit, and gives its place back', async () => {
    const { app, url } = await startServer({ perUserCap: 1, maxAgeMs: 30 });
    const stream = await openStream(url);
    await expect(stream.next()).rejects.toThrow('the stream ended');
    const again = await openStream(url);
    expect(again.response.status).toBe(200);
    again.close();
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
