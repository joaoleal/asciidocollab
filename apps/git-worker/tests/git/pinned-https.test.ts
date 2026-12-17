import type { IncomingHttpHeaders } from 'node:http';
import https, { type Server } from 'node:https';
import { createPinnedHttpsTransport, loadTrustedCertificates } from '../../src/git/pinned-https.js';
import { createTestCertificateAuthority } from '../helpers/test-certificate-authority.js';

/** A server on `address` whose certificate is issued for `certifiedFor`, and the CA that signed it. */
async function startServer(address: string, certifiedFor: string) {
  const authority = await createTestCertificateAuthority(certifiedFor);
  const received: IncomingHttpHeaders[] = [];
  const server: Server = https.createServer(
    { key: authority.serverKey, cert: authority.serverCertificate },
    (request, response) => {
      received.push(request.headers);
      response.end('answered');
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
});
