import http from 'node:http';
import { once } from 'node:events';
import https, { type Server } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadTrustedCertificates } from '../../src/git/pinned-https.js';
import { openLfsGateway, type LfsGateway } from '../../src/git/lfs-gateway.js';
import { createTestCertificateAuthority, type TestCertificateAuthority } from '../helpers/test-certificate-authority.js';

const SERVER_HOST = 'bitbucket.test';
const OID = 'a'.repeat(64);
const CONTENT = Buffer.from('the bytes of a large file');
const CREDENTIAL = `Basic ${Buffer.from('jsmith:the-token').toString('base64')}`;

interface Answer {
  readonly status: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly text: string;
}

/** Sends one request the way git-lfs would. */
function send(url: string, method: string, body = '', headers: Record<string, string> = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const outgoing = http.request(url, { method, headers, agent: false }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () =>
        resolve({ status: response.statusCode ?? 0, headers: response.headers, text: Buffer.concat(chunks).toString('utf8') }),
      );
    });
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

describe('openLfsGateway', () => {
  let authority: TestCertificateAuthority;
  let server: Server;
  let port: number;
  let gateway: LfsGateway;
  let respond: (request: IncomingMessage, response: ServerResponse) => void;
  let received: { url: string; headers: http.IncomingHttpHeaders }[];

  beforeAll(async () => {
    authority = await createTestCertificateAuthority(SERVER_HOST);
    server = https.createServer({ key: authority.serverKey, cert: authority.serverCertificate }, (request, response) => {
      received.push({ url: request.url ?? '', headers: request.headers });
      respond(request, response);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    port = typeof address === 'object' && address !== null ? address.port : 0;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(async () => {
    received = [];
    gateway = await openGateway(await loadTrustedCertificates(authority.caPath));
  });

  afterEach(async () => {
    await gateway.close();
  });

  function openGateway(trustedCertificates: readonly string[]): Promise<LfsGateway> {
    return openLfsGateway({
      endpoint: `${origin()}/scm/DOCS/repo.git/info/lfs`,
      address: '127.0.0.1',
      username: 'jsmith',
      token: 'the-token',
      trustedCertificates,
    });
  }

  function origin(): string {
    return `https://${SERVER_HOST}:${port}`;
  }

  /** Makes the server answer the batch request with these objects, and everything else with the content. */
  function offerObjects(objects: unknown): void {
    respond = (request, response) => {
      if (!request.url?.endsWith('/objects/batch')) {
        response.writeHead(request.headers.range === undefined ? 200 : 206, {
          'Content-Length': String(CONTENT.length),
          'Set-Cookie': 'session=of-the-server',
        });
        response.end(CONTENT);
        return;
      }
      response.end(JSON.stringify({ transfer: 'a-custom-agent', objects }));
    };
  }

  async function batch(): Promise<Answer> {
    return send(`${gateway.endpoint}/objects/batch`, 'POST', JSON.stringify({ operation: 'download', objects: [{ oid: OID, size: 1 }] }));
  }

  async function offeredAddress(): Promise<string> {
    const answer = await batch();
    const [object] = JSON.parse(answer.text).objects;
    return object.actions.download.href;
  }

  it('asks the server with the operation’s credential and offers git-lfs an address of its own', async () => {
    offerObjects([{ oid: OID, size: 25, actions: { download: { href: `${origin()}/storage/${OID}?sig=1`, header: { Authorization: 'JWT one' } } } }]);

    const answer = await batch();

    expect(received[0]?.url).toBe('/scm/DOCS/repo.git/info/lfs/objects/batch');
    expect(received[0]?.headers.authorization).toBe(CREDENTIAL);
    expect(answer.status).toBe(200);
    expect(answer.text).not.toContain(SERVER_HOST);
    expect(answer.text).not.toContain('JWT one');
    expect(JSON.parse(answer.text)).toEqual({
      transfer: 'basic',
      objects: [{ oid: OID, size: 25, authenticated: true, actions: { download: { href: expect.stringContaining(gateway.endpoint) } } }],
    });
  });

  it('carries a transfer with the server’s own headers, and passes back nothing but the content', async () => {
    const header = { Authorization: 'JWT one', Host: 'elsewhere.example', 'Content-Length': '999' };
    offerObjects([{ oid: OID, size: 25, actions: { download: { href: `${origin()}/storage/${OID}?sig=1`, header } } }]);

    const answer = await send(await offeredAddress(), 'GET', '', { Range: 'bytes=0-', Authorization: 'Basic from-git-lfs' });

    expect(answer.status).toBe(206);
    expect(answer.text).toBe(CONTENT.toString());
    expect(answer.headers['set-cookie']).toBeUndefined();
    expect(received[1]?.url).toBe(`/storage/${OID}?sig=1`);
    expect(received[1]?.headers).toMatchObject({ authorization: 'JWT one', range: 'bytes=0-', host: `${SERVER_HOST}:${port}` });
  });

  it('presents the credential for a transfer the server handed out no authorization for', async () => {
    offerObjects([{ oid: OID, size: 25, actions: { download: { href: `${origin()}/storage/${OID}` } } }]);

    await send(await offeredAddress(), 'GET');

    expect(received[1]?.headers.authorization).toBe(CREDENTIAL);
  });

  it('presents no credential for a transfer the server calls authenticated already', async () => {
    offerObjects([{ oid: OID, size: 25, authenticated: true, actions: { download: { href: `${origin()}/storage/${OID}` } } }]);

    await send(await offeredAddress(), 'GET');

    expect(received[1]?.headers.authorization).toBeUndefined();
  });

  it.each([
    ['another host', () => `https://elsewhere.example:${port}/x`],
    ['another port of the same host', () => `https://${SERVER_HOST}:${port + 1}/x`],
    ['plain HTTP', () => `http://${SERVER_HOST}:${port}/x`],
    ['loopback', () => `https://127.0.0.1:${port}/x`],
    ['loopback by name', () => 'http://localhost/x'],
    ['an address with credentials in it', () => `https://a:b@${SERVER_HOST}:${port}/x`],
    ['something that is no address', () => 'x'],
  ])('refuses a transfer to %s', async (_label, href) => {
    offerObjects([{ oid: OID, size: 25, actions: { download: { href: href() } } }]);

    const answer = await batch();

    const [object] = JSON.parse(answer.text).objects;
    expect(object).toEqual({ oid: OID, size: 25, error: { code: 422, message: expect.any(String) } });
  });

  it('never follows the redirect of a transfer', async () => {
    offerObjects([{ oid: OID, size: 25, actions: { download: { href: `${origin()}/storage/${OID}` } } }]);
    const address = await offeredAddress();
    respond = (_request, response) => {
      response.writeHead(302, { Location: 'http://127.0.0.1/x' });
      response.end();
    };

    const answer = await send(address, 'GET');

    expect(answer.status).toBe(422);
    expect(answer.headers.location).toBeUndefined();
  });

  it('never follows a redirect, and never asks git-lfs for a credential', async () => {
    const statuses: number[] = [];
    for (const status of [307, 401]) {
      respond = (_request, response) => {
        response.writeHead(status, { Location: 'http://127.0.0.1/x' });
        response.end();
      };
      const answer = await batch();
      expect(answer.headers.location).toBeUndefined();
      statuses.push(answer.status);
    }

    expect(statuses).toEqual([422, 403]);
  });

  it('answers nobody who does not know its path, and nobody after it is closed', async () => {
    offerObjects([]);
    const { origin: base } = new URL(gateway.endpoint);

    const stranger = await send(`${base}/objects/batch`, 'POST', '{}');
    await gateway.close();

    expect(stranger.status).toBe(404);
    expect(received).toEqual([]);
    await expect(batch()).rejects.toThrow(/ECONNREFUSED/);
  });

  it('drops a request the server has not answered yet when it is closed', async () => {
    const asked = new Promise<ServerResponse>((resolve) => {
      respond = (_request, response) => resolve(response);
    });
    const unanswered = expect(batch()).rejects.toThrow(/socket hang up|ECONNRESET/);
    const serverSide = await asked;
    const connectionDropped = once(serverSide, 'close');

    await gateway.close();

    await connectionDropped;
    await unanswered;
  }, 5000);

  it('refuses a server whose certificate is not trusted, sending it nothing', async () => {
    offerObjects([]);
    await gateway.close();
    gateway = await openGateway(await loadTrustedCertificates(null));

    const answer = await batch();

    expect(answer.status).toBe(502);
    expect(received).toEqual([]);
  });

  it('passes on what the server says about locks', async () => {
    respond = (_request, response) => response.end(JSON.stringify({ ours: [], theirs: [] }));

    const answer = await send(`${gateway.endpoint}/locks/verify`, 'POST', '{}');

    expect(received[0]?.url).toBe('/scm/DOCS/repo.git/info/lfs/locks/verify');
    expect(JSON.parse(answer.text)).toEqual({ ours: [], theirs: [] });
  });
  it('passes on the error the server gives for an object, and says something for one it gives no detail of', async () => {
    offerObjects([
      { oid: OID, size: 25, error: { code: 404, message: 'Object does not exist' } },
      { oid: 'b'.repeat(64), size: 3, error: {} },
    ]);

    const answer = await batch();

    expect(JSON.parse(answer.text).objects).toEqual([
      { oid: OID, size: 25, error: { code: 404, message: 'Object does not exist' } },
      { oid: 'b'.repeat(64), size: 3, error: { code: 422, message: 'The server refused this object.' } },
    ]);
  });

  it('leaves out what is no object, and offers nothing for an object the server has nothing to do with', async () => {
    offerObjects([
      'not an object',
      { oid: OID },
      { oid: OID, size: 25 },
      { oid: 'b'.repeat(64), size: 3, actions: { download: null, upload: { href: `${origin()}/up` }, verify: { href: `${origin()}/verify` } } },
      { oid: 'c'.repeat(64), size: 4, actions: { upload: 'not an action' } },
    ]);

    const answer = await batch();

    expect(JSON.parse(answer.text).objects).toEqual([
      { oid: OID, size: 25 },
      {
        oid: 'b'.repeat(64),
        size: 3,
        authenticated: true,
        actions: { upload: { href: expect.stringContaining(gateway.endpoint) }, verify: { href: expect.stringContaining(gateway.endpoint) } },
      },
      { oid: 'c'.repeat(64), size: 4, error: { code: 422, message: expect.any(String) } },
    ]);
  });

  it('carries an upload only with the method the server offered it for', async () => {
    offerObjects([{ oid: OID, size: 25, actions: { upload: { href: `${origin()}/up/${OID}` } } }]);
    const offered = await batch();
    const [object] = JSON.parse(offered.text).objects;
    const address: string = object.actions.upload.href;

    const wrongMethod = await send(address, 'GET');
    const upload = await send(address, 'PUT', 'the uploaded bytes', { 'Content-Type': 'application/octet-stream' });

    expect(wrongMethod.status).toBe(404);
    expect(upload.status).toBe(200);
    expect(received.map((entry) => entry.url)).toEqual(['/scm/DOCS/repo.git/info/lfs/objects/batch', `/up/${OID}`]);
    expect(received[1]?.headers['content-type']).toBe('application/octet-stream');
  });

  it('answers git-lfs with the server’s refusal of a transfer', async () => {
    offerObjects([{ oid: OID, size: 25, actions: { download: { href: `${origin()}/storage/${OID}` } } }]);
    const address = await offeredAddress();
    respond = (_request, response) => {
      response.writeHead(500);
      response.end('the server broke');
    };

    const answer = await send(address, 'GET');

    expect(answer.status).toBe(500);
    expect(answer.text).not.toContain('the server broke');
  });

  it('drops the connection of a transfer the server breaks off halfway', async () => {
    offerObjects([{ oid: OID, size: 25, actions: { download: { href: `${origin()}/storage/${OID}` } } }]);
    const address = await offeredAddress();
    respond = (_request, response) => {
      response.writeHead(200, { 'Content-Length': '1000' });
      response.write('only the start');
      setTimeout(() => response.socket?.destroy(), 20);
    };

    await expect(send(address, 'GET')).rejects.toThrow(/aborted|socket hang up|ECONNRESET/);
  }, 5000);

  it.each([
    ['something that is not JSON', 'not json'],
    ['JSON that is no batch', JSON.stringify({ objects: 'none' })],
    ['larger than any batch answer', JSON.stringify({ objects: [], padding: 'x'.repeat(4 * 1024 * 1024) })],
  ])('refuses a batch answer that is %s', async (_label, body) => {
    respond = (_request, response) => response.end(body);

    const answer = await batch();

    expect(answer.status).toBe(422);
  });

  it.each([
    ['batch', 'objects/batch'],
    ['lock verification', 'locks/verify'],
  ])('refuses a %s request larger than any it needs, without asking the server', async (_label, route) => {
    const answer = await send(`${gateway.endpoint}/${route}`, 'POST', 'x'.repeat(4 * 1024 * 1024 + 1));

    expect(answer.status).toBe(413);
    expect(received).toEqual([]);
  });

  it('passes on the server’s refusal of a lock verification, and refuses an answer that says nothing', async () => {
    const statuses: number[] = [];
    for (const [status, body] of [
      [404, '{}'],
      [200, '[]'],
    ] as const) {
      respond = (_request, response) => {
        response.writeHead(status);
        response.end(body);
      };
      const answer = await send(`${gateway.endpoint}/locks/verify`, 'POST', '{}');
      statuses.push(answer.status);
    }

    expect(statuses).toEqual([404, 422]);
  });
});
