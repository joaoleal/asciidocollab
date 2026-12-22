import { AgentApiClient, ExchangeRefusedError } from '../src/agent-api-client.js';
import type { SubjectCredentials } from '../src/agent-api-client.js';
import { generateDpopKey, signDpopProof } from '../src/dpop.js';
import type { DpopKey } from '../src/dpop.js';
import { FakeAgentApi } from './helpers/fake-agent-api.js';

const PUBLIC_URL = 'https://docs.example.test';
const GRANT = '550e8400-e29b-41d4-a716-446655440101';

/** The pieces one test drives. */
interface Harness {
  api: FakeAgentApi;
  client: AgentApiClient;
  agentKey: DpopKey;
  serverKey: DpopKey;
  /** The time the client reads, in epoch ms; tests move it. */
  clock: { now: number };
}

/**
 * Starts the stand-in API and a client for it, with one MCP token issued to an agent key.
 *
 * @returns The harness.
 */
async function harness(): Promise<Harness> {
  const api = new FakeAgentApi(PUBLIC_URL);
  await api.start();
  const agentKey = generateDpopKey();
  const serverKey = generateDpopKey();
  api.issueMcpToken('mcp-token', GRANT, agentKey.thumbprint);
  api.route('GET', '/projects', () => ({ status: 200, json: { items: [] } }));
  const clock = { now: Date.now() };
  const client = new AgentApiClient({
    apiUrl: api.apiUrl,
    publicUrl: PUBLIC_URL,
    key: serverKey,
    requestTimeoutMs: 5000,
    maxResponseBytes: 1_048_576,
    now: () => clock.now,
  });
  return { api, client, agentKey, serverKey, clock };
}

/**
 * The credentials the agent sent with one MCP request.
 *
 * @param key - The agent's key.
 * @param token - Its MCP token.
 * @returns The token and a fresh proof of the request.
 */
function subject(key: DpopKey, token = 'mcp-token'): SubjectCredentials {
  return { mcpToken: token, proof: signDpopProof(key, { method: 'POST', url: `${PUBLIC_URL}/mcp`, accessToken: token, now: Date.now() }) };
}

describe('AgentApiClient', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
  });
  afterEach(async () => {
    await h.api.stop();
  });

  it('exchanges once per session and calls the agent interface with its own key and the exchanged token', async () => {
    const session = h.client.openSession();

    const first = await session.call({ method: 'GET', path: '/projects' }, subject(h.agentKey));
    const second = await session.call({ method: 'GET', path: '/projects?limit=5' }, subject(h.agentKey));

    expect([first.status, second.status]).toEqual([200, 200]);
    expect(h.api.exchanges.filter((exchange) => exchange.status === 200)).toHaveLength(1);
    expect(h.api.exchanges.at(-1)?.callerJkt).toBe(h.serverKey.thumbprint);
    expect(h.api.calls.map((call) => call.grantId)).toEqual([GRANT, GRANT]);
  });

  it('never sends the MCP token to the agent interface', async () => {
    const session = h.client.openSession();

    await session.call({ method: 'GET', path: '/projects' }, subject(h.agentKey));

    const sent = h.api.calls.map((call) => call.headers.authorization);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^DPoP exchanged-/);
  });

  it('exchanges again once less than a minute of the token is left, and not before', async () => {
    const session = h.client.openSession();
    h.api.exchangedLifetimeSeconds = 100;
    await session.call({ method: 'GET', path: '/projects' }, subject(h.agentKey));

    h.clock.now += 39_000;
    await session.call({ method: 'GET', path: '/projects' }, subject(h.agentKey));
    const granted = () => h.api.exchanges.filter((exchange) => exchange.status === 200).length;
    const before = granted();
    h.clock.now += 2000;
    await session.call({ method: 'GET', path: '/projects' }, subject(h.agentKey));

    expect(before).toBe(1);
    expect(granted()).toBe(2);
  });

  it('uses a token that lives under a minute for half its life before exchanging again', async () => {
    const session = h.client.openSession();
    h.api.exchangedLifetimeSeconds = 30;
    await session.call({ method: 'GET', path: '/projects' }, subject(h.agentKey));
    const granted = () => h.api.exchanges.filter((exchange) => exchange.status === 200).length;

    h.clock.now += 14_000;
    await session.call({ method: 'GET', path: '/projects' }, subject(h.agentKey));
    const before = granted();
    h.clock.now += 2000;
    await session.call({ method: 'GET', path: '/projects' }, subject(h.agentKey));

    expect(before).toBe(1);
    expect(granted()).toBe(2);
  });

  it('retries once with the server nonce, at the token endpoint and the agent interface', async () => {
    const session = h.client.openSession();
    await session.call({ method: 'GET', path: '/projects' }, subject(h.agentKey));
    h.api.nonce = 'nonce-2';

    const response = await session.call({ method: 'GET', path: '/projects' }, subject(h.agentKey));

    expect(response.status).toBe(200);
    expect(h.api.exchanges.map((exchange) => exchange.status)).toEqual([400, 200]);
  });

  it('exchanges again when the agent interface says the token is no longer valid', async () => {
    const session = h.client.openSession();
    await session.call({ method: 'GET', path: '/projects' }, subject(h.agentKey));
    h.api.issueMcpToken('refreshed-mcp-token', GRANT, h.agentKey.thumbprint);
    h.api.revokeMcpToken('mcp-token');

    const response = await session.call({ method: 'GET', path: '/projects' }, subject(h.agentKey, 'refreshed-mcp-token'));

    expect(response.status).toBe(200);
    expect(h.api.exchanges.filter((exchange) => exchange.status === 200).map((exchange) => exchange.subject)).toEqual([
      'mcp-token',
      'refreshed-mcp-token',
    ]);
  });

  it('answers the agent interface 401 when the MCP token it would exchange again is revoked too', async () => {
    const session = h.client.openSession();
    await session.call({ method: 'GET', path: '/projects' }, subject(h.agentKey));
    h.api.revokeMcpToken('mcp-token');

    await expect(session.call({ method: 'GET', path: '/projects' }, subject(h.agentKey))).rejects.toEqual(
      new ExchangeRefusedError(400, 'invalid_grant'),
    );
  });

  it('refuses to exchange a token whose forwarded proof is not the agent key', async () => {
    const session = h.client.openSession();

    await expect(session.exchange(subject(generateDpopKey()))).rejects.toBeInstanceOf(ExchangeRefusedError);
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
      subject(h.agentKey),
    );
    const proposal = await session.call({ method: 'POST', path: '/projects/p1/proposals', json: { title: 't' } }, subject(h.agentKey));

    expect(JSON.parse(upload.body.toString('utf8'))).toEqual({ type: 'image/png', length: 3, ifMatch: '"v1"' });
    expect(JSON.parse(proposal.body.toString('utf8'))).toEqual({ title: 't' });
  });

  it('refuses an answer larger than the configured limit without reading it all', async () => {
    h.api.route('GET', '/projects/{p}/files/{f}', () => ({ status: 200, bytes: Buffer.alloc(2_000_000) }));
    const session = h.client.openSession();

    await expect(session.call({ method: 'GET', path: '/projects/p/files/f' }, subject(h.agentKey))).rejects.toThrow(/too large/);
  });
});
