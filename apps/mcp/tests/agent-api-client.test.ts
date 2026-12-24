import { createServer } from 'node:http';
import { inspect } from 'node:util';
import { AgentApiClient, ExchangeRefusedError } from '../src/agent-api-client.js';
import type { SubjectCredentials } from '../src/agent-api-client.js';
import { FakeAgentApi, TEST_INTERNAL_SECRET } from './helpers/fake-agent-api.js';

const PUBLIC_URL = 'https://docs.example.test';
const GRANT = '550e8400-e29b-41d4-a716-446655440101';

/** The pieces one test drives. */
interface Harness {
  api: FakeAgentApi;
  client: AgentApiClient;
  /** The time the client reads, in epoch ms; tests move it. */
  clock: { now: number };
}

/**
 * Starts the stand-in API and a client for it, with one MCP token issued.
 *
 * @returns The harness.
 */
async function harness(): Promise<Harness> {
  const api = new FakeAgentApi(PUBLIC_URL);
  await api.start();
  api.issueMcpToken('mcp-token', GRANT);
  api.route('GET', '/projects', () => ({ status: 200, json: { items: [] } }));
  const clock = { now: Date.now() };
  const client = new AgentApiClient({
    apiUrl: api.apiUrl,
    internalSecret: TEST_INTERNAL_SECRET,
    requestTimeoutMs: 5000,
    maxResponseBytes: 1_048_576,
    now: () => clock.now,
  });
  return { api, client, clock };
}

/**
 * The credentials the agent sent with one MCP request.
 *
 * @param token - Its MCP token.
 * @returns The subject of an exchange.
 */
function subject(token = 'mcp-token'): SubjectCredentials {
  return { mcpToken: token };
}

describe('AgentApiClient', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
  });
  afterEach(async () => {
    await h.api.stop();
  });

  it('exchanges once per session and calls the agent interface with its service secret and the exchanged token', async () => {
    const session = h.client.openSession();

    const first = await session.call({ method: 'GET', path: '/projects' }, subject());
    const second = await session.call({ method: 'GET', path: '/projects?limit=5' }, subject());

    expect([first.status, second.status]).toEqual([200, 200]);
    expect(h.api.exchanges.filter((exchange) => exchange.status === 200)).toHaveLength(1);
    expect(h.api.calls.map((call) => call.headers['x-agent-internal-secret'])).toEqual([TEST_INTERNAL_SECRET, TEST_INTERNAL_SECRET]);
    expect(h.api.calls.map((call) => call.grantId)).toEqual([GRANT, GRANT]);
  });

  it('never sends the MCP token to the agent interface', async () => {
    const session = h.client.openSession();

    await session.call({ method: 'GET', path: '/projects' }, subject());

    const sent = h.api.calls.map((call) => call.headers.authorization);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^Bearer exchanged-/);
  });

  it('exchanges again once less than a minute of the token is left, and not before', async () => {
    const session = h.client.openSession();
    h.api.exchangedLifetimeSeconds = 100;
    await session.call({ method: 'GET', path: '/projects' }, subject());

    h.clock.now += 39_000;
    await session.call({ method: 'GET', path: '/projects' }, subject());
    const granted = () => h.api.exchanges.filter((exchange) => exchange.status === 200).length;
    const before = granted();
    h.clock.now += 2000;
    await session.call({ method: 'GET', path: '/projects' }, subject());

    expect(before).toBe(1);
    expect(granted()).toBe(2);
  });

  it('uses a token that lives under a minute for half its life before exchanging again', async () => {
    const session = h.client.openSession();
    h.api.exchangedLifetimeSeconds = 30;
    await session.call({ method: 'GET', path: '/projects' }, subject());
    const granted = () => h.api.exchanges.filter((exchange) => exchange.status === 200).length;

    h.clock.now += 14_000;
    await session.call({ method: 'GET', path: '/projects' }, subject());
    const before = granted();
    h.clock.now += 2000;
    await session.call({ method: 'GET', path: '/projects' }, subject());

    expect(before).toBe(1);
    expect(granted()).toBe(2);
  });

  it('exchanges again when the agent interface says the token is no longer valid', async () => {
    const session = h.client.openSession();
    await session.call({ method: 'GET', path: '/projects' }, subject());
    h.api.issueMcpToken('refreshed-mcp-token', GRANT);
    h.api.revokeMcpToken('mcp-token');

    const response = await session.call({ method: 'GET', path: '/projects' }, subject('refreshed-mcp-token'));

    expect(response.status).toBe(200);
    expect(h.api.exchanges.filter((exchange) => exchange.status === 200).map((exchange) => exchange.subject)).toEqual([
      'mcp-token',
      'refreshed-mcp-token',
    ]);
  });

  it('answers the agent interface 401 when the MCP token it would exchange again is revoked too', async () => {
    const session = h.client.openSession();
    await session.call({ method: 'GET', path: '/projects' }, subject());
    h.api.revokeMcpToken('mcp-token');

    await expect(session.call({ method: 'GET', path: '/projects' }, subject())).rejects.toEqual(
      new ExchangeRefusedError(401, 'invalid_token'),
    );
  });

  it('needs the agent credentials of a request to exchange; a stale session without them cannot call', async () => {
    const session = h.client.openSession();

    await expect(session.call({ method: 'GET', path: '/projects' }, null)).rejects.toBeInstanceOf(ExchangeRefusedError);
    expect(h.api.calls).toHaveLength(0);
  });

  it('sends JSON and raw bodies with their types and the headers asked for', async () => {
    h.api.route('POST', '/projects/{p}/uploads', (call) => ({
      status: 201,
      json: { type: call.headers['content-type'], length: call.body.length, ifMatch: call.headers['if-match'] ?? null },
    }));
    h.api.route('POST', '/projects/{p}/proposals', (call) => ({ status: 201, json: JSON.parse(call.body.toString('utf8')) }));
    const session = h.client.openSession();

    const upload = await session.call(
      { method: 'POST', path: '/projects/p1/uploads?path=a.png', body: { bytes: Buffer.from([1, 2, 3]), contentType: 'image/png' }, headers: { 'if-match': '"v1"' } },
      subject(),
    );
    const proposal = await session.call({ method: 'POST', path: '/projects/p1/proposals', json: { title: 't' } }, subject());

    expect(JSON.parse(upload.body.toString('utf8'))).toEqual({ type: 'image/png', length: 3, ifMatch: '"v1"' });
    expect(JSON.parse(proposal.body.toString('utf8'))).toEqual({ title: 't' });
  });

  it('refuses an answer larger than the configured limit without reading it all', async () => {
    h.api.route('GET', '/projects/{p}/files/{f}', () => ({ status: 200, bytes: Buffer.alloc(2_000_000) }));
    const session = h.client.openSession();

    await expect(session.call({ method: 'GET', path: '/projects/p/files/f' }, subject())).rejects.toThrow(/too large/);
  });

  it('keeps the exchanges of different tokens apart, so one that is refused never fails another', async () => {
    const session = h.client.openSession();
    const gate = Promise.withResolvers<void>();
    h.api.beforeExchange = () => gate.promise;

    const bad = session.call({ method: 'GET', path: '/projects' }, subject('made-up'));
    const good = session.call({ method: 'GET', path: '/projects' }, subject());
    gate.resolve();
    const [refused, served] = await Promise.allSettled([bad, good]);

    expect(refused.status).toBe('rejected');
    expect(served.status).toBe('fulfilled');
  });

  it('says which MCP token it holds a usable exchanged token for, only while it is usable', async () => {
    const session = h.client.openSession();
    await session.exchange(subject());
    const fresh = [session.holdsFor('mcp-token'), session.holdsFor('other'), session.holdsFor('')];
    h.clock.now += 241_000;

    expect(fresh).toEqual([true, false, false]);
    expect(session.holdsFor('mcp-token')).toBe(false);
  });

  it('tells only a 401 of the exchange as a refusal of the token', () => {
    expect([401, 400, 403, 404, 429, 500, 503].filter((status) => new ExchangeRefusedError(status, 'x').refusesToken)).toEqual([401]);
  });

  it('exchanges nothing more once closed', async () => {
    const session = h.client.openSession();
    await session.exchange(subject());
    session.close();

    await expect(session.call({ method: 'GET', path: '/projects' }, subject())).rejects.toBeInstanceOf(ExchangeRefusedError);
    expect(h.api.exchanges).toHaveLength(1);
  });

  it.each([
    ['a token no header can carry', 200, { accessToken: 'leaky-token\nx', expiresIn: 300, personId: 'p1' }],
    ['an error that holds the token', 401, { error: 'bad token leaky-token' }],
    ['no lifetime', 200, { accessToken: 'leaky-token', personId: 'p1' }],
    ['no person', 200, { accessToken: 'leaky-token', expiresIn: 300 }],
    ['a person that is no id', 200, { accessToken: 'leaky-token', expiresIn: 300, personId: 'ana@example.test' }],
  ])('never words a token in an error when the exchange answers with %s', async (_what, status, body) => {
    const answering = createServer((_request, response) => {
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => answering.listen(0, '127.0.0.1', resolve));
    const address = answering.address();
    const port = address !== null && typeof address === 'object' ? address.port : 0;
    const client = new AgentApiClient({
      apiUrl: `http://127.0.0.1:${port}`,
      internalSecret: TEST_INTERNAL_SECRET,
      requestTimeoutMs: 5000,
      maxResponseBytes: 1_048_576,
    });
    try {
      const [outcome] = await Promise.allSettled([client.openSession().call({ method: 'GET', path: '/projects' }, subject('leaky-token'))]);

      expect(outcome).toEqual({ status: 'rejected', reason: expect.any(ExchangeRefusedError) });
      expect(inspect(outcome)).not.toContain('leaky-token');
    } finally {
      answering.closeAllConnections();
      await new Promise((resolve) => answering.close(resolve));
    }
  });

  it('follows no redirect, which would take the secret and the token elsewhere', async () => {
    h.api.route('GET', '/projects', () => ({ status: 307, headers: { location: `${h.api.apiUrl}/agent/v1/elsewhere` } }));

    const response = await h.client.openSession().call({ method: 'GET', path: '/projects' }, subject());

    expect(response.status).toBe(307);
    expect(h.api.calls).toHaveLength(1);
  });
});
