import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import https, { type Server } from 'node:https';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import {
  createPinnedHttpsTransport,
  loadTrustedCertificates,
  pinnedHttpsOptions,
  trustCaBundleForProviderCalls,
} from '../../src/git/pinned-https.js';
import { createTestCertificateAuthority, type TestCertificateAuthority } from '../helpers/test-certificate-authority.js';

/** A server on `address` whose certificate is issued for `certifiedFor`, and the CA that signed it. */
async function startServer(
  address: string,
  certifiedFor: string,
  answer: (request: IncomingMessage, response: ServerResponse) => void = (_request, response) => response.end('answered'),
) {
  const authority = await createTestCertificateAuthority(certifiedFor);
  const received: IncomingHttpHeaders[] = [];
  const server: Server = https.createServer(
    { key: authority.serverKey, cert: authority.serverCertificate },
    (request, response) => {
      received.push(request.headers);
      answer(request, response);
    },
  );
  await new Promise<void>((resolve) => server.listen(0, address, resolve));
  const bound = server.address();
  const port = typeof bound === 'object' && bound !== null ? bound.port : 0;
  const send = createPinnedHttpsTransport(await loadTrustedCertificates(authority.caPath));
  const close = () => new Promise((resolve) => server.close(resolve));
  return { port, received, send, close };
}

describe('createPinnedHttpsTransport', () => {
  it('reaches a server named by an IPv6 literal and verifies its certificate against that address', async () => {
    const { port, received, send, close } = await startServer('::1', '::1');
    try {
      const answer = await send({ url: `https://[::1]:${port}/rest`, address: '::1', method: 'GET', timeoutMs: 5000 });

      expect(answer).toMatchObject({ status: 200, bodyText: 'answered' });
      expect(received[0]?.host).toBe(`[::1]:${port}`);
    } finally {
      await close();
    }
  });

  it('reaches a server named by an IPv4 literal and verifies its certificate against that address', async () => {
    const { port, send, close } = await startServer('127.0.0.1', '127.0.0.1');
    try {
      const answer = await send({ url: `https://127.0.0.1:${port}/`, address: '127.0.0.1', method: 'GET', timeoutMs: 5000 });

      expect(answer.status).toBe(200);
    } finally {
      await close();
    }
  });

  it.each([
    ['another IPv6 address', '[::1]', '::1', 'fd12::7'],
    ['a name only', '[::1]', '::1', 'bitbucket.test'],
    ['another name', 'bitbucket.test', '127.0.0.1', 'elsewhere.test'],
  ])('refuses a server whose certificate is for %s', async (_label, host, address, certifiedFor) => {
    const { port, received, send, close } = await startServer(address, certifiedFor);
    try {
      await expect(send({ url: `https://${host}:${port}/`, address, method: 'GET', timeoutMs: 5000 })).rejects.toThrow(
        /does not match certificate/,
      );
      expect(received).toEqual([]);
    } finally {
      await close();
    }
  });

  it('connects to the vetted address, whatever the name resolves to', async () => {
    const { port, send, close } = await startServer('127.0.0.1', 'bitbucket.test');
    try {
      const answer = await send({ url: `https://bitbucket.test:${port}/`, address: '127.0.0.1', method: 'GET', timeoutMs: 5000 });

      expect(answer.status).toBe(200);
    } finally {
      await close();
    }
  });
  it('sends a body, and passes back every header with a repeated one joined', async () => {
    const bodies: string[] = [];
    const { port, send, close } = await startServer('127.0.0.1', '127.0.0.1', (request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
      request.on('end', () => {
        bodies.push(body);
        response.setHeader('Set-Cookie', ['one=1', 'two=2']);
        response.end('created');
      });
    });
    try {
      const answer = await send({ url: `https://127.0.0.1:${port}/hooks`, address: '127.0.0.1', method: 'POST', body: '{"a":1}', timeoutMs: 5000 });

      expect(bodies).toEqual(['{"a":1}']);
      expect(answer.bodyText).toBe('created');
      expect(answer.headers?.['set-cookie']).toBe('one=1, two=2');
    } finally {
      await close();
    }
  });

  it('reads no more than a mebibyte of an answer, and passes back none of it then', async () => {
    const { port, send, close } = await startServer('127.0.0.1', '127.0.0.1', (_request, response) => {
      response.end('x'.repeat(2 * 1024 * 1024));
    });
    try {
      const answer = await send({ url: `https://127.0.0.1:${port}/`, address: '127.0.0.1', method: 'GET', timeoutMs: 5000 });

      expect(answer).toMatchObject({ status: 200, bodyText: '' });
    } finally {
      await close();
    }
  });

  it('gives up on a server that does not answer in time', async () => {
    const { port, send, close } = await startServer('127.0.0.1', '127.0.0.1', () => undefined);
    try {
      await expect(send({ url: `https://127.0.0.1:${port}/`, address: '127.0.0.1', method: 'GET', timeoutMs: 200 })).rejects.toThrow(
        /timed out/,
      );
    } finally {
      await close();
    }
  });

  it('refuses to send anything over plain HTTP', async () => {
    const send = createPinnedHttpsTransport(await loadTrustedCertificates(null));

    await expect(send({ url: 'http://127.0.0.1/', address: '127.0.0.1', method: 'GET', timeoutMs: 5000 })).rejects.toThrow(/HTTPS only/);
  });
});

describe('pinnedHttpsOptions', () => {
  it('connects to the HTTPS port when the URL names none', () => {
    expect(pinnedHttpsOptions(new URL('https://bitbucket.test/rest'), '127.0.0.1', []).port).toBe(443);
  });

  it.each([
    ['one address', false, ['10.0.0.7', 4]],
    ['every address', true, [[{ address: '10.0.0.7', family: 4 }]]],
  ])('answers a lookup asking for %s with the vetted address only', (_label, all, expected) => {
    const { lookup } = pinnedHttpsOptions(new URL('https://bitbucket.test/'), '10.0.0.7', []);
    const answers: unknown[][] = [];

    lookup?.('elsewhere.test', { all }, (_error: unknown, ...answer: unknown[]) => answers.push(answer));

    expect(answers).toEqual([expected]);
  });
});

describe('trusting the CA bundle for provider calls made with fetch', () => {
  let authority: TestCertificateAuthority;
  let server: https.Server;
  let url: string;
  const defaults = getCACertificates('default');

  beforeAll(async () => {
    authority = await createTestCertificateAuthority('127.0.0.1');
    server = https.createServer({ key: authority.serverKey, cert: authority.serverCertificate }, (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"ok":true}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('not listening');
    url = `https://127.0.0.1:${address.port}/api/v4/version`;
  });

  afterAll(async () => {
    setDefaultCACertificates(defaults);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('changes nothing when no bundle is configured', async () => {
    await trustCaBundleForProviderCalls('');

    await expect(fetch(url)).rejects.toThrow();
  });

  it('lets fetch verify a provider signed by the private CA, which it refused before', async () => {
    await expect(fetch(url)).rejects.toThrow();

    await trustCaBundleForProviderCalls(authority.caPath);

    const response = await fetch(url);
    expect(response.status).toBe(200);
  });
});
