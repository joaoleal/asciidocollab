import { Agent, request } from 'node:http';
import { connect } from 'node:net';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { TEST_INTERNAL_SECRET } from './helpers/fake-agent-api.js';
import { AGENT_TOKEN_EXCHANGE_MAX_LENGTH } from '@asciidocollab/shared';
import { bodyLimitFor } from '../src/server.js';
import { startMcpHarness, TEST_SETTINGS } from './helpers/mcp-harness.js';
import type { McpHarness, MeGate, TestAgent } from './helpers/mcp-harness.js';

const GRANT = '550e8400-e29b-41d4-a716-446655440101';
const OTHER_GRANT = '550e8400-e29b-41d4-a716-446655440102';
const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440201';
const FILE_ID = '550e8400-e29b-41d4-a716-446655440202';
const FILE_ROUTE = `/projects/${PROJECT_ID}/files/${FILE_ID}`;
const RESOURCE_METADATA = 'https://docs.example.test/.well-known/oauth-protected-resource/mcp';

/** The most bytes the server reads of one message in these tests. */
const BODY_LIMIT = bodyLimitFor(TEST_SETTINGS.maxUploadBytes);

/** The body of an MCP `initialize` request. */
const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'raw', version: '1' } },
};

/** The body of an MCP `tools/list` request. */
const TOOLS_LIST = { jsonrpc: '2.0', id: 2, method: 'tools/list' };

/**
 * The headers that name an open session.
 *
 * @param sessionId - Its id.
 * @returns The session and protocol headers.
 */
function onSession(sessionId: string | undefined): Record<string, string> {
  return { 'mcp-session-id': sessionId ?? '', 'mcp-protocol-version': LATEST_PROTOCOL_VERSION };
}

/** The headers every Streamable HTTP POST carries. */
const MCP_POST = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };

/**
 * Registers the `/me` answer of a grant on the stand-in.
 *
 * @param h - The harness.
 */
function meRoute(h: McpHarness): void {
  h.api.route('GET', '/me', (call) => ({
    status: 200,
    headers: { 'agent-limits': 'read=1048576; batch=100,262144; upload=1048576' },
    json: { grant: { id: call.grantId, scopes: ['projects:read'] }, client: { name: 'Agent' } },
  }));
  h.api.route('GET', '/projects', () => ({ status: 200, json: { items: [] } }));
}

/**
 * Makes `/me` answer only after a pause, so that opens running at once all wait on their exchange together.
 *
 * @param h - The harness.
 */
function slowMe(h: McpHarness): void {
  h.api.route('GET', '/me', async (call) => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    return {
      status: 200,
      headers: { 'agent-limits': 'read=1048576; batch=100,262144; upload=1048576' },
      json: { grant: { id: call.grantId, scopes: ['projects:read'] }, client: { name: 'Agent' } },
    };
  });
}

/**
 * A gate that lets every held `/me` read go at once, from one shared promise, when `count` are held.
 *
 * @param count - How many reads to wait for.
 * @returns The gate.
 */
function meGateFor(count: number): MeGate {
  const all = Promise.withResolvers<void>();
  let held = 0;
  return {
    held: async () => {
      held += 1;
      if (held === count) all.resolve();
      return all.promise;
    },
  };
}

/**
 * Posts one raw MCP message.
 *
 * @param h - The harness.
 * @param headers - Headers to send.
 * @param body - The JSON-RPC message.
 * @returns The response.
 */
async function post(h: McpHarness, headers: Record<string, string>, body: unknown = INITIALIZE): Promise<Response> {
  return fetch(h.localUrl, { method: 'POST', headers: { ...MCP_POST, ...headers }, body: JSON.stringify(body) });
}

/**
 * Words a message as a body too large for the places small ones have.
 *
 * @param message - The JSON-RPC message.
 * @returns Its JSON, padded.
 */
function padded(message: unknown): string {
  return JSON.stringify(message) + ' '.repeat(70_000);
}

/** What became of a body sent in pieces: the status answered, and how many bytes went out before it came. */
interface StreamedBody {
  readonly status: number | null;
  readonly sent: number;
}

/**
 * Sends a body of up to `total` bytes in 64 KiB pieces, stopping once the server answers or hangs up.
 *
 * @param url - Where to send it.
 * @param headers - The request headers.
 * @param total - The most bytes to send.
 * @returns The status, or null when the server hung up first, and the bytes sent until then.
 */
async function streamBody(url: string, headers: Record<string, string>, total: number): Promise<StreamedBody> {
  const piece = Buffer.alloc(65_536, 0x20);
  return new Promise((resolve) => {
    let sent = 0;
    let done = false;
    const finish = (status: number | null) => {
      if (done) return;
      done = true;
      outgoing.destroy();
      resolve({ status, sent });
    };
    const outgoing = request(url, { method: 'POST', headers: { ...MCP_POST, ...headers, 'transfer-encoding': 'chunked' } }, (incoming) => {
      incoming.resume();
      finish(incoming.statusCode ?? null);
    });
    outgoing.on('error', () => finish(null));
    const pump = () => {
      while (!done && sent < total) {
        sent += piece.length;
        if (!outgoing.write(piece)) {
          outgoing.once('drain', pump);
          return;
        }
      }
      if (!done) outgoing.end();
    };
    outgoing.write('{"jsonrpc":"2.0","id":1,"method":"initialize","padding":"');
    pump();
  });
}

/**
 * Starts a POST whose body never comes, and waits for its answer.
 *
 * @param url - Where to send it.
 * @param headers - The request headers, with the length it announces.
 * @returns The status answered, or null when none came within two seconds.
 */
async function announceBody(url: string, headers: Record<string, string>): Promise<number | null> {
  return new Promise((resolve) => {
    const outgoing = request(url, { method: 'POST', headers: { ...MCP_POST, ...headers } }, (incoming) => {
      incoming.resume();
      clearTimeout(timer);
      outgoing.destroy();
      resolve(incoming.statusCode ?? null);
    });
    const timer = setTimeout(() => {
      outgoing.destroy();
      resolve(null);
    }, 2000);
    outgoing.on('error', () => undefined);
    outgoing.flushHeaders();
  });
}

/**
 * Sends a body one byte at a time until the server answers.
 *
 * @param url - Where to send it.
 * @param headers - The request headers.
 * @returns The status answered, or null when the server hung up first.
 */
async function trickle(url: string, headers: Record<string, string>): Promise<number | null> {
  return new Promise((resolve) => {
    const outgoing = request(url, { method: 'POST', headers: { ...MCP_POST, ...headers, 'transfer-encoding': 'chunked' } }, (incoming) => {
      incoming.resume();
      clearInterval(timer);
      outgoing.destroy();
      resolve(incoming.statusCode ?? null);
    });
    const timer = setInterval(() => outgoing.write(' '), 20);
    outgoing.on('error', () => {
      clearInterval(timer);
      resolve(null);
    });
  });
}

/**
 * Starts requests on no session whose bodies never end, one from each address, each of another person.
 *
 * @param h - The harness whose server is called.
 * @param addresses - The client addresses; two of them by default.
 * @returns The open requests, and the statuses they were answered with so far.
 */
function holdBodies(h: McpHarness, addresses: readonly string[] = ['203.0.113.1', '203.0.113.2']) {
  const answered: number[] = [];
  const held = addresses.map((address) => {
    const headers = { ...MCP_POST, ...h.authHeaders(h.agent(GRANT, undefined, `person-${address.replaceAll('.', '-')}`)), 'x-forwarded-for': address, 'transfer-encoding': 'chunked' };
    const outgoing = request(h.localUrl, { method: 'POST', headers }, (response) => {
      answered.push(response.statusCode ?? 0);
      response.resume();
    });
    outgoing.on('error', () => undefined);
    outgoing.write('{');
    return outgoing;
  });
  return { held, answered };
}

/** The session headers of a session opened for an agent with raw messages, as a client begins one. */
async function openSession(h: McpHarness, agent: TestAgent): Promise<Record<string, string>> {
  const opened = await post(h, h.authHeaders(agent));
  await opened.text();
  const session = onSession(opened.headers.get('mcp-session-id') ?? undefined);
  await post(h, { ...h.authHeaders(agent), ...session }, { jsonrpc: '2.0', method: 'notifications/initialized' });
  return session;
}

/** The notification that a call is cancelled. */
function cancel(requestId: number) {
  return { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } };
}

/** Whether an answer comes to its end within a time. */
async function endsWithin(answer: Promise<Response>, ms: number): Promise<boolean> {
  const ended = answer.then(async (response) => {
    await response.text();
    return true;
  });
  return Promise.race([ended, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms))]);
}

/** One request on `/mcp` as it goes over the wire, for tests that send several at once on one connection. */
function wire(method: string, headers: Record<string, string>, message?: unknown): string {
  const content = message === undefined ? '' : JSON.stringify(message);
  const lines = Object.entries({ ...MCP_POST, ...headers, host: 'localhost', 'content-length': String(Buffer.byteLength(content)) });
  return `${method} /mcp HTTP/1.1\r\n${lines.map(([name, value]) => `${name}: ${value}`).join('\r\n')}\r\n\r\n${content}`;
}

/** The status a request on a session is answered with now. */
async function statusOn(h: McpHarness, headers: Record<string, string>): Promise<number> {
  const response = await post(h, headers, TOOLS_LIST);
  await response.arrayBuffer();
  return response.status;
}

/**
 * Waits until something holds, failing after a time.
 *
 * @param holds - What is waited for.
 * @param withinMs - Longest wait, in ms.
 */
async function until(holds: () => boolean | Promise<boolean>, withinMs = 3000): Promise<void> {
  const end = Date.now() + withinMs;
  while (!(await holds())) {
    if (Date.now() > end) throw new Error('It did not come to hold in time');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A `read_file` call with the given message id. */
function readFile(id: number) {
  return { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'read_file', arguments: { projectId: PROJECT_ID, fileId: FILE_ID } } };
}

/** The same with two thousand empty objects along, small on the wire and large once parsed. */
function dense(id: number) {
  const call = readFile(id);
  return { ...call, params: { ...call.params, _meta: { many: Array.from({ length: 2000 }, () => ({})) } } };
}

/** A batch of `read_file` calls, their message ids counted up from `from`. */
function batchOf(size: number, from = 100) {
  return Array.from({ length: size }, (_, index) => readFile(from + index));
}

/**
 * Has reading the file wait until a test lets it go.
 *
 * @param h - The harness whose stand-in answers.
 * @returns The number of reads begun, and what lets them all go.
 */
function heldReads(h: McpHarness) {
  const gate = Promise.withResolvers<void>();
  const reads = { begun: 0, release: gate.resolve };
  h.api.route('GET', FILE_ROUTE, async () => {
    reads.begun += 1;
    await gate.promise;
    return { status: 200, headers: { 'content-type': 'text/asciidoc' }, bytes: Buffer.from('text') };
  });
  return reads;
}

/** The route `closeEditSession` calls. */
const EDIT_SESSION_ROUTE = `/projects/${PROJECT_ID}/edit-sessions/${FILE_ID}`;

/** A call of a tool. */
function callOf(name: string, input: Record<string, unknown>, id = 50) {
  return { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: input } };
}

/**
 * Has a person ask for files on a connection that reads none of the answers.
 *
 * @param h - The harness.
 * @param grant - Their grant.
 * @param person - Who they are.
 * @param files - How many they ask for, in one batch.
 * @returns The headers of their session, and the connection.
 */
async function unread(h: McpHarness, grant: string, person: string, files: number) {
  const agent = h.agent(grant, undefined, person);
  const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
  const { hostname, port } = new URL(h.localUrl);
  const socket = connect(Number(port), hostname);
  socket.on('error', () => undefined);
  socket.pause();
  socket.write(wire('POST', headers, batchOf(files)));
  return { headers, socket };
}

/** Has every file be as long as one read may be, of characters that take seven bytes each as they are sent. */
function longestFiles(h: McpHarness): void {
  h.api.route('GET', FILE_ROUTE, () => ({ status: 200, headers: { 'content-type': 'text/asciidoc' }, bytes: Buffer.alloc(1_048_576, 1) }));
}

/** How many reads of files reached the API. */
function readsServed(h: McpHarness): number {
  return h.api.calls.filter((call) => call.method === 'GET' && call.url.includes('/files/')).length;
}

describe('the MCP server over Streamable HTTP', () => {
  let h: McpHarness;
  beforeEach(async () => {
    h = await startMcpHarness();
    meRoute(h);
  });
  afterEach(async () => {
    await h.stop();
    // However each request of the test ended, nothing it held is left.
    await until(() => h.mcp.heldCount() === 0);
  });

  it('answers a request without credentials 401, naming its protected resource metadata', async () => {
    const response = await post(h, {});

    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${RESOURCE_METADATA}"`);
  });

  it('refuses another scheme and a malformed token with the invalid-token challenge, asking the API nothing and echoing neither', async () => {
    const agent = h.agent(GRANT);
    const refused = await Promise.all(
      [`DPoP ${agent.token}`, `Basic ${agent.token}`, `Bearer ${agent.token} ${agent.token}`, `Bearer "${agent.token}"`, agent.token].map(
        async (authorization) => post(h, { authorization }),
      ),
    );

    for (const response of refused) {
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${RESOURCE_METADATA}", error="invalid_token"`);
      expect(await response.text()).not.toContain(agent.token);
    }
    expect(h.api.exchanges).toEqual([]);
  });

  it.each(['bearer', 'BEARER', 'BeArEr'])('takes the scheme written `%s`', async (scheme) => {
    const response = await post(h, { authorization: `${scheme} ${h.agent(GRANT).token}` });

    expect(response.status).toBe(200);
  });

  it('never reads a token from the query string', async () => {
    const { token } = h.agent(GRANT);
    const response = await fetch(`${h.localUrl}?access_token=${token}&token=${token}`, {
      method: 'POST',
      headers: MCP_POST,
      body: JSON.stringify(INITIALIZE),
    });

    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${RESOURCE_METADATA}"`);
    expect(h.api.exchanges).toEqual([]);
  });

  it('refuses a request from a web page of another origin, and serves one from its own', async () => {
    const agent = h.agent(GRANT);
    const foreign = await post(h, { ...h.authHeaders(agent), origin: 'https://evil.example.test' });
    const own = await post(h, { ...h.authHeaders(agent), origin: 'https://docs.example.test' });

    expect(foreign.status).toBe(403);
    expect(own.status).toBe(200);
  });

  it('opens a session by exchanging the agent token once, and serves its requests without exchanging again', async () => {
    const { client } = await h.connect(h.agent(GRANT));

    await client.listTools();
    await client.callTool({ name: 'list_projects', arguments: {} });
    await client.callTool({ name: 'list_projects', arguments: {} });

    expect(h.api.exchanges.filter((exchange) => exchange.status === 200)).toHaveLength(1);
    await client.close();
  });

  it('refuses a token the authorization server will not exchange, and opens no session', async () => {
    const stranger = { ...h.agent(GRANT), token: 'never-issued' };

    const response = await post(h, h.authHeaders(stranger));

    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('error="invalid_token"');
    expect(h.mcp.sessionCount()).toBe(0);
  });

  it('never takes a session id as a credential: another person presenting it is refused and the session goes on untouched', async () => {
    const { client, transport } = await h.connect(h.agent(GRANT));
    const sessionId = transport.sessionId ?? '';
    const intruder = h.agent(OTHER_GRANT);

    const stolen = await post(h, { ...h.authHeaders(intruder), 'mcp-session-id': sessionId, 'mcp-protocol-version': LATEST_PROTOCOL_VERSION }, {
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/list',
    });

    const tools = await client.listTools();

    expect(stolen.status).toBe(401);
    expect(stolen.headers.get('www-authenticate')).toContain('error="invalid_token"');
    expect(h.mcp.sessionCount()).toBe(1);
    expect(tools.tools.length).toBeGreaterThan(0);
    expect(h.api.exchanges.map((exchange) => exchange.subject)).toEqual([expect.any(String), intruder.token]);
    await client.close();
  });

  it('refuses a request on a session that carries no credentials, and keeps the session', async () => {
    const { client, transport } = await h.connect(h.agent(GRANT));

    const bare = await post(h, { 'mcp-session-id': transport.sessionId ?? '' }, { jsonrpc: '2.0', id: 9, method: 'tools/list' });

    expect(bare.status).toBe(401);
    expect(h.mcp.sessionCount()).toBe(1);
    await client.close();
  });

  it('takes a renewed token of the same grant on an open session', async () => {
    const agent = h.agent(GRANT);
    const { client } = await h.connect(agent);
    agent.token = 'renewed-token';
    h.api.issueMcpToken(agent.token, GRANT);

    const tools = await client.listTools();

    expect(tools.tools.length).toBeGreaterThan(0);
    expect(h.api.exchanges.filter((exchange) => exchange.status === 200).map((exchange) => exchange.subject)).toContain('renewed-token');
    await client.close();
  });

  it('takes a renewed token first shown on a listening stream or on ending the session', async () => {
    const agent = h.agent(GRANT);
    const opened = await post(h, h.authHeaders(agent));
    const sessionId = opened.headers.get('mcp-session-id') ?? '';
    await opened.text();
    const named = onSession(sessionId);
    agent.token = 'renewed-on-get';
    h.api.issueMcpToken(agent.token, GRANT);
    const listening = new AbortController();
    const stream = await fetch(h.localUrl, {
      method: 'GET',
      headers: { ...h.authHeaders(agent), accept: 'text/event-stream', ...named },
      signal: listening.signal,
    });
    expect(stream.status).toBe(200);
    listening.abort();
    agent.token = 'renewed-on-delete';
    h.api.issueMcpToken(agent.token, GRANT);
    const ended = await fetch(h.localUrl, { method: 'DELETE', headers: { ...h.authHeaders(agent), ...named } });

    expect(ended.status).toBe(200);
    expect(h.api.exchanges.filter((exchange) => exchange.status === 200).map((exchange) => exchange.subject)).toEqual(
      expect.arrayContaining(['renewed-on-get', 'renewed-on-delete']),
    );
    expect(h.mcp.sessionCount()).toBe(0);
  });

  it('keeps nothing of callers who show no live credential, so a flood of them cannot lock the agents out', async () => {
    await h.stop();
    h = await startMcpHarness({ maxSessions: 1, failedAuthentication: { max: 1000, windowMs: 60_000 } });
    meRoute(h);
    const stranger = { ...h.agent(GRANT), token: 'never-issued' };
    const statuses = new Set<number>();
    for (let round = 0; round < 10; round += 1) {
      const opening = await post(h, h.authHeaders(stranger));
      const unknown = await post(h, { ...h.authHeaders(stranger), 'mcp-session-id': '550e8400-e29b-41d4-a716-446655440999' }, TOOLS_LIST);
      const sessionless = await post(h, h.authHeaders(stranger), TOOLS_LIST);
      for (const response of [opening, unknown, sessionless]) statuses.add(response.status);
    }

    const { client } = await h.connect(h.agent(GRANT));
    const tools = await client.listTools();

    expect([...statuses]).toEqual([401]);
    expect(tools.tools.length).toBeGreaterThan(0);
    await client.close();
  });

  it('counts no failure for a live token naming a session it does not know, nor for one on a request that opens none, whatever its message or method', async () => {
    await h.stop();
    h = await startMcpHarness({ failedAuthentication: { max: 2, windowMs: 60_000 } });
    meRoute(h);
    const agent = h.agent(GRANT);
    const lost = onSession('550e8400-e29b-41d4-a716-446655440999');
    const statuses: number[] = [];
    for (const named of [lost, lost, lost, {}, {}, {}]) {
      const response = await post(h, { ...h.authHeaders(agent), ...named }, TOOLS_LIST);
      statuses.push(response.status);
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const garbled = await fetch(h.localUrl, { method: 'POST', headers: { ...MCP_POST, ...h.authHeaders(agent) }, body: '{"jsonrpc":' });
      const listening = await fetch(h.localUrl, { headers: { ...h.authHeaders(agent), accept: 'text/event-stream' } });
      statuses.push(garbled.status, listening.status);
    }
    const opened = await post(h, h.authHeaders(agent));

    expect(statuses).toEqual([404, 404, 404, ...Array.from({ length: 9 }, () => 400)]);
    expect(opened.status).toBe(200);
  });

  it('refuses a bad token on a request that opens no session as a counted failure, whatever its method', async () => {
    await h.stop();
    h = await startMcpHarness({ failedAuthentication: { max: 2, windowMs: 60_000 } });
    const bad = { authorization: 'Bearer made-up' };

    const posted = await post(h, bad, TOOLS_LIST);
    const listening = await fetch(h.localUrl, { headers: { ...bad, accept: 'text/event-stream' } });
    const lockedOut = await post(h, bad, TOOLS_LIST);

    expect([posted.status, listening.status, lockedOut.status]).toEqual([401, 401, 429]);
  });

  it('has a hundred clients behind one address, each asking for a newer protocol first, fall back to initialize with none refused', async () => {
    await h.stop();
    h = await startMcpHarness({ maxSessions: 100 });
    meRoute(h);
    // What current assistants send before `initialize`, to learn whether the server speaks a newer revision.
    const discover = {
      jsonrpc: '2.0',
      id: 0,
      method: 'server/discover',
      params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } },
    };
    const connects = await Promise.all(
      Array.from({ length: 100 }, async (_, index) => {
        const credentials = h.authHeaders(h.agent(`550e8400-e29b-41d4-a716-446655441${String(index).padStart(3, '0')}`));
        const probed = await post(h, { ...credentials, 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'server/discover' }, discover);
        const answer: unknown = await probed.json();
        const opened = await post(h, credentials);
        await opened.arrayBuffer();
        return { probed: probed.status, answer, opened: opened.status };
      }),
    );

    // Any code but the newer protocol's own (-32020 to -32022) tells a client to go on with `initialize`.
    const fallBack = { jsonrpc: '2.0', error: { code: -32_000, message: 'Bad Request: no session; start one with initialize' }, id: null };
    expect(connects).toEqual(Array.from({ length: 100 }, () => ({ probed: 400, answer: fallBack, opened: 200 })));
    expect(h.mcp.sessionCount()).toBe(100);
  });

  it('lets forty clients behind one address start again after a restart, all at once and without a retry', async () => {
    const agents = Array.from({ length: 40 }, (_, index) => h.agent(`550e8400-e29b-41d4-a716-4466554403${String(index).padStart(2, '0')}`));

    const lost = await Promise.all(
      agents.map(async (agent, index) => {
        const session = onSession(`550e8400-e29b-41d4-a716-4466554409${String(index).padStart(2, '0')}`);
        const response = await post(h, { ...h.authHeaders(agent), ...session }, TOOLS_LIST);
        return response.status;
      }),
    );
    const opened = await Promise.all(
      agents.map(async (agent) => {
        const response = await post(h, h.authHeaders(agent));
        await response.arrayBuffer();
        return response.status;
      }),
    );

    expect(new Set(lost)).toEqual(new Set([404]));
    expect(new Set(opened)).toEqual(new Set([200]));
    expect(h.mcp.sessionCount()).toBe(40);
  });



  it('limits failed authentications per address', async () => {
    const statuses: number[] = [];
    await h.stop();
    h = await startMcpHarness({ failedAuthentication: { max: 3, windowMs: 60_000 } });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await post(h, { authorization: 'Bearer wrong' });
      statuses.push(response.status);
    }

    expect(statuses).toEqual([401, 401, 401, 429, 429]);
  });

  it('goes on serving live tokens it knows from an address that sent too many bad ones', async () => {
    await h.stop();
    h = await startMcpHarness({ failedAuthentication: { max: 3, windowMs: 60_000 } });
    meRoute(h);
    const agent = h.agent(GRANT);
    const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
    const bad = [];
    for (let index = 0; index < 5; index += 1) bad.push(await statusOn(h, { authorization: `Bearer made-up-${index}` }));

    expect(bad).toEqual([401, 401, 401, 429, 429]);
    expect(await statusOn(h, headers)).toBe(200);
    const another = await post(h, h.authHeaders(agent));
    expect(another.status).toBe(200);
  });

  it('opens no session past the configured number', async () => {
    await h.stop();
    h = await startMcpHarness({ maxSessions: 1 });
    meRoute(h);
    await h.connect(h.agent(GRANT));

    const second = await post(h, h.authHeaders(h.agent(GRANT)));

    expect(second.status).toBe(503);
    expect(h.mcp.sessionCount()).toBe(1);
  });

  it('opens no more sessions for one grant than it allows, while other grants still open theirs', async () => {
    await h.stop();
    h = await startMcpHarness({ maxSessionsPerGrant: 1 });
    meRoute(h);
    await h.connect(h.agent(GRANT));

    const sameGrant = await post(h, h.authHeaders(h.agent(GRANT)));
    const otherGrant = await post(h, h.authHeaders(h.agent(OTHER_GRANT)));

    expect([sameGrant.status, otherGrant.status]).toEqual([503, 200]);
  });

  it('opens no more sessions for one grant than it allows when many open at once', async () => {
    await h.stop();
    h = await startMcpHarness({ maxSessionsPerGrant: 2, maxBodyReads: { total: 40, perAddress: 40, perPerson: 40 } });
    meRoute(h);
    slowMe(h);

    const counts: number[] = [];
    const statuses = await Promise.all(
      Array.from({ length: 20 }, async () => {
        const response = await post(h, h.authHeaders(h.agent(GRANT)));
        await response.arrayBuffer();
        counts.push(h.mcp.sessionCount());
        return response.status;
      }),
    );

    // One started later may take the place of one now idle; never are there more than allowed.
    expect(Math.max(...counts)).toBe(2);
    expect(statuses.every((status) => status === 200 || status === 503)).toBe(true);
    expect(h.mcp.sessionCount()).toBe(2);
  });

  it('opens no more sessions for one grant than it allows when their exchanges all answer at once', async () => {
    await h.stop();
    h = await startMcpHarness({ maxSessionsPerGrant: 2, maxBodyReads: { total: 40, perAddress: 40, perPerson: 40 } }, meGateFor(20));
    meRoute(h);

    const counts: number[] = [];
    const opened = Array.from({ length: 20 }, async () => {
      const response = await post(h, h.authHeaders(h.agent(GRANT)));
      await response.arrayBuffer();
      counts.push(h.mcp.sessionCount());
      return response.status;
    });
    const statuses = await Promise.all(opened);

    // One started later may take the place of one now idle; never are there more than allowed.
    expect(Math.max(...counts)).toBe(2);
    expect(statuses.every((status) => status === 200 || status === 503)).toBe(true);
    expect(h.mcp.sessionCount()).toBe(2);
  });

  it('opens no more sessions for one person than it allows when the exchanges of many grants all answer at once', async () => {
    await h.stop();
    h = await startMcpHarness({ maxSessionsPerPerson: 2, maxBodyReads: { total: 40, perAddress: 40, perPerson: 40 } }, meGateFor(20));
    meRoute(h);

    const counts: number[] = [];
    const statuses = await Promise.all(
      Array.from({ length: 20 }, async (_, index) => {
        const agent = h.agent(`550e8400-e29b-41d4-a716-4466554407${String(index).padStart(2, '0')}`, undefined, 'person-greedy');
        const response = await post(h, h.authHeaders(agent));
        await response.arrayBuffer();
        counts.push(h.mcp.sessionCount());
        return response.status;
      }),
    );

    // One started later may take the place of one now idle; never are there more than allowed.
    expect(Math.max(...counts)).toBe(2);
    expect(statuses.every((status) => status === 200 || status === 503)).toBe(true);
    expect(h.mcp.sessionCount()).toBe(2);
  });

  it('opens no more sessions in all than it allows when many open at once', async () => {
    await h.stop();
    h = await startMcpHarness({ maxSessions: 2, maxBodyReads: { total: 40, perAddress: 40, perPerson: 40 } });
    meRoute(h);
    slowMe(h);

    const statuses = await Promise.all(
      Array.from({ length: 20 }, async (_, index) => {
        const response = await post(h, h.authHeaders(h.agent(`550e8400-e29b-41d4-a716-4466554402${String(index).padStart(2, '0')}`)));
        await response.arrayBuffer();
        return response.status;
      }),
    );

    expect(statuses.filter((status) => status === 200)).toHaveLength(2);
    expect(h.mcp.sessionCount()).toBe(2);
  });

  it('gives back the place of an open that failed or a session that ended', async () => {
    await h.stop();
    h = await startMcpHarness({ maxSessions: 1, maxSessionsPerGrant: 1 });
    meRoute(h);
    const revoked = h.agent(GRANT);
    h.api.revokeMcpToken(revoked.token);

    const refusedExchange = await post(h, h.authHeaders(revoked));
    const refusedByTransport = await post(h, { ...h.authHeaders(h.agent(GRANT)), accept: 'application/json' });
    const { transport } = await h.connect(h.agent(GRANT));
    await transport.terminateSession();
    const afterClose = await post(h, h.authHeaders(h.agent(GRANT)));

    expect([refusedExchange.status, refusedByTransport.status, afterClose.status]).toEqual([401, 406, 200]);
  });

  it('closes a session nobody used for its idle time', async () => {
    await h.stop();
    h = await startMcpHarness({ sessionIdleMs: 50 });
    meRoute(h);
    const opened = await post(h, h.authHeaders(h.agent(GRANT)));
    await opened.text();
    expect(h.mcp.sessionCount()).toBe(1);

    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(h.mcp.sessionCount()).toBe(0);
  });

  it('answers 429 when a request waited in vain for the others of its person', async () => {
    await h.stop();
    h = await startMcpHarness({ maxConcurrentRequestsPerPerson: 1, bodyWaitMs: 100 });
    meRoute(h);
    const gate = Promise.withResolvers<void>();
    h.api.route('GET', '/projects', async () => {
      await gate.promise;
      return { status: 200, json: { items: [] } };
    });
    const agent = h.agent(GRANT);
    const { client, transport } = await h.connect(agent);
    const slow = client.callTool({ name: 'list_projects', arguments: {} });
    await new Promise((resolve) => setTimeout(resolve, 100));

    const second = await post(h, { ...h.authHeaders(agent), 'mcp-session-id': transport.sessionId ?? '', 'mcp-protocol-version': LATEST_PROTOCOL_VERSION }, {
      jsonrpc: '2.0',
      id: 99,
      method: 'tools/list',
    });
    gate.resolve();
    await slow;

    expect(second.status).toBe(429);
    await client.close();
  });

  it('refuses a body over its limit before reading it', async () => {
    const agent = h.agent(GRANT);
    const response = await fetch(h.localUrl, {
      method: 'POST',
      headers: { ...MCP_POST, ...h.authHeaders(agent) },
      body: JSON.stringify({ ...INITIALIZE, padding: 'x'.repeat(BODY_LIMIT) }),
    });

    expect(response.status).toBe(413);
  });

  describe('a body from a caller it does not know yet', () => {
    const MiB = 1_048_576;

    it('refuses a large one that opens no session at once, without waiting for it', async () => {
      const stranger = { ...h.agent(GRANT), token: 'made-up' };

      const status = await announceBody(h.localUrl, { ...h.authHeaders(stranger), 'content-length': String(2 * MiB) });

      expect(status).toBe(413);
    });

    it('stops reading one sent in pieces at a small limit, far below the body limit', async () => {
      await h.stop();
      h = await startMcpHarness();
      meRoute(h);

      const streamed = await streamBody(h.localUrl, h.authHeaders(h.agent(GRANT)), 48 * MiB);

      expect(streamed.status === 413 || streamed.status === null).toBe(true);
      expect(streamed.sent).toBeLessThan(16 * MiB);
    });

    it('reads nothing on a session before the token is shown live: an unknown session, or a token the session does not hold', async () => {
      await h.stop();
      h = await startMcpHarness();
      meRoute(h);
      const owner = h.agent(GRANT);
      const opened = await post(h, h.authHeaders(owner));
      const sessionId = opened.headers.get('mcp-session-id') ?? '';
      await opened.text();
      const stranger = { ...h.agent(GRANT), token: 'made-up' };

      const unknown = await announceBody(h.localUrl, { ...h.authHeaders(owner), 'mcp-session-id': '550e8400-e29b-41d4-a716-446655440999', 'content-length': String(8 * MiB) });
      const foreign = await announceBody(h.localUrl, { ...h.authHeaders(stranger), 'mcp-session-id': sessionId, 'content-length': String(8 * MiB) });

      expect([unknown, foreign]).toEqual([404, 401]);
      expect(h.mcp.sessionCount()).toBe(1);
    });

    it('still takes a large body on a session whose token it holds', async () => {
      const agent = h.agent(GRANT);
      const opened = await post(h, h.authHeaders(agent));
      const sessionId = opened.headers.get('mcp-session-id') ?? '';
      await opened.text();

      const large = await post(
        h,
        { ...h.authHeaders(agent), 'mcp-session-id': sessionId, 'mcp-protocol-version': LATEST_PROTOCOL_VERSION },
        { ...TOOLS_LIST, params: { padding: 'x'.repeat(2 * MiB) } },
      );

      expect(large.status).toBe(200);
    });

    it('reads only a few bodies at once from one address, and only so many in all', async () => {
      await h.stop();
      h = await startMcpHarness({ trustedProxies: ['127.0.0.0/8'], maxBodyReads: { total: 3, perAddress: 2, perPerson: 2 }, bodyWaitMs: 200 });
      meRoute(h);
      let people = 0;
      const from = (address: string) => {
        people += 1;
        return { ...h.authHeaders(h.agent(GRANT, undefined, `person-${people}`)), 'x-forwarded-for': address };
      };
      const held = ['203.0.113.1', '203.0.113.1', '203.0.113.2'].map((address) => {
        const outgoing = request(h.localUrl, { method: 'POST', headers: { ...MCP_POST, ...from(address), 'transfer-encoding': 'chunked' } });
        outgoing.on('error', () => undefined);
        outgoing.write('{');
        return outgoing;
      });
      await new Promise((resolve) => setTimeout(resolve, 200));

      const sameAddress = await announceBody(h.localUrl, { ...from('203.0.113.1'), 'content-length': '100000' });
      const elsewhere = await announceBody(h.localUrl, { ...from('203.0.113.3'), 'content-length': '100000' });
      for (const outgoing of held) outgoing.destroy();
      await new Promise((resolve) => setTimeout(resolve, 100));
      const afterwards = await post(h, { ...h.authHeaders(h.agent(GRANT)), 'x-forwarded-for': '203.0.113.2' });

      expect([sameAddress, elsewhere, afterwards.status]).toEqual([429, 503, 200]);
    });

    it('has a request wait for a place, and takes turns between people however many one has waiting', async () => {
      await h.stop();
      h = await startMcpHarness({ trustedProxies: ['127.0.0.0/8'], maxBodyReads: { total: 1, perAddress: 1, perPerson: 1 } });
      meRoute(h);
      const { held } = holdBodies(h, ['203.0.113.1']);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const order: string[] = [];
      const open = async (address: string): Promise<number> => {
        const agent = h.agent(GRANT, undefined, `person-${address.replaceAll('.', '-')}`);
        const headers = { ...MCP_POST, ...h.authHeaders(agent), 'x-forwarded-for': address };
        const response = await fetch(h.localUrl, { method: 'POST', headers, body: padded(TOOLS_LIST) });
        await response.arrayBuffer();
        order.push(address);
        return response.status;
      };
      const many = Array.from({ length: 10 }, () => open('203.0.113.1'));
      await new Promise((resolve) => setTimeout(resolve, 100));
      const other = open('203.0.113.2');
      await new Promise((resolve) => setTimeout(resolve, 100));
      const beforeFree = order.length;
      for (const outgoing of held) outgoing.destroy();
      const statuses = await Promise.all([other, ...many]);

      expect(beforeFree).toBe(0);
      // Read, then told that the message opens no session: nobody was refused a place.
      expect(new Set(statuses)).toEqual(new Set([400]));
      expect(order.indexOf('203.0.113.2')).toBeLessThan(5);
    });

    it('lets only so many wait for one person, and frees the place of one that leaves', async () => {
      await h.stop();
      h = await startMcpHarness({ maxBodyReads: { total: 1, perAddress: 1, perPerson: 1 } });
      meRoute(h);
      const { held } = holdBodies(h, ['203.0.113.1']);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const headers = { ...MCP_POST, ...h.authHeaders(h.agent(GRANT)) };
      const large = async () => fetch(h.localUrl, { method: 'POST', headers, body: padded(INITIALIZE) });
      const leaving = new AbortController();
      const waiting = Array.from({ length: 32 }, async () =>
        fetch(h.localUrl, { method: 'POST', headers, body: padded(INITIALIZE), signal: leaving.signal }),
      );
      const left = Promise.allSettled(waiting);
      await new Promise((resolve) => setTimeout(resolve, 300));

      const oneTooMany = await large();
      leaving.abort();
      await left;
      await new Promise((resolve) => setTimeout(resolve, 200));
      const next = large();
      await new Promise((resolve) => setTimeout(resolve, 100));
      for (const outgoing of held) outgoing.destroy();
      const served = await next;

      expect([oneTooMany.status, oneTooMany.headers.get('retry-after')]).toEqual([429, '1']);
      expect(served.status).toBe(200);
      expect(h.mcp.sessionCount()).toBe(1);
    });

    it('keeps serving open sessions while requests on no session take every place of theirs', async () => {
      await h.stop();
      h = await startMcpHarness({ trustedProxies: ['127.0.0.0/8'], maxBodyReads: { total: 2, perAddress: 2, perPerson: 2 } });
      meRoute(h);
      const agent = h.agent(GRANT);
      const opened = await post(h, h.authHeaders(agent));
      const sessionId = opened.headers.get('mcp-session-id') ?? '';
      await opened.text();
      const { held } = holdBodies(h);
      await new Promise((resolve) => setTimeout(resolve, 200));

      const served = await post(
        h,
        { ...h.authHeaders(agent), 'mcp-session-id': sessionId, 'mcp-protocol-version': LATEST_PROTOCOL_VERSION },
        TOOLS_LIST,
      );
      for (const outgoing of held) outgoing.destroy();

      expect(served.status).toBe(200);
    });

    it('ends a request on no session whose body does not arrive in time, counting no failure of a live token', async () => {
      await h.stop();
      h = await startMcpHarness({
        trustedProxies: ['127.0.0.0/8'],
        maxBodyReads: { total: 2, perAddress: 2, perPerson: 2 },
        sessionlessBodyTimeoutMs: 200,
        failedAuthentication: { max: 1, windowMs: 60_000 },
      });
      meRoute(h);
      const { held, answered } = holdBodies(h);
      await new Promise((resolve) => setTimeout(resolve, 600));

      const sameAddress = await post(h, { ...h.authHeaders(h.agent(GRANT)), 'x-forwarded-for': '203.0.113.1' });
      const elsewhere = await post(h, { ...h.authHeaders(h.agent(GRANT)), 'x-forwarded-for': '203.0.113.3' });
      for (const outgoing of held) outgoing.destroy();

      expect(answered).toEqual([408, 408]);
      expect([sameAddress.status, elsewhere.status]).toEqual([200, 200]);
    });
  });

  it('closes a listening stream once it reaches its maximum age', async () => {
    await h.stop();
    h = await startMcpHarness({ streamMaxAgeMs: 200 });
    meRoute(h);
    const agent = h.agent(GRANT);
    const opened = await post(h, h.authHeaders(agent));
    const sessionId = opened.headers.get('mcp-session-id') ?? '';
    await opened.text();

    const stream = await fetch(h.localUrl, {
      method: 'GET',
      headers: { ...h.authHeaders(agent), accept: 'text/event-stream', 'mcp-session-id': sessionId, 'mcp-protocol-version': LATEST_PROTOCOL_VERSION },
    });
    const started = Date.now();
    await stream.text();

    expect(stream.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('answers 404 off its paths, 400 for a message that opens no session, and 404 for a session it does not know', async () => {
    const agent = h.agent(GRANT);
    const elsewhere = await fetch(h.localUrl.replace('/mcp', '/admin'));
    const noSession = await post(h, h.authHeaders(agent), { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const unknown = await post(h, { ...h.authHeaders(agent), 'mcp-session-id': '550e8400-e29b-41d4-a716-446655440999' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const garbled = await fetch(h.localUrl, { method: 'POST', headers: { ...MCP_POST, ...h.authHeaders(agent) }, body: '{"jsonrpc":' });

    expect([elsewhere.status, noSession.status, unknown.status, garbled.status]).toEqual([404, 400, 404, 400]);
    expect(h.mcp.sessionCount()).toBe(0);
  });

  it('ends a session its client deletes', async () => {
    const agent = h.agent(GRANT);
    const { transport } = await h.connect(agent);
    expect(h.mcp.sessionCount()).toBe(1);

    await transport.terminateSession();

    expect(h.mcp.sessionCount()).toBe(0);
  });

  it('opens no session when the agent interface cannot say which grant the token acts under', async () => {
    h.api.route('GET', '/me', () => ({ status: 500, json: { status: 500 } }));

    const response = await post(h, h.authHeaders(h.agent(GRANT)));

    expect(response.status).toBe(502);
    expect(h.mcp.sessionCount()).toBe(0);
  });

  it('ends the session once its MCP token is revoked, answering the tool call with an error', async () => {
    const agent = h.agent(GRANT);
    const { client } = await h.connect(agent);
    h.api.revokeMcpToken(agent.token);

    const result = await client.callTool({ name: 'list_projects', arguments: {} });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(result.isError).toBe(true);
    expect(h.mcp.sessionCount()).toBe(0);
  });

  it.each([
    ['a paused grant', 503, 503, null],
    ['an address that asked too often', 429, 429, '17'],
    ['an instance with agents switched off', 403, 503, null],
  ] as const)('opens no session for %s, without telling the assistant to sign in again or counting a failure', async (_who, answered, status, retryAfter) => {
    await h.stop();
    h = await startMcpHarness({ failedAuthentication: { max: 1, windowMs: 60_000 } });
    meRoute(h);
    const agent = h.agent(GRANT);
    h.api.refuseForNow(answered);

    const refused = await post(h, h.authHeaders(agent));
    h.api.refuseForNow(null);
    const later = await post(h, h.authHeaders(agent));

    expect(refused.status).toBe(status);
    expect(refused.headers.get('www-authenticate')).toBeNull();
    expect(refused.headers.get('retry-after')).toBe(retryAfter);
    expect(later.status).toBe(200);
  });

  it.each([
    ['paused or switched off after the exchange', 403, 503, null],
    ['unable to answer for now', 503, 503, '5'],
    ['asked too often', 429, 429, '9'],
  ] as const)('opens no session while the agent interface is %s, and counts no failure', async (_why, answered, status, retryAfter) => {
    await h.stop();
    h = await startMcpHarness({ failedAuthentication: { max: 1, windowMs: 60_000 } });
    const headers: Record<string, string> = retryAfter === null ? {} : { 'retry-after': retryAfter };
    h.api.route('GET', '/me', () => ({ status: answered, headers, json: {} }));
    const agent = h.agent(GRANT);

    const refused = await post(h, h.authHeaders(agent));
    meRoute(h);
    const later = await post(h, h.authHeaders(agent));

    expect(refused.status).toBe(status);
    expect(refused.headers.get('www-authenticate')).toBeNull();
    expect(refused.headers.get('retry-after')).toBe(retryAfter);
    expect(later.status).toBe(200);
  });

  it.each([503, 429, 403] as const)('keeps a session whose exchange is refused for now with %d', async (status) => {
    h.api.exchangedLifetimeSeconds = 1;
    const agent = h.agent(GRANT);
    const { client, transport } = await h.connect(agent);
    h.api.refuseForNow(status);
    await new Promise((resolve) => setTimeout(resolve, 600));

    const refused = await post(h, { ...h.authHeaders(agent), ...onSession(transport.sessionId) }, TOOLS_LIST);
    await expect(client.callTool({ name: 'list_projects', arguments: {} })).rejects.toThrow();
    h.api.refuseForNow(null);
    const resumed = await client.callTool({ name: 'list_projects', arguments: {} });

    expect(refused.status).toBe(status === 429 ? 429 : 503);
    expect(refused.headers.get('www-authenticate')).toBeNull();
    expect(resumed.isError).toBeUndefined();
    expect(h.mcp.sessionCount()).toBe(1);
  });

  it('counts failed authentications by the forwarded address when it sits behind the edge proxy', async () => {
    await h.stop();
    h = await startMcpHarness({ trustedProxies: ['127.0.0.0/8'], failedAuthentication: { max: 1, windowMs: 60_000 } });
    const statuses: number[] = [];
    for (const address of ['203.0.113.1', '203.0.113.1', '203.0.113.2']) {
      const response = await post(h, { authorization: 'Bearer wrong', 'x-forwarded-for': `${address}, 10.0.0.2` });
      statuses.push(response.status);
    }

    expect(statuses).toEqual([401, 429, 401]);
  });

  it('believes X-Forwarded-For only from the edge proxy’s address, so a neighbour cannot pick the address it is counted under', async () => {
    await h.stop();
    h = await startMcpHarness({ trustedProxies: ['192.0.2.10', '198.51.100.0/24'], failedAuthentication: { max: 1, windowMs: 60_000 } });
    const statuses: number[] = [];
    for (const address of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) {
      const response = await post(h, { authorization: 'Bearer wrong', 'x-forwarded-for': address });
      statuses.push(response.status);
    }

    expect(statuses).toEqual([401, 429, 429]);
  });

  it('never passes a client address the MCP client names on to the agent interface, only the one it worked out', async () => {
    const spoofing = { 'x-forwarded-for': '203.0.113.9', forwarded: 'for=203.0.113.9', 'x-real-ip': '203.0.113.9' };

    const response = await post(h, { ...h.authHeaders(h.agent(GRANT)), ...spoofing });

    expect(response.status).toBe(200);
    expect(h.api.calls.length).toBeGreaterThan(0);
    const ownAddress = /^(?:::ffff:)?127\.0\.0\.1$|^::1$/;
    for (const call of h.api.calls) {
      expect([call.headers.forwarded, call.headers['x-real-ip']]).toEqual([undefined, undefined]);
      expect(call.headers['x-forwarded-for']).toMatch(ownAddress);
    }
    expect(h.api.exchanges.length).toBeGreaterThan(0);
    for (const { forwardedFor } of h.api.exchanges) expect(forwardedFor).toMatch(ownAddress);
  });

  it('passes the assistant address it counts failures under on with the exchange and every call, behind the edge proxy', async () => {
    await h.stop();
    h = await startMcpHarness({ trustedProxies: ['127.0.0.1'] });
    meRoute(h);

    const response = await post(h, { ...h.authHeaders(h.agent(GRANT)), 'x-forwarded-for': '203.0.113.5, 10.0.0.2' });

    expect(response.status).toBe(200);
    expect(h.api.exchanges.length).toBeGreaterThan(0);
    expect(h.api.exchanges.map(({ forwardedFor }) => forwardedFor)).toEqual(h.api.exchanges.map(() => '203.0.113.5'));
    expect(h.api.calls.map((call) => call.headers['x-forwarded-for'])).toEqual(h.api.calls.map(() => '203.0.113.5'));
  });

  it('opens no session when the agent interface answers /me with something that names no grant', async () => {
    const answers = [
      { status: 200, headers: { 'content-type': 'application/json' }, bytes: Buffer.from('not json') },
      { status: 200, json: ['not', 'an', 'object'] },
      { status: 200, json: { grant: { projects: [] } } },
    ];
    const statuses: number[] = [];
    for (const answer of answers) {
      h.api.route('GET', '/me', () => answer);
      const response = await post(h, h.authHeaders(h.agent(GRANT)));
      statuses.push(response.status);
    }

    expect(statuses).toEqual([502, 502, 502]);
    expect(h.mcp.sessionCount()).toBe(0);
  });

  it('answers 502, not 401, when the authorization server cannot be reached for the exchange', async () => {
    await h.api.stop();

    const response = await post(h, h.authHeaders(h.agent(GRANT)));

    expect(response.status).toBe(502);
    expect(response.headers.get('www-authenticate')).toBeNull();
    expect(h.mcp.sessionCount()).toBe(0);
  });

  it('refuses a body over its limit that declares no length, once it has read past the limit', async () => {
    const agent = h.agent(GRANT);
    const status = await new Promise<number>((resolve, reject) => {
      const url = new URL(h.localUrl);
      const sent = request(
        { host: url.hostname, port: url.port, path: url.pathname, method: 'POST', headers: { ...MCP_POST, ...h.authHeaders(agent), 'transfer-encoding': 'chunked' } },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );
      sent.on('error', reject);
      sent.end(Buffer.alloc(BODY_LIMIT + 1, 0x20));
    });

    expect(status).toBe(413);
    expect(h.mcp.sessionCount()).toBe(0);
  });

  it('does not count an upload its client abandons midway as a failed authentication, and keeps serving', async () => {
    await h.stop();
    h = await startMcpHarness({ failedAuthentication: { max: 1, windowMs: 60_000 } });
    meRoute(h);
    const agent = h.agent(GRANT);
    const url = new URL(h.localUrl);
    const credentials = h.authHeaders(agent);
    await new Promise<void>((resolve, reject) => {
      const socket = connect(Number(url.port), url.hostname, () => {
        const head = [
          `POST ${url.pathname} HTTP/1.1`,
          `host: ${url.host}`,
          'content-type: application/json',
          'accept: application/json, text/event-stream',
          `authorization: ${credentials['authorization'] ?? ''}`,
          'content-length: 1000',
        ];
        socket.write(`${head.join('\r\n')}\r\n\r\n{"jsonrpc":`, () => {
          setTimeout(() => {
            socket.destroy();
            resolve();
          }, 100);
        });
      });
      socket.on('error', reject);
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    const next = await post(h, h.authHeaders(agent));

    expect(next.status).toBe(200);
  });

  it('forgets a stream its client gave up while its token was exchanged, so the session still ends when idle', async () => {
    await h.stop();
    h = await startMcpHarness({ maxSessionsPerGrant: 1, sessionIdleMs: 200 });
    meRoute(h);
    const agent = h.agent(GRANT);
    const opened = await post(h, h.authHeaders(agent));
    const session = opened.headers.get('mcp-session-id') ?? '';
    await opened.text();
    const held = Promise.withResolvers<void>();
    const letGo = Promise.withResolvers<void>();
    h.api.route('GET', '/me', async (call) => {
      held.resolve();
      await letGo.promise;
      return {
        status: 200,
        headers: { 'agent-limits': 'read=1048576; batch=100,262144; upload=1048576' },
        json: { grant: { id: call.grantId, scopes: ['projects:read'] }, client: { name: 'Agent' } },
      };
    });
    const renewed = { token: 'renewed-token' };
    h.api.issueMcpToken(renewed.token, GRANT);
    const leaving = new AbortController();
    const abandoned = fetch(h.localUrl, {
      headers: { accept: 'text/event-stream', ...h.authHeaders(renewed), 'mcp-session-id': session },
      signal: leaving.signal,
    });
    await held.promise;
    leaving.abort();
    await expect(abandoned).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 50));
    letGo.resolve();

    const deadline = Date.now() + 5000;
    while (h.mcp.sessionCount() > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.mcp.sessionCount()).toBe(0);
  });

  it('keeps no session for an initialize whose client left while its token was exchanged', async () => {
    const held = Promise.withResolvers<void>();
    const letGo = Promise.withResolvers<void>();
    h.api.route('GET', '/me', async (call) => {
      held.resolve();
      await letGo.promise;
      return {
        status: 200,
        headers: { 'agent-limits': 'read=1048576; batch=100,262144; upload=1048576' },
        json: { grant: { id: call.grantId, scopes: ['projects:read'] }, client: { name: 'Agent' } },
      };
    });
    const leaving = new AbortController();
    const abandoned = fetch(h.localUrl, {
      method: 'POST',
      headers: { ...MCP_POST, ...h.authHeaders(h.agent(GRANT)) },
      body: JSON.stringify(INITIALIZE),
      signal: leaving.signal,
    });
    await held.promise;
    leaving.abort();
    await expect(abandoned).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 50));
    letGo.resolve();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(h.mcp.sessionCount()).toBe(0);
  });

  it('keeps no session for an initialize request the transport refuses', async () => {
    await h.stop();
    h = await startMcpHarness({ maxSessionsPerGrant: 1 });
    meRoute(h);

    const refused = await post(h, { ...h.authHeaders(h.agent(GRANT)), accept: 'application/json' });
    const sessionsAfterRefusal = h.mcp.sessionCount();
    const accepted = await post(h, h.authHeaders(h.agent(GRANT)));

    expect(refused.status).toBe(406);
    expect(sessionsAfterRefusal).toBe(0);
    expect(accepted.status).toBe(200);
  });

  it('forgets the address counted first once it counts failures for as many addresses as it tracks', async () => {
    await h.stop();
    h = await startMcpHarness({ trustedProxies: ['127.0.0.1'], failedAuthentication: { max: 1, windowMs: 60_000 } });
    // Few connections, used again: opening one for each of ten thousand requests takes most of the time.
    const agent = new Agent({ keepAlive: true, maxSockets: 16 });
    const fail = async (address: string): Promise<number> => {
      return new Promise((resolve, reject) => {
        const sent = request(h.localUrl, { agent, headers: { authorization: 'Bearer not one token', 'x-forwarded-for': address } }, (response) => {
          response.resume();
          response.once('end', () => resolve(response.statusCode ?? 0));
        });
        sent.once('error', reject);
        sent.end();
      });
    };
    const first = [await fail('203.0.113.1'), await fail('203.0.113.1')];
    const others = Array.from({ length: 10_000 }, (_, index) => `10.0.${Math.floor(index / 256)}.${index % 256}`);
    for (let start = 0; start < others.length; start += 250) {
      await Promise.all(others.slice(start, start + 250).map(fail));
    }

    const forgotten = await fail('203.0.113.1');
    const stillCounted = await fail(others.at(-1) ?? '');
    agent.destroy();

    expect(first).toEqual([401, 429]);
    expect([forgotten, stillCounted]).toEqual([401, 429]);
  });

  it('goes on in the same session with a renewed token while a call made with the old one is in flight, even once that one is revoked', async () => {
    const agent = h.agent(GRANT);
    const { client, transport } = await h.connect(agent);
    const oldToken = agent.token;
    const asked = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    h.api.route('GET', '/projects', async () => {
      asked.resolve();
      await gate.promise;
      return { status: 401, json: { status: 401 } };
    });
    const inFlight = client.callTool({ name: 'list_projects', arguments: {} });
    await asked.promise;
    agent.token = 'renewed-token';
    h.api.issueMcpToken(agent.token, GRANT);

    const renewed = await post(h, { ...h.authHeaders(agent), ...onSession(transport.sessionId) }, TOOLS_LIST);
    h.api.revokeMcpToken(oldToken);
    h.api.route('GET', '/projects', () => ({ status: 200, json: { items: [] } }));
    gate.resolve();
    const finished = await inFlight;
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(renewed.status).toBe(200);
    expect(finished.isError).toBeUndefined();
    expect(h.mcp.sessionCount()).toBe(1);
    expect(h.api.exchanges.map((exchange) => exchange.subject)).toEqual([oldToken, 'renewed-token']);
    await client.close();
  });

  it('keeps a session that holds a renewed token when the exchange of its revoked old one is refused only then', async () => {
    const agent = h.agent(GRANT);
    const { client, transport } = await h.connect(agent);
    const asked = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    h.api.beforeExchange = () => {
      h.api.beforeExchange = null;
      asked.resolve();
      return gate.promise;
    };
    h.api.revokeMcpToken(agent.token);
    const refused = client.callTool({ name: 'list_projects', arguments: {} });
    await asked.promise;
    agent.token = 'renewed-token';
    h.api.issueMcpToken(agent.token, GRANT);

    const renewed = await post(h, { ...h.authHeaders(agent), ...onSession(transport.sessionId) }, TOOLS_LIST);
    gate.resolve();
    const answered = await refused;
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect([renewed.status, answered.isError]).toEqual([200, true]);
    expect(h.mcp.sessionCount()).toBe(1);
    await client.close();
  });

  it('shares one exchange between requests that show a renewed token at once', async () => {
    await h.stop();
    h = await startMcpHarness({ maxBodyReads: { total: 6, perAddress: 6, perPerson: 6 } });
    meRoute(h);
    const agent = h.agent(GRANT);
    const { client, transport } = await h.connect(agent);
    agent.token = 'renewed-token';
    h.api.issueMcpToken(agent.token, GRANT);

    const answers = await Promise.all(
      Array.from({ length: 6 }, async () => {
        const response = await post(h, { ...h.authHeaders(agent), ...onSession(transport.sessionId) }, {
          jsonrpc: '2.0',
          method: 'notifications/initialized',
        });
        await response.arrayBuffer();
        return response.status;
      }),
    );

    expect(answers).toEqual([202, 202, 202, 202, 202, 202]);
    expect(h.api.exchanges.filter((exchange) => exchange.subject === 'renewed-token')).toHaveLength(1);
    await client.close();
  });

  it('needs a live token on every request of a session, its own once its exchanged token is due included', async () => {
    h.api.exchangedLifetimeSeconds = 1;
    const agent = h.agent(GRANT);
    const { transport } = await h.connect(agent);
    const headers = { ...h.authHeaders(agent), ...onSession(transport.sessionId) };
    await new Promise((resolve) => setTimeout(resolve, 600));
    h.api.revokeMcpToken(agent.token);

    const posted = await post(h, headers, TOOLS_LIST);
    const listening = await fetch(h.localUrl, { headers: { ...headers, accept: 'text/event-stream' } });
    const deleted = await fetch(h.localUrl, { method: 'DELETE', headers });

    expect([posted.status, listening.status, deleted.status]).toEqual([401, 401, 401]);
    expect(posted.headers.get('www-authenticate')).toContain('error="invalid_token"');
    // The token may only have run out: the assistant renews it and goes on.
    expect(h.mcp.sessionCount()).toBe(1);
    agent.token = 'renewed-token';
    h.api.issueMcpToken(agent.token, GRANT);
    const renewed = await post(h, { ...headers, ...h.authHeaders(agent) }, TOOLS_LIST);
    expect(renewed.status).toBe(200);
  });

  it('spends one exchange on a bad token, wherever it is shown, and none once its address is locked out', async () => {
    await h.stop();
    h = await startMcpHarness({ failedAuthentication: { max: 3, windowMs: 60_000 } });
    meRoute(h);
    const { transport } = await h.connect(h.agent(GRANT));
    const before = h.api.exchanges.length;
    const bad = { authorization: 'Bearer made-up' };
    const statuses: number[] = [];
    for (const [headers, body] of [
      [bad, INITIALIZE],
      [{ ...bad, ...onSession(transport.sessionId) }, TOOLS_LIST],
      [{ ...bad, ...onSession('550e8400-e29b-41d4-a716-446655440999') }, TOOLS_LIST],
      [bad, INITIALIZE],
      [{ ...bad, ...onSession(transport.sessionId) }, TOOLS_LIST],
    ] as const) {
      const response = await post(h, headers, body);
      statuses.push(response.status);
    }

    expect(statuses).toEqual([401, 401, 401, 429, 429]);
    expect(h.api.exchanges.length - before).toBe(3);
  });

  it('starts no more exchanges at once for one address than it may fail', async () => {
    await h.stop();
    h = await startMcpHarness({ failedAuthentication: { max: 3, windowMs: 60_000 } });
    meRoute(h);
    const gate = Promise.withResolvers<void>();
    h.api.beforeExchange = () => gate.promise;
    const unknown = onSession('550e8400-e29b-41d4-a716-446655440999');

    const answers = Array.from({ length: 10 }, async (_, index) => {
      const response = await post(h, { authorization: `Bearer made-up-${index}`, ...unknown }, TOOLS_LIST);
      return response.status;
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const started = h.api.exchanges.length;
    gate.resolve();
    const statuses = await Promise.all(answers);

    expect(started).toBe(3);
    expect(statuses.toSorted()).toEqual([401, 401, 401, 429, 429, 429, 429, 429, 429, 429]);
  });

  it('answers 502, never 401, when the API does not know its service secret', async () => {
    const agent = h.agent(GRANT);
    h.api.internalSecret = 'another-secret-another-secret-0123';

    const refused = await post(h, h.authHeaders(agent));

    expect(refused.status).toBe(502);
    expect(refused.headers.get('www-authenticate')).toBeNull();
  });

  it('sends its service secret and the exchanged token, never the MCP token, with every call', async () => {
    const agent = h.agent(GRANT);
    const { client } = await h.connect(agent);
    await client.callTool({ name: 'list_projects', arguments: {} });

    expect(h.api.calls.length).toBeGreaterThan(1);
    for (const call of h.api.calls) {
      expect(call.headers['x-agent-internal-secret']).toBe(TEST_INTERNAL_SECRET);
      expect(call.headers.authorization).toMatch(/^Bearer exchanged-/);
      expect(JSON.stringify(call.headers)).not.toContain(agent.token);
    }
    await client.close();
  });

  it('answers 404 for a session that ended while a renewed token was being shown live', async () => {
    const agent = h.agent(GRANT);
    const { transport } = await h.connect(agent);
    const old = { ...h.authHeaders(agent), ...onSession(transport.sessionId) };
    const renewed = { token: 'renewed-token' };
    h.api.issueMcpToken(renewed.token, GRANT);
    const asked = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    h.api.beforeExchange = () => {
      asked.resolve();
      return gate.promise;
    };

    const late = post(h, { ...old, ...h.authHeaders(renewed) }, TOOLS_LIST);
    await asked.promise;
    const ended = await fetch(h.localUrl, { method: 'DELETE', headers: old });
    gate.resolve();
    const answer = await late;

    expect([ended.status, answer.status]).toEqual([200, 404]);
    expect(h.mcp.sessionCount()).toBe(0);
  });

  describe('against one member, or many addresses, taking every place', () => {
    it('ends a body on a session that arrives too slowly, counting no failure, while a slow but steady upload is served', async () => {
      await h.stop();
      h = await startMcpHarness({ sessionBodyPace: { windowMs: 200, minBytesPerSecond: 10_000 }, failedAuthentication: { max: 1, windowMs: 60_000 } });
      meRoute(h);
      const agent = h.agent(GRANT);
      const { client, transport } = await h.connect(agent);
      const headers = { ...h.authHeaders(agent), ...onSession(transport.sessionId) };

      const slow = await trickle(h.localUrl, headers);
      const steady = await new Promise<number | undefined>((resolve, reject) => {
        const outgoing = request(h.localUrl, { method: 'POST', headers: { ...MCP_POST, ...headers, 'transfer-encoding': 'chunked' } }, (incoming) => {
          incoming.resume();
          resolve(incoming.statusCode);
        });
        outgoing.once('error', reject);
        let pieces = 0;
        const timer = setInterval(() => {
          pieces += 1;
          if (pieces < 20) outgoing.write(' '.repeat(2000));
          else {
            clearInterval(timer);
            outgoing.end(JSON.stringify(TOOLS_LIST));
          }
        }, 50);
      });

      expect([slow, steady]).toEqual([408, 200]);
      await client.close();
    });

    it('ends a body that came fast at first and then stalls', async () => {
      await h.stop();
      h = await startMcpHarness({ sessionBodyPace: { windowMs: 200, minBytesPerSecond: 10_000 } });
      meRoute(h);
      const agent = h.agent(GRANT);
      const { client, transport } = await h.connect(agent);
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const headers = { ...MCP_POST, ...h.authHeaders(agent), ...onSession(transport.sessionId), 'transfer-encoding': 'chunked' };
        const outgoing = request(h.localUrl, { method: 'POST', headers }, (incoming) => {
          incoming.resume();
          resolve(incoming.statusCode);
          outgoing.destroy();
        });
        outgoing.once('error', reject);
        outgoing.write(' '.repeat(1_000_000));
      });

      expect(status).toBe(408);
      await client.close();
    });

    it('serves another member, behind the same address too, while one feeds eight slow bodies through several grants', async () => {
      const sessions: Record<string, string>[] = [];
      for (let grant = 0; grant < 4; grant += 1) {
        const agent = h.agent(`550e8400-e29b-41d4-a716-44665544050${grant}`, undefined, 'person-slow');
        const { transport } = await h.connect(agent);
        sessions.push({ ...h.authHeaders(agent), ...onSession(transport.sessionId) });
      }
      const slow = [...sessions, ...sessions].map(async (headers) => trickle(h.localUrl, headers));
      await new Promise((resolve) => setTimeout(resolve, 200));
      const { client } = await h.connect(h.agent(GRANT));

      const started = Date.now();
      const tools = await client.listTools();
      const waited = Date.now() - started;
      await h.mcp.close();
      await Promise.all(slow);

      expect(tools.tools.length).toBeGreaterThan(0);
      expect(waited).toBeLessThan(2000);
    });

    it('serves small messages while four people from two addresses hold every place with large slow bodies, on a session or on none', async () => {
      await h.stop();
      h = await startMcpHarness({ trustedProxies: ['127.0.0.0/8'] });
      meRoute(h);
      const held: Promise<number | null>[] = [];
      for (let person = 0; person < 4; person += 1) {
        const agent = h.agent(`550e8400-e29b-41d4-a716-44665544060${person}`, undefined, `person-slow-${person}`);
        const headers = { ...h.authHeaders(agent), 'x-forwarded-for': `203.0.113.${person % 2}` };
        const onOne = { ...headers, ...(await openSession(h, agent)) };
        held.push(trickle(h.localUrl, headers), trickle(h.localUrl, headers), trickle(h.localUrl, onOne), trickle(h.localUrl, onOne));
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
      const agent = h.agent(GRANT);

      const started = Date.now();
      const { client } = await h.connect(agent);
      const tools = await client.listTools();
      const waited = Date.now() - started;
      await h.mcp.close();
      await Promise.all(held);

      expect(tools.tools.length).toBeGreaterThan(0);
      expect(waited).toBeLessThan(1000);
    });

    it('gives one person only eight of the places for small bodies, and a body that does not say its length none', async () => {
      await h.stop();
      h = await startMcpHarness({ bodyWaitMs: 200, maxBodyReads: { total: 1, perAddress: 1, perPerson: 1 } });
      meRoute(h);
      const slow = h.agent(GRANT, undefined, 'person-slow');
      const headers = { ...h.authHeaders(slow), ...(await openSession(h, slow)) };
      const other = h.agent(OTHER_GRANT, undefined, 'person-other');
      const others = { ...h.authHeaders(other), ...(await openSession(h, other)) };
      const held = Array.from({ length: 8 }, () => {
        const outgoing = request(h.localUrl, { method: 'POST', headers: { ...MCP_POST, ...headers, 'content-length': '65536' } });
        outgoing.on('error', () => undefined);
        outgoing.write('{');
        return outgoing;
      });
      await new Promise((resolve) => setTimeout(resolve, 200));

      const ninth = await statusOn(h, headers);
      const fromOther = await statusOn(h, others);
      const large = trickle(h.localUrl, headers);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const unsaid = await trickle(h.localUrl, others);
      const oneByteOver = await announceBody(h.localUrl, { ...others, 'content-length': '65537' });
      for (const outgoing of held) outgoing.destroy();
      await h.mcp.close();
      await large;

      expect([ninth, fromOther]).toEqual([429, 200]);
      expect([unsaid, oneByteOver]).toEqual([429, 429]);
    });

    it('gives a bad token no place and reads none of its body, so junk from many addresses blocks no new connection', async () => {
      await h.stop();
      h = await startMcpHarness({ trustedProxies: ['127.0.0.0/8'] });
      meRoute(h);
      const before = h.api.exchanges.length;
      const junk = await Promise.all(
        Array.from({ length: 24 }, async (_, index) =>
          announceBody(h.localUrl, { authorization: `Bearer junk-${index}`, 'x-forwarded-for': `203.0.113.${index % 12}`, 'content-length': '1000' }),
        ),
      );
      const opened = await post(h, { ...h.authHeaders(h.agent(GRANT)), 'x-forwarded-for': '198.51.100.1' });

      expect(new Set(junk)).toEqual(new Set([401]));
      expect(opened.status).toBe(200);
      expect(h.api.exchanges.length - before).toBe(25);
    });

    it('holds no more sessions for one person than allowed, however many grants they gave, while another person opens theirs', async () => {
      await h.stop();
      h = await startMcpHarness({ maxSessionsPerPerson: 3, maxBodyReads: { total: 40, perAddress: 40, perPerson: 40 } });
      meRoute(h);
      slowMe(h);

      const counts: number[] = [];
      const statuses = await Promise.all(
        Array.from({ length: 12 }, async (_, index) => {
          const response = await post(h, h.authHeaders(h.agent(`550e8400-e29b-41d4-a716-4466554406${String(index).padStart(2, '0')}`, undefined, 'person-greedy')));
          const text = await response.text();
          expect(text + JSON.stringify([...response.headers])).not.toContain('person-greedy');
          counts.push(h.mcp.sessionCount());
          return response.status;
        }),
      );
      const other = await post(h, h.authHeaders(h.agent(GRANT)));

      // One started later may take the place of one now idle; never are there more than allowed.
      expect(Math.max(...counts)).toBe(3);
      expect(statuses.every((status) => status === 200 || status === 503)).toBe(true);
      expect(other.status).toBe(200);
      expect(h.mcp.sessionCount()).toBe(4);
    });

    it('counts IPv6 clients by their /64, and an IPv4 one written as IPv6 as itself', async () => {
      await h.stop();
      h = await startMcpHarness({ trustedProxies: ['127.0.0.0/8'], failedAuthentication: { max: 1, windowMs: 60_000 } });
      const statuses: number[] = [];
      for (const address of ['2001:db8:1:2::1', '2001:db8:1:2:ffff::9', '2001:db8:1:3::1', '192.0.2.1', '::ffff:192.0.2.1', '::ffff:192.0.2.2']) {
        const response = await post(h, { authorization: 'Bearer junk', 'x-forwarded-for': address });
        statuses.push(response.status);
      }

      expect(statuses).toEqual([401, 429, 401, 401, 429, 401]);
      expect(h.api.exchanges.map((exchange) => exchange.forwardedFor)).toEqual(['2001:db8:1:2::1', '2001:db8:1:3::1', '192.0.2.1', '::ffff:192.0.2.2']);
    });

    it('refuses a token longer than any issued itself, as a counted failure', async () => {
      await h.stop();
      h = await startMcpHarness({ failedAuthentication: { max: 1, windowMs: 60_000 } });
      const long = { authorization: `Bearer ${'x'.repeat(AGENT_TOKEN_EXCHANGE_MAX_LENGTH + 1)}` };

      const refused = await post(h, long);
      const again = await post(h, long);

      expect([refused.status, again.status]).toEqual([401, 429]);
      expect(refused.headers.get('www-authenticate')).toContain('error="invalid_token"');
      expect(h.api.exchanges).toEqual([]);
    });
  });

  it('costs the API one exchange for a client that asks for a newer protocol first and then opens its session', async () => {
    const agent = h.agent(GRANT);
    const probed = await post(h, h.authHeaders(agent), { jsonrpc: '2.0', id: 0, method: 'server/discover' });
    const { client } = await h.connect(agent);
    await client.callTool({ name: 'list_projects', arguments: {} });

    expect(probed.status).toBe(400);
    expect(h.api.exchanges).toHaveLength(1);
    await client.close();
  });

  it('costs the API few exchanges however often one member shows live tokens, on no session, a lost one, or in turns on one', async () => {
    const [first, second] = [h.agent(GRANT), h.agent(GRANT)];
    const { client, transport } = await h.connect(first);
    const lost = onSession('550e8400-e29b-41d4-a716-446655440999');
    const statuses = new Set<number>();
    for (let round = 0; round < 40; round += 1) {
      const none = await post(h, h.authHeaders(first), TOOLS_LIST);
      const unknown = await post(h, { ...h.authHeaders(first), ...lost }, TOOLS_LIST);
      const turns = await post(h, { ...h.authHeaders(round % 2 === 0 ? second : first), ...onSession(transport.sessionId) }, TOOLS_LIST);
      for (const response of [none, unknown, turns]) statuses.add(response.status);
    }

    expect([...statuses].toSorted()).toEqual([200, 400, 404]);
    expect(h.api.exchanges).toHaveLength(2);
    await client.close();
  });

  it('exchanges a live token only so often while the API refuses it for now, leaving others their exchanges', async () => {
    const agent = h.agent(GRANT);
    h.api.refuseForNow(503);
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const response = await post(h, h.authHeaders(agent));
      statuses.push(response.status);
    }
    const exchanges = h.api.exchanges.length;
    h.api.refuseForNow(null);
    const other = await post(h, h.authHeaders(h.agent(OTHER_GRANT)));

    expect(statuses).toEqual([...Array.from({ length: 20 }, () => 503), ...Array.from({ length: 5 }, () => 429)]);
    expect(exchanges).toBe(20);
    expect(other.status).toBe(200);
  });

  it('gives a revoked token nothing by the exchange kept for it: its first call is refused, and then so is the token', async () => {
    const agent = h.agent(GRANT);
    await post(h, h.authHeaders(agent), TOOLS_LIST);
    h.api.revokeMcpToken(agent.token);

    const { client } = await h.connect(agent);
    const result = await client.callTool({ name: 'list_projects', arguments: {} });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const again = await post(h, h.authHeaders(agent));

    expect(result.isError).toBe(true);
    expect(h.mcp.sessionCount()).toBe(0);
    expect(again.status).toBe(401);
  });

  it('exchanges anew for a session that outlives the exchange it was opened with', async () => {
    h.api.exchangedLifetimeSeconds = 1;
    const agent = h.agent(GRANT);
    await post(h, h.authHeaders(agent), TOOLS_LIST);
    const { client } = await h.connect(agent);
    const opened = h.api.exchanges.length;
    h.api.exchangedLifetimeSeconds = 300;
    await new Promise((resolve) => setTimeout(resolve, 600));

    const result = await client.callTool({ name: 'list_projects', arguments: {} });

    expect(opened).toBe(1);
    expect(result.isError).toBeUndefined();
    expect(h.api.exchanges).toHaveLength(2);
    await client.close();
  });

  describe('against answers that would fill its memory', () => {
    it('counts every message of a batch as a request in progress, and refuses one no session could ever take', async () => {
      await h.stop();
      h = await startMcpHarness({ maxConcurrentRequestsPerPerson: 4, bodyWaitMs: 100 });
      meRoute(h);
      const reads = heldReads(h);
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };

      const tooLarge = await post(h, headers, batchOf(5));
      const first = post(h, headers, batchOf(3));
      await until(() => reads.begun === 3);
      const second = await post(h, headers, batchOf(2, 200));
      const single = post(h, headers, readFile(300));
      await until(() => reads.begun === 4);
      reads.release();
      const batch = await first;
      const answered = await batch.text();
      const alone = await single;

      expect(tooLarge.status).toBe(400);
      expect([second.status, second.headers.get('retry-after')]).toEqual([429, '1']);
      expect(alone.status).toBe(200);
      expect([100, 101, 102].every((id) => answered.includes(`"id":${id}`))).toBe(true);
      expect(reads.begun).toBe(4);
    });

    it('bounds the requests one person has in progress over all their sessions, while another person is served', async () => {
      await h.stop();
      h = await startMcpHarness({ maxConcurrentRequestsPerPerson: 3, bodyWaitMs: 100 });
      meRoute(h);
      const reads = heldReads(h);
      const busy = h.agent(GRANT, undefined, 'person-busy');
      const alsoBusy = h.agent(OTHER_GRANT, undefined, 'person-busy');
      const other = h.agent('550e8400-e29b-41d4-a716-446655440103', undefined, 'person-other');
      const [one, two, three] = await Promise.all([busy, alsoBusy, other].map(async (agent) => ({ ...h.authHeaders(agent), ...(await openSession(h, agent)) })));

      const held = [post(h, one ?? {}, batchOf(2)), post(h, two ?? {}, readFile(1))];
      await until(() => reads.begun === 3);
      const past = await post(h, two ?? {}, readFile(2));
      const served = post(h, three ?? {}, readFile(3));
      await until(() => reads.begun === 4);
      reads.release();
      const answers = await Promise.all(held);
      await Promise.all(answers.map(async (answer) => answer.text()));
      const others = await served;
      const afterwards = await post(h, two ?? {}, readFile(4));

      expect(past.status).toBe(429);
      expect(others.status).toBe(200);
      expect(afterwards.status).toBe(200);
    });

    it('serves thirty quick reads sent at once on one session, those past the bound a little later', async () => {
      h.api.route('GET', FILE_ROUTE, async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return { status: 200, headers: { 'content-type': 'text/asciidoc' }, bytes: Buffer.from('text') };
      });
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const statuses = await Promise.all(
        batchOf(30).map(async (message) => {
          const response = await post(h, headers, message);
          await response.text();
          return response.status;
        }),
      );

      expect(new Set(statuses)).toEqual(new Set([200]));
    });

    it('goes on counting a request whose client left until its call to the API has ended', async () => {
      await h.stop();
      h = await startMcpHarness({ maxConcurrentRequestsPerPerson: 1, bodyWaitMs: 100 });
      meRoute(h);
      const reads = heldReads(h);
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };

      const leaving = new AbortController();
      const left = fetch(h.localUrl, { method: 'POST', headers: { ...MCP_POST, ...headers }, body: JSON.stringify(readFile(1)), signal: leaving.signal });
      await until(() => reads.begun === 1);
      leaving.abort();
      await Promise.allSettled([left.then(async (answer) => answer.text())]);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const during = await post(h, headers, TOOLS_LIST);
      reads.release();
      await until(async () => (await statusOn(h, headers)) === 200);

      expect(during.status).toBe(429);
    });

    it('closes an answer its client does not read, sending more or not, and gives its places back', async () => {
      await h.stop();
      h = await startMcpHarness({ maxConcurrentRequestsPerPerson: 8, bodyWaitMs: 100, answerPace: { stallMs: 400, minBytesPerSecond: 10_000_000 } });
      meRoute(h);
      h.api.route('GET', FILE_ROUTE, () => ({ status: 200, headers: { 'content-type': 'text/asciidoc' }, bytes: Buffer.alloc(3_500_000, 'a') }));
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const body = JSON.stringify(batchOf(8));
      const { hostname, port } = new URL(h.localUrl);
      const socket = connect(Number(port), hostname);
      socket.on('error', () => undefined);
      socket.pause();
      const lines = Object.entries({ ...MCP_POST, ...headers, host: hostname, 'content-length': String(body.length) }).map(([name, value]) => `${name}: ${value}`);
      socket.write(`POST /mcp HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n${body}`);
      const chatter = setInterval(() => socket.write('GET /health HTTP/1.1\r\nhost: x\r\n\r\n'), 50);

      await until(async () => (await statusOn(h, headers)) === 429);
      await until(async () => (await statusOn(h, headers)) === 200, 4000);
      clearInterval(chatter);
      socket.destroy();
      const readInTime = await post(h, headers, batchOf(8));

      const text = await readInTime.text();
      expect(text.length).toBeGreaterThan(8 * 3_500_000);
    });

    it('leaves a quiet call and a quiet listening stream alone, however long they say nothing', async () => {
      await h.stop();
      h = await startMcpHarness({ answerPace: { stallMs: 100, minBytesPerSecond: 10_000_000 } });
      meRoute(h);
      h.api.route('GET', FILE_ROUTE, async () => {
        await new Promise((resolve) => setTimeout(resolve, 800));
        return { status: 200, headers: { 'content-type': 'text/asciidoc' }, bytes: Buffer.from('late text') };
      });
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const listening = await fetch(h.localUrl, { headers: { ...headers, accept: 'text/event-stream' } });
      const reader = listening.body?.getReader();
      let ended = false;
      void reader?.read().then(({ done }) => {
        ended = done;
      }, () => {
        ended = true;
      });

      const answer = await post(h, headers, readFile(1));

      expect(await answer.text()).toContain('late text');
      expect(ended).toBe(false);
      await reader?.cancel();
    });
  });

  describe('against requests that end without an answer', () => {
    it('ends the answer of a cancelled call once its work has ended, however many were cancelled before a normal one', async () => {
      const reads = heldReads(h);
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const calls = Array.from({ length: 8 }, (_, index) => endsWithin(post(h, headers, readFile(index + 1)), 2000));
      await until(() => reads.begun === 8);
      const cancelled = await Promise.all(calls.map(async (_, index) => post(h, headers, cancel(index + 1))));
      reads.release();
      const ended = await Promise.all(calls);
      const ninth = endsWithin(post(h, headers, readFile(9)), 2000);
      await post(h, headers, cancel(9));

      expect(cancelled.map((response) => response.status)).toEqual(Array.from({ length: 8 }, () => 202));
      expect(ended).toEqual(Array.from({ length: 8 }, () => true));
      expect(await ninth).toBe(true);
      const normal = await post(h, headers, readFile(10));
      expect(await normal.text()).toContain('"id":10');
    });

    it('ends the answer of a batch holding a call and its cancellation, once every call in it is over', async () => {
      const reads = heldReads(h);
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const batch = post(h, headers, [readFile(1), cancel(1), readFile(2)]);
      await until(() => reads.begun === 2);
      const early = await endsWithin(batch.then((response) => response.clone()), 100);
      reads.release();
      const ended = await batch;

      expect(early).toBe(false);
      expect(await ended.text()).toContain('"id":2');
      expect(await statusOn(h, headers)).toBe(200);
    });

    it('takes a cancellation, an answer and the end of the session while everything a person may have in progress is', async () => {
      await h.stop();
      h = await startMcpHarness({ maxConcurrentRequestsPerPerson: 1, bodyWaitMs: 100 });
      meRoute(h);
      const reads = heldReads(h);
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const call = post(h, headers, readFile(1));
      await until(() => reads.begun === 1);

      const another = await statusOn(h, headers);
      const cancelled = await post(h, headers, cancel(1));
      const answer = await post(h, headers, { jsonrpc: '2.0', id: 5, result: {} });
      const ended = await fetch(h.localUrl, { method: 'DELETE', headers });
      reads.release();
      const left = await call;
      await left.text();

      expect([another, cancelled.status, answer.status, ended.status]).toEqual([429, 202, 202, 200]);
      expect(h.mcp.sessionCount()).toBe(0);
    });

    it('closes no idle session for a start its person has no request left for', async () => {
      await h.stop();
      h = await startMcpHarness({ maxConcurrentRequestsPerPerson: 1, bodyWaitMs: 100, maxSessionsPerGrant: 2 });
      meRoute(h);
      const reads = heldReads(h);
      const agent = h.agent(GRANT);
      const busy = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const idle = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const call = post(h, busy, readFile(1));
      await until(() => reads.begun === 1);

      const refused = await post(h, h.authHeaders(agent));
      reads.release();
      const answer = await call;
      await answer.text();

      expect(refused.status).toBe(429);
      expect(await statusOn(h, idle)).toBe(200);
    });

    it('counts a refusal shared by requests shown together once', async () => {
      await h.stop();
      h = await startMcpHarness({ failedAuthentication: { max: 3, windowMs: 60_000 } });
      meRoute(h);
      const agent = h.agent(GRANT);
      const session = await openSession(h, agent);
      const other = h.agent(OTHER_GRANT);
      slowMe(h);

      const mismatched = await Promise.all(Array.from({ length: 30 }, async () => statusOn(h, { ...h.authHeaders(other), ...session })));
      const revoked = h.agent('550e8400-e29b-41d4-a716-446655440103');
      h.api.route('GET', '/me', async (call) => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return call.grantId === GRANT ? { status: 200, json: { grant: { id: GRANT } } } : { status: 401, json: { status: 401 } };
      });
      const refusedByMe = await Promise.all(Array.from({ length: 30 }, async () => statusOn(h, h.authHeaders(revoked))));

      expect(new Set([...mismatched, ...refusedByMe])).toEqual(new Set([401]));
      expect(await statusOn(h, { ...h.authHeaders(agent), ...session })).toBe(200);
    });

    it('gives back the place of a request sent behind another on a connection that closed while its body was awaited', async () => {
      await h.stop();
      h = await startMcpHarness({ maxConcurrentRequestsPerPerson: 1, bodyWaitMs: 100 });
      meRoute(h);
      const agent = h.agent(GRANT);
      const session = await openSession(h, agent);
      const headers = { ...h.authHeaders(agent), ...session };
      const { hostname, port } = new URL(h.localUrl);
      slowMe(h);
      for (let round = 0; round < 3; round += 1) {
        const socket = connect(Number(port), hostname);
        socket.on('error', () => undefined);
        // All wait for the new token to be shown live, during which the connection closes.
        const renewed = { ...headers, ...h.authHeaders(h.agent(GRANT)) };
        socket.write(wire('POST', renewed, TOOLS_LIST) + wire('POST', renewed, TOOLS_LIST) + wire('GET', renewed));
        await new Promise((resolve) => setTimeout(resolve, 25));
        socket.destroy();
        await new Promise((resolve) => setTimeout(resolve, 150));
      }

      expect(await statusOn(h, headers)).toBe(200);
    });

    it('closes the answer of a call whose id another took over, which nothing would ever end', async () => {
      await h.stop();
      h = await startMcpHarness({ answerPace: { stallMs: 200, minBytesPerSecond: 10_000_000 } });
      meRoute(h);
      const reads = heldReads(h);
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const twins = [post(h, headers, readFile(1)), post(h, headers, readFile(1))].map(async (answer) => {
        const response = await answer;
        return response.text().catch(() => 'closed');
      });
      await until(() => reads.begun === 2);
      reads.release();
      const texts = await Promise.all(twins);

      expect(texts.filter((text) => text === 'closed')).toHaveLength(1);
      expect(await statusOn(h, headers)).toBe(200);
    });

    it('closes a connection whose listening stream keeps an answer behind it from ever going out', async () => {
      await h.stop();
      h = await startMcpHarness({ answerPace: { stallMs: 200, minBytesPerSecond: 10_000_000 } });
      meRoute(h);
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const { hostname, port } = new URL(h.localUrl);
      const socket = connect(Number(port), hostname);
      let closed = false;
      socket.on('error', () => undefined);
      socket.on('close', () => {
        closed = true;
      });
      socket.resume();
      socket.write(wire('GET', headers) + wire('POST', headers, TOOLS_LIST));

      await until(() => closed);
      await until(() => h.mcp.heldCount() === 0);
    });

    it('keeps the place of a large body until its request is over, and that of a small one only while it is read', async () => {
      await h.stop();
      h = await startMcpHarness({ maxBodyReads: { total: 1, perAddress: 1, perPerson: 1 }, bodyWaitMs: 100 });
      meRoute(h);
      const reads = heldReads(h);
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const large = async (message: unknown) => fetch(h.localUrl, { method: 'POST', headers: { ...MCP_POST, ...headers }, body: padded(message) });
      const first = large(readFile(1));
      await until(() => reads.begun === 1);

      const second = await large(TOOLS_LIST);
      const small = await statusOn(h, headers);
      reads.release();
      const answer = await first;
      await answer.text();
      const third = await large(TOOLS_LIST);

      expect([second.status, small, third.status]).toEqual([429, 200, 200]);
      await third.text();
    });

    it('refuses a message of too many small values without parsing it, on a session or on none, and takes a long text', async () => {
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const send = async (to: Record<string, string>, body: string) => {
        const response = await fetch(h.localUrl, { method: 'POST', headers: { ...MCP_POST, ...to }, body });
        await response.text();
        return response.status;
      };
      // No JSON at its end: that would be told as a parse error, had it been parsed.
      const many = `{"a":[${'{},'.repeat(60_000)}`;
      const call = readFile(1);
      const long = JSON.stringify({ ...call, params: { ...call.params, _meta: { text: '[{,'.repeat(300_000) } } });

      expect([await send(headers, many), await send(h.authHeaders(agent), many), await send(headers, long)]).toEqual([400, 400, 200]);
      const refused = await fetch(h.localUrl, { method: 'POST', headers: { ...MCP_POST, ...headers }, body: many });
      expect(await refused.text()).toContain('Refused');
    });

    it('takes a small body of many values though large ones have every place', async () => {
      await h.stop();
      h = await startMcpHarness({ maxBodyReads: { total: 1, perAddress: 1, perPerson: 1 }, bodyWaitMs: 100 });
      meRoute(h);
      const reads = heldReads(h);
      const uploader = h.agent(OTHER_GRANT, undefined, 'person-uploading');
      const uploading = { ...h.authHeaders(uploader), ...(await openSession(h, uploader)) };
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const upload = fetch(h.localUrl, { method: 'POST', headers: { ...MCP_POST, ...uploading }, body: padded(readFile(1)) });
      await until(() => reads.begun === 1);
      const first = [1, 2].map(async (id) => post(h, headers, dense(id)));
      await until(() => reads.begun === 3);
      const more = [3, 4].map(async (id) => post(h, headers, { ...dense(id), method: 'no/such/method' }));
      const others = await Promise.all(more);
      reads.release();
      const answers = await Promise.all([upload, ...first]);
      await Promise.all([...others, ...answers].map(async (answer) => answer.text()));

      expect([...others, ...answers].map(({ status }) => status)).toEqual([200, 200, 200, 200, 200]);
    });

    it('lets go of the large message of a cancelled call', async () => {
      await h.stop();
      h = await startMcpHarness();
      meRoute(h);
      h.api.route('GET', FILE_ROUTE, () => ({ status: 200, headers: { 'content-type': 'text/asciidoc' }, bytes: Buffer.from('text') }));
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      setFlagsFromString('--expose_gc');
      const collect: unknown = runInNewContext('gc');
      const heap = (): number => {
        if (typeof collect === 'function') collect();
        return process.memoryUsage().heapUsed;
      };
      const before = heap();
      for (let id = 1; id <= 12; id += 1) {
        const call = readFile(id);
        const message = { ...call, params: { ...call.params, _meta: { unused: 'x'.repeat(7 * 1_048_576) } } };
        const response = await post(h, headers, [message, cancel(id)]);
        await response.text();
      }
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(typeof collect).toBe('function');
      expect(heap() - before).toBeLessThan(16 * 1_048_576);
    });

    it('refuses a message larger than any it reads, and takes an upload to a path in another script', async () => {
      h.api.route('POST', `/projects/${PROJECT_ID}/uploads`, () => ({ status: 201, json: { fileId: FILE_ID } }));
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const upload = (base64: string) => callOf('upload_file', { projectId: PROJECT_ID, path: 'obrazy/pięć-図.png', mimeType: 'image/png', base64 });
      const taken = await post(h, headers, upload(Buffer.alloc(1_000_000).toString('base64')));
      const refused = await post(h, headers, upload(Buffer.alloc(7_000_000).toString('base64')));

      expect(taken.status).toBe(200);
      expect(await taken.text()).toContain(FILE_ID);
      expect(refused.status).toBe(413);
      expect(await refused.text()).toContain('upload limit');
    });

    it('gives the largest message the time it needs at the slowest pace allowed', () => {
      const slowestMs = (BODY_LIMIT / 32_768) * 1000;

      expect(h.mcp.server.requestTimeout).toBeGreaterThan(slowestMs);
    });

    it('takes a file as large as people may upload', async () => {
      const largest = 20 * 1_048_576;
      await h.stop();
      h = await startMcpHarness({ maxUploadBytes: largest });
      h.api.route('GET', '/me', (call) => ({ status: 200, headers: { 'agent-limits': `upload=${largest}` }, json: { grant: { id: call.grantId } } }));
      h.api.route('POST', `/projects/${PROJECT_ID}/uploads`, () => ({ status: 201, json: { fileId: FILE_ID } }));
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const upload = async (size: number): Promise<string> => {
        const base64 = Buffer.alloc(size, 7).toString('base64');
        const response = await post(h, headers, callOf('upload_file', { projectId: PROJECT_ID, path: 'a.png', mimeType: 'image/png', base64 }));
        return response.text();
      };

      expect(await upload(largest)).toContain(FILE_ID);
      expect(await upload(largest + 1)).toContain('413');
      expect(h.api.calls.filter((call) => call.method === 'POST').map((call) => call.body.length)).toEqual([largest]);
    });

    it.each([
      ['one address', { total: 8, perAddress: 1, perPerson: 3 }],
      ['everybody', { total: 1, perAddress: 6, perPerson: 3 }],
    ])('takes a very large body even where %s may take fewer places than a person', async (_whose, maxBodyReads) => {
      await h.stop();
      h = await startMcpHarness({ maxUploadBytes: 20 * 1_048_576, maxBodyReads, bodyWaitMs: 100 });
      meRoute(h);
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };

      const response = await post(h, headers, { ...TOOLS_LIST, params: { padding: 'x'.repeat(15_000_000) } });
      await response.arrayBuffer();

      expect(response.status).toBe(200);
    });

    it.each([
      [1_000_000, 200],
      [15_000_000, 429],
    ])('while one body of %d bytes arrives, answers a second one of the same person with %d', async (size, status) => {
      await h.stop();
      h = await startMcpHarness({ maxUploadBytes: 20 * 1_048_576, maxBodyReads: { total: 8, perAddress: 8, perPerson: 2 }, bodyWaitMs: 100 });
      meRoute(h);
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const arriving = request(h.localUrl, { method: 'POST', headers: { ...MCP_POST, ...headers, 'content-length': String(size) } });
      arriving.on('error', () => undefined);
      arriving.write('{');
      await new Promise((resolve) => setTimeout(resolve, 200));

      const second = await fetch(h.localUrl, { method: 'POST', headers: { ...MCP_POST, ...headers }, body: padded(TOOLS_LIST) });
      await second.arrayBuffer();
      arriving.destroy();

      expect(second.status).toBe(status);
    });

    it('serves on after a message of the greatest size that is no valid UTF-8', async () => {
      h.api.route('POST', `/projects/${PROJECT_ID}/files`, () => ({ status: 201, json: { fileId: FILE_ID } }));
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const [start = '', end = ''] = JSON.stringify(callOf('create_file', { projectId: PROJECT_ID, path: 'a.adoc', content: '@' })).split('@');
      const body = Buffer.concat([Buffer.from(start), Buffer.alloc(BODY_LIMIT - start.length - end.length, 0xFF), Buffer.from(end)]);
      const response = await fetch(h.localUrl, { method: 'POST', headers: { ...MCP_POST, ...headers }, body });

      expect(response.status).toBe(200);
      expect(await response.text()).toContain(FILE_ID);
      expect(await statusOn(h, headers)).toBe(200);
    });

    it('reads eight files of 1 MiB in one batch, whatever their script', async () => {
      h.api.route('GET', FILE_ROUTE, () => ({ status: 200, headers: { 'content-type': 'text/asciidoc' }, bytes: Buffer.from('漢'.repeat(349_525)) }));
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const response = await post(h, headers, batchOf(8));
      const text = await response.text();

      expect(text).not.toContain('isError');
      expect(text.length).toBeGreaterThan(8 * 349_525);
    });

    it('gives an outline far longer than a low read limit', async () => {
      h.api.route('GET', '/me', (call) => ({ status: 200, headers: { 'agent-limits': 'read=10000' }, json: { grant: { id: call.grantId } } }));
      h.api.route('GET', `${FILE_ROUTE}/outline`, () => ({ status: 200, json: { sections: 'x'.repeat(200_000) } }));
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const response = await post(h, headers, callOf('file_outline', { projectId: PROJECT_ID, fileId: FILE_ID }));
      const text = await response.text();

      expect(text).not.toContain('isError');
      expect(text.length).toBeGreaterThan(200_000);
    });

    it.each([
      [7, false],
      [20, true],
    ])('answers several people at once who each read a file of %i MiB: refused as too large, %s', async (size, refused) => {
      h.api.route('GET', FILE_ROUTE, () => ({ status: 200, headers: { 'content-type': 'text/asciidoc' }, bytes: Buffer.alloc(size * 1_048_576, 'a') }));
      const texts = await Promise.all(
        [0, 1, 2, 3].map(async (index) => {
          const agent = h.agent(`550e8400-e29b-41d4-a716-44665544080${index}`, undefined, `person-${index}`);
          const response = await post(h, { ...h.authHeaders(agent), ...(await openSession(h, agent)) }, readFile(1));
          return response.text();
        }),
      );

      for (const text of texts) {
        expect(text.slice(0, 500).includes('range of lines')).toBe(refused);
        expect(text.length > 7_000_000).toBe(!refused);
      }
    });

    it('says that a change may have been made when its answer is too large to pass on', async () => {
      h.api.route('POST', `${FILE_ROUTE}/edits`, () => ({ status: 200, json: { conflicts: 'x'.repeat(9_000_000) } }));
      const agent = h.agent(GRANT);
      const headers = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const edit = { projectId: PROJECT_ID, fileId: FILE_ID, baseVersion: 3, edits: [{ anchor: { lines: [1, 1] }, expected: 'a', replacement: 'b' }] };
      const response = await post(h, headers, callOf('edit_file', edit));
      const text = await response.text();

      expect(text).toContain('may have been made');
      expect(text).not.toContain('Ask for less');
    });

    it('refuses one person’s further reads before asking the API, but no change, no list and nobody else', async () => {
      longestFiles(h);
      h.api.route('POST', `${FILE_ROUTE}/edits`, () => ({ status: 200, json: { version: 2 } }));
      const { headers, socket } = await unread(h, GRANT, 'person-reading', 4);
      await until(() => readsServed(h) === 4);
      await until(async () => {
        const probe = await post(h, headers, readFile(1));
        const told = await probe.text();
        return told.includes('still waiting to be read');
      });
      const served = readsServed(h);
      const texts = [];
      const edit = { projectId: PROJECT_ID, fileId: FILE_ID, baseVersion: 3, edits: [{ anchor: { lines: [1, 1] }, expected: 'a', replacement: 'b' }] };
      for (const call of [readFile(3), callOf('edit_file', edit), callOf('list_projects', {})]) {
        const response = await post(h, headers, call);
        texts.push(await response.text());
      }
      const servedAfter = readsServed(h);
      const other = h.agent(OTHER_GRANT, undefined, 'person-other');
      const others = await post(h, { ...h.authHeaders(other), ...(await openSession(h, other)) }, readFile(1));
      const othersText = await others.text();
      socket.destroy();
      await until(async () => {
        const again = await post(h, headers, readFile(4));
        const text = await again.text();
        return text.length > 7_000_000;
      });

      expect(texts.map((text) => text.includes('isError'))).toEqual([true, false, false]);
      expect(servedAfter).toBe(served);
      expect(othersText.length).toBeGreaterThan(7_000_000);
    });

    it('refuses everybody’s reads once too much waits in all, and still gives the answers of changes', async () => {
      longestFiles(h);
      h.api.route('DELETE', EDIT_SESSION_ROUTE, () => ({ status: 200, json: { done: 'x'.repeat(200_000) } }));
      const people = await Promise.all([0, 1, 2].map(async (index) => unread(h, `550e8400-e29b-41d4-a716-44665544080${index}`, `person-${index}`, 8)));
      await until(() => readsServed(h) === 24);
      const other = h.agent(OTHER_GRANT, undefined, 'person-other');
      const others = { ...h.authHeaders(other), ...(await openSession(h, other)) };
      await until(async () => {
        const read = await post(h, others, readFile(1));
        const told = await read.text();
        return told.includes('still waiting to be read');
      });
      const written = await post(h, others, callOf('close_edit_session', { projectId: PROJECT_ID, sessionId: FILE_ID }));
      const text = await written.text();
      for (const { socket } of people) socket.destroy();

      expect(text.slice(0, 500)).toContain('xxxx');
    });
  });

  describe('at the most sessions a grant or person may hold', () => {
    it('gives neither of two starts at once a session the other took, with all but one of the grant’s in use', async () => {
      await h.stop();
      h = await startMcpHarness({ maxSessionsPerPerson: 60, maxConcurrentRequestsPerPerson: 60 });
      meRoute(h);
      const reads = heldReads(h);
      const agent = h.agent(GRANT);
      const calls: Promise<Response>[] = [];
      for (let used = 0; used < 9; used += 1) calls.push(post(h, { ...h.authHeaders(agent), ...(await openSession(h, agent)) }, readFile(used)));
      await until(() => reads.begun === 9);

      const starts = await Promise.all([post(h, h.authHeaders(agent)), post(h, h.authHeaders(agent))]);
      const afterwards = await post(h, h.authHeaders(agent));
      const works = await Promise.all(
        starts.filter((start) => start.status === 200).map(async (start) => statusOn(h, { ...h.authHeaders(agent), ...onSession(start.headers.get('mcp-session-id') ?? undefined) })),
      );
      reads.release();
      await Promise.all(calls);

      expect(starts.map((start) => start.status).toSorted((a, b) => a - b)).toEqual([200, 503]);
      expect(afterwards.status).toBe(503);
      expect(works).toEqual([200]);
    });

    it('starts thirty times in a row without ending a session, closing the grant’s own idle ones and nobody else’s', async () => {
      const other = h.agent(OTHER_GRANT, undefined, 'person-other');
      const others = { ...h.authHeaders(other), ...(await openSession(h, other)) };
      const agent = h.agent(GRANT, undefined, 'person-starting');
      const statuses: number[] = [];
      for (let start = 0; start < 30; start += 1) {
        const session = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
        statuses.push(await statusOn(h, session));
      }

      expect(statuses).toEqual(Array.from({ length: 30 }, () => 200));
      expect(h.mcp.sessionCount()).toBe(11);
      expect(await statusOn(h, others)).toBe(200);
    });

    it('closes the session idle longest, over every grant of a person at their own bound', async () => {
      await h.stop();
      h = await startMcpHarness({ maxSessionsPerPerson: 2 });
      meRoute(h);
      const opened: Record<string, string>[] = [];
      for (const grant of [GRANT, OTHER_GRANT]) {
        const agent = h.agent(grant, undefined, 'person-both');
        opened.push({ ...h.authHeaders(agent), ...(await openSession(h, agent)) });
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const [first, second] = opened;
      await statusOn(h, first ?? {});

      const third = await post(h, h.authHeaders(h.agent('550e8400-e29b-41d4-a716-446655440103', undefined, 'person-both')));

      expect(third.status).toBe(200);
      expect([await statusOn(h, first ?? {}), await statusOn(h, second ?? {})]).toEqual([200, 404]);
    });

    it('refuses a start only while every session of the grant is in use, by a request or by a body still arriving', async () => {
      await h.stop();
      h = await startMcpHarness({ maxSessionsPerGrant: 2 });
      meRoute(h);
      const reads = heldReads(h);
      const agent = h.agent(GRANT);
      const calling = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const sending = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
      const call = post(h, calling, readFile(1));
      const upload = request(h.localUrl, { method: 'POST', headers: { ...MCP_POST, ...sending, 'content-length': '100' } });
      upload.on('error', () => undefined);
      upload.write('{');
      await until(() => reads.begun === 1);
      await new Promise((resolve) => setTimeout(resolve, 100));

      const whileInUse = await post(h, h.authHeaders(agent));
      reads.release();
      const answer = await call;
      await answer.text();
      const afterwards = await post(h, h.authHeaders(agent));
      upload.destroy();

      expect([whileInUse.status, afterwards.status]).toEqual([503, 200]);
      expect(h.mcp.sessionCount()).toBe(2);
    });

    it('spares a session that listens while its client used it lately, and closes one that only listens after the others', async () => {
      await h.stop();
      h = await startMcpHarness({ maxSessionsPerGrant: 2, listeningIdleMs: 500 });
      meRoute(h);
      const agent = h.agent(GRANT);
      const listen = async () => {
        const session = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };
        const stream = await fetch(h.localUrl, { headers: { ...session, accept: 'text/event-stream' } });
        return { session, stream };
      };
      const first = await listen();
      const quiet = { ...h.authHeaders(agent), ...(await openSession(h, agent)) };

      const second = await listen();
      const spared = await statusOn(h, first.session);
      const closed = await statusOn(h, quiet);
      const bothListen = await post(h, h.authHeaders(agent));
      await new Promise((resolve) => setTimeout(resolve, 600));
      await statusOn(h, second.session);
      const later = await post(h, h.authHeaders(agent));
      const ended = await first.stream.text();

      expect([spared, closed, bothListen.status, later.status]).toEqual([200, 404, 503, 200]);
      expect(ended).not.toContain('error');
      expect([await statusOn(h, first.session), await statusOn(h, second.session)]).toEqual([404, 200]);
      await second.stream.body?.cancel();
    });
  });

  it('answers its health check without credentials', async () => {
    const response = await fetch(h.localUrl.replace('/mcp', '/health'));

    expect(response.status).toBe(200);
  });
});
