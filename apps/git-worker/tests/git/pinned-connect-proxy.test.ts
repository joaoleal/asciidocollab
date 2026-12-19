import net from 'node:net';
import http from 'node:http';
import { createPinnedConnectProxy, type PinnedConnectProxy } from '../../src/git/pinned-connect-proxy.js';

/** A plain TCP echo server on loopback: whatever arrives is sent back, prefixed. */
async function startEchoServer(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => socket.write(`echo:${chunk.toString('utf8')}`));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('echo server not listening');
  return { port: address.port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

/** Sends a CONNECT for `authority` through the proxy; returns the status line and, on 200, the tunnel. */
async function connectThrough(proxyUrl: string, authority: string): Promise<{ status: number; socket: net.Socket }> {
  const proxy = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const request = http.request({ host: proxy.hostname, port: Number(proxy.port), method: 'CONNECT', path: authority });
    request.on('connect', (response, socket) => resolve({ status: response.statusCode ?? 0, socket }));
    request.on('error', reject);
    request.end();
  });
}

/** A loopback port nothing listens on: one that was just given back. */
async function closedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('probe server not listening');
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}

/** Sends `text` raw over a new connection to the proxy and collects everything it answers until it closes or `until` matches. */
async function rawExchange(proxyUrl: string, text: string, until: RegExp): Promise<string> {
  const proxy = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    let answer = '';
    const socket = net.connect({ host: proxy.hostname, port: Number(proxy.port) }, () => socket.write(text));
    socket.on('data', (chunk) => {
      answer += chunk.toString('utf8');
      if (until.test(answer)) {
        socket.destroy();
        resolve(answer);
      }
    });
    socket.on('end', () => resolve(answer));
    socket.on('error', reject);
  });
}

async function roundTrip(socket: net.Socket, text: string): Promise<string> {
  return new Promise((resolve) => {
    socket.once('data', (chunk) => resolve(chunk.toString('utf8')));
    socket.write(text);
  });
}

describe('pinned CONNECT proxy', () => {
  let proxy: PinnedConnectProxy;
  let echo: { port: number; close: () => Promise<void> };
  let clock = 1_000_000;

  beforeEach(async () => {
    clock = 1_000_000;
    proxy = createPinnedConnectProxy({ ttlMs: 60_000, now: () => clock });
    echo = await startEchoServer();
  });

  afterEach(async () => {
    await proxy.close();
    await echo.close();
  });

  it('tunnels to the vetted address of an admitted server, whatever its name resolves to', async () => {
    const proxyUrl = await proxy.route({ host: 'bitbucket.invalid', port: echo.port, addresses: ['127.0.0.1'] });
    expect(proxyUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    const { status, socket } = await connectThrough(proxyUrl, `bitbucket.invalid:${echo.port}`);

    expect(status).toBe(200);
    expect(await roundTrip(socket, 'ping')).toBe('echo:ping');
    socket.destroy();
  });

  it('matches the admitted host case-insensitively', async () => {
    const proxyUrl = await proxy.route({ host: 'Bitbucket.Invalid', port: echo.port, addresses: ['127.0.0.1'] });
    const { status, socket } = await connectThrough(proxyUrl, `BITBUCKET.invalid:${echo.port}`);
    expect(status).toBe(200);
    socket.destroy();
  });

  it('refuses a host or port nothing admitted, connecting nowhere', async () => {
    const proxyUrl = await proxy.route({ host: 'bitbucket.invalid', port: echo.port, addresses: ['127.0.0.1'] });

    for (const authority of [`other.invalid:${echo.port}`, `bitbucket.invalid:${echo.port + 1}`, `127.0.0.1:${echo.port}`]) {
      const { status, socket } = await connectThrough(proxyUrl, authority);
      expect(status).toBe(403);
      socket.destroy();
    }
  });

  it('forgets an admission once it lapses', async () => {
    const proxyUrl = await proxy.route({ host: 'bitbucket.invalid', port: echo.port, addresses: ['127.0.0.1'] });
    clock += 60_001;

    const { status, socket } = await connectThrough(proxyUrl, `bitbucket.invalid:${echo.port}`);

    expect(status).toBe(403);
    socket.destroy();
  });

  it('answers anything but CONNECT with 405, so it can never be used to fetch plain-HTTP URLs', async () => {
    const proxyUrl = await proxy.route({ host: 'bitbucket.invalid', port: echo.port, addresses: ['127.0.0.1'] });
    const status = await new Promise<number>((resolve, reject) => {
      const request = http.request(`${proxyUrl}/`, { method: 'GET', headers: { Host: `bitbucket.invalid:${echo.port}` } }, (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      request.on('error', reject);
      request.end();
    });
    expect(status).toBe(405);
  });

  it('listens on loopback only', async () => {
    const proxyUrl = await proxy.route({ host: 'bitbucket.invalid', port: echo.port, addresses: ['127.0.0.1'] });
    expect(new URL(proxyUrl).hostname).toBe('127.0.0.1');
  });
  it.each(['bitbucket.invalid', ':443', 'bitbucket.invalid:0', 'bitbucket.invalid:70000', 'bitbucket.invalid:https'])(
    'refuses the malformed authority %p',
    async (authority) => {
      const proxyUrl = await proxy.route({ host: 'bitbucket.invalid', port: 443, addresses: ['127.0.0.1'] });

      const { status, socket } = await connectThrough(proxyUrl, authority);

      expect(status).toBe(403);
      socket.destroy();
    },
  );

  it('matches an admitted IPv6 server whether or not its address is in brackets', async () => {
    const proxyUrl = await proxy.route({ host: '[FD00::1]', port: echo.port, addresses: ['127.0.0.1'] });

    const { status, socket } = await connectThrough(proxyUrl, `[fd00::1]:${echo.port}`);

    expect(status).toBe(200);
    socket.destroy();
  });

  it('passes on what the client sent along with its CONNECT request', async () => {
    const proxyUrl = await proxy.route({ host: 'bitbucket.invalid', port: echo.port, addresses: ['127.0.0.1'] });
    const authority = `bitbucket.invalid:${echo.port}`;

    const answer = await rawExchange(proxyUrl, `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\nearly`, /echo:early/);

    expect(answer).toMatch(/^HTTP\/1\.1 200 /);
    expect(answer).toContain('echo:early');
  });

  it('answers 502 when the vetted address can not be reached', async () => {
    const port = await closedPort();
    const proxyUrl = await proxy.route({ host: 'bitbucket.invalid', port, addresses: ['127.0.0.1'] });

    const { status, socket } = await connectThrough(proxyUrl, `bitbucket.invalid:${port}`);

    expect(status).toBe(502);
    socket.destroy();
  });

  it('refuses a target without any vetted address', async () => {
    await expect(proxy.route({ host: 'bitbucket.invalid', port: 443, addresses: [] })).rejects.toThrow(/at least one vetted address/);
  });

  it('closes without ever having listened', async () => {
    const unused = createPinnedConnectProxy();

    await expect(unused.close()).resolves.toBeUndefined();
  });
});
