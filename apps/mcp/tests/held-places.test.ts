/** @file Whatever mixture of requests is thrown at the server, nothing any of them held stays held. */
import { connect } from 'node:net';
import type { Socket } from 'node:net';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { startMcpHarness } from './helpers/mcp-harness.js';
import type { McpHarness } from './helpers/mcp-harness.js';

const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440201';
const FILE_ID = '550e8400-e29b-41d4-a716-446655440202';
const REQUESTS = 400;

/** Numbers from 0 up to 1 that are the same for the same seed (mulberry32). */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = Math.trunc(state + 0x6D_2B_79_F5);
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Waits for a time. */
async function pause(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** A request as it goes over the wire, its announced length larger than its content when `missing` bytes never come. */
function wire(method: string, headers: Record<string, string>, content = '', missing = 0): string {
  const all = {
    host: 'localhost',
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'content-length': String(content.length + missing),
    ...headers,
  };
  return `${method} /mcp HTTP/1.1\r\n${Object.entries(all).map(([name, value]) => `${name}: ${value}`).join('\r\n')}\r\n\r\n${content}`;
}

describe('what requests hold', () => {
  let h: McpHarness;
  afterEach(async () => {
    await h.stop();
  });

  it.each([1, 2, 3, 4])('is all given back after answers, errors, aborts, cancellations, batches, pipelining and timeouts mixed at random (seed %i)', async (seed) => {
    const random = randomFrom(seed);
    const below = (limit: number): number => Math.floor(random() * limit);
    h = await startMcpHarness(
      {
        maxSessions: 12,
        maxSessionsPerGrant: 3,
        maxConcurrentRequestsPerSession: 4,
        maxConcurrentRequestsPerPerson: 6,
        maxBodyReads: { total: 3, perAddress: 3, perPerson: 2 },
        bodyWaitMs: 100,
        sessionBodyPace: { windowMs: 150, minBytesPerSecond: 200_000 },
        sessionlessBodyTimeoutMs: 150,
        answerPace: { stallMs: 200, minBytesPerSecond: 50_000_000 },
        failedAuthentication: { max: 100_000, windowMs: 60_000 },
      },
      undefined,
      150,
    );
    h.api.route('GET', '/me', async (call) => {
      await pause(below(10));
      return { status: 200, json: { grant: { id: call.grantId } } };
    });
    h.api.route('GET', '/projects/{project}/files/{file}', async () => {
      const kind = below(10);
      // The slowest go past the time a call may take.
      await pause(kind === 0 ? 250 : below(40));
      if (kind === 1) return { status: 500, json: { status: 500 } };
      if (kind === 2) return { status: 401, json: { status: 401 } };
      return { status: 200, headers: { 'content-type': 'text/asciidoc' }, bytes: Buffer.alloc(kind < 5 ? 3_000_000 : 100, 'a') };
    });
    const agents = Array.from({ length: 4 }, (_, index) => h.agent(`550e8400-e29b-41d4-a716-44665544010${index}`, undefined, `person-${index % 3}`));
    const sessions: Record<string, string>[] = [];
    const { hostname, port } = new URL(h.localUrl);
    const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'random', version: '1' } } };
    const start = async (): Promise<void> => {
      const headers = h.authHeaders(agents[below(agents.length)] ?? { token: 'none' });
      const response = await fetch(h.localUrl, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(initialize) });
      await response.text();
      const id = response.headers.get('mcp-session-id');
      if (id !== null) sessions.push({ ...headers, 'mcp-session-id': id, 'mcp-protocol-version': LATEST_PROTOCOL_VERSION });
    };
    await Promise.all(Array.from({ length: 4 }, async () => start()));

    let ids = 0;
    const message = (): unknown => {
      // Now and then an id is used again while it may still be in progress.
      if (below(12) !== 0) ids += 1;
      const kind = below(10);
      if (kind < 5) return { jsonrpc: '2.0', id: ids, method: 'tools/call', params: { name: 'read_file', arguments: { projectId: PROJECT_ID, fileId: FILE_ID } } };
      if (kind < 8) return { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: Math.max(ids - below(3), 1) } };
      if (kind === 8) return { jsonrpc: '2.0', id: ids, method: 'no/such/method' };
      return { jsonrpc: '2.0', id: ids, method: 'tools/list' };
    };
    const single = (): string => {
      const session = { ...sessions[below(sessions.length)] };
      const other = agents[below(agents.length)];
      if (below(15) === 0 && other !== undefined) Object.assign(session, h.authHeaders(other));
      if (below(20) === 0) session['authorization'] = 'Bearer junk';
      if (below(20) === 0) return wire('GET', session);
      if (below(40) === 0) return wire('DELETE', session);
      if (below(30) === 0) return wire('POST', h.authHeaders(agents[0] ?? { token: 'none' }), JSON.stringify(initialize));
      const content = below(4) === 0 ? JSON.stringify(Array.from({ length: below(7) }, () => message())) : JSON.stringify(message());
      return wire('POST', session, below(6) === 0 ? content + ' '.repeat(100_000) : content, below(12) === 0 ? [50, 90_000][below(2)] : 0);
    };
    const sockets: Socket[] = [];
    const send = async (): Promise<void> => {
      const socket = connect(Number(port), hostname);
      sockets.push(socket);
      socket.on('error', () => undefined);
      const reads = below(6) !== 0;
      if (reads) socket.resume();
      else socket.pause();
      for (let behind = below(4) === 0 ? 1 + below(3) : 1; behind > 0; behind -= 1) socket.write(single());
      if (below(3) === 0) setTimeout(() => socket.destroy(), below(60));
      await pause(below(8));
    };
    for (let sent = 0; sent < REQUESTS; sent += 1) {
      await send();
      if (below(15) === 0) await start();
    }

    // The clients that stay leave their connections open: only listening streams are still held then.
    const settled = Date.now() + 6000;
    while (h.mcp.heldCount() > h.mcp.listeningCount() && Date.now() < settled) await pause(20);
    const withClients = h.mcp.heldCount() - h.mcp.listeningCount();
    for (const socket of sockets) socket.destroy();
    while (h.mcp.heldCount() > 0 && Date.now() < settled + 1000) await pause(20);

    expect(withClients).toBe(0);
    expect(h.mcp.heldCount()).toBe(0);
    expect(h.api.calls.filter((call) => call.url.includes('/files/')).length).toBeGreaterThan(50);
  });
});
