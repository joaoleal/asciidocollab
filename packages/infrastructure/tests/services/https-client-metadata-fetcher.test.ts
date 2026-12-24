import { createServer } from 'node:https';
import type { IncomingMessage, RequestListener, Server } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { ClientIdPage } from '@asciidocollab/domain';
import { HttpsClientMetadataFetcher } from '../../src/services/https-client-metadata-fetcher';
import type { ClientMetadataFetcherOptions } from '../../src/services/https-client-metadata-fetcher';
import { createServerCertificate } from '../helpers/test-server-certificate';
import type { TestServerCertificate } from '../helpers/test-server-certificate';

const HOST = 'pages.example.com';
const PAGE = ClientIdPage.create(`https://${HOST}/oauth/client.json`);
const DOCUMENT = { client_id: PAGE.value, client_name: 'Agent', redirect_uris: ['http://127.0.0.1/cb'] };
const SECRET_TEXT = 'internal-service-banner';

let certificate: TestServerCertificate;
let server: Server;
let answer: RequestListener;
let requests: IncomingMessage[];
let connections: number;

/** The page's document, padded with spaces to a length in bytes. */
function padded(length: number): string {
  const text = JSON.stringify(DOCUMENT);
  return text + ' '.repeat(length - text.length);
}

/** The port a server listens on. */
function portOf(listening: { address(): AddressInfo | string | null }): number {
  const address = listening.address();
  if (address === null || typeof address === 'string') throw new Error('not listening on a port');
  return address.port;
}

beforeAll(async () => {
  certificate = await createServerCertificate(HOST);
  server = createServer({ key: certificate.key, cert: certificate.cert }, (request, response) => {
    requests.push(request);
    answer(request, response);
  });
  server.on('connection', () => {
    connections += 1;
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  requests = [];
  connections = 0;
  answer = (_request, response) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(DOCUMENT));
});

/** Reads the page from the local server, or says why it was refused. */
async function read(options: ClientMetadataFetcherOptions = {}, page = PAGE): Promise<unknown> {
  const fetcher = new HttpsClientMetadataFetcher({
    resolve: async () => ['127.0.0.1'],
    isAllowed: () => true,
    port: portOf(server),
    trustedCertificates: certificate.authority,
    ...options,
  });
  const result = await fetcher.fetch(page);
  if (result.success) return result.value;
  expect(result.error.message).not.toContain(SECRET_TEXT);
  return result.error.reason;
}

describe('HttpsClientMetadataFetcher', () => {
  it('reads a page with one plain GET that carries no credential', async () => {
    expect(await read()).toEqual({ name: 'Agent', redirectUris: ['http://127.0.0.1/cb'] });
    const [request, ...more] = requests;
    expect(more).toEqual([]);
    expect(request).toMatchObject({ method: 'GET', url: '/oauth/client.json' });
    expect(request?.headers.host).toMatch(/^pages\.example\.com(:\d+)?$/);
    expect(Object.keys(request?.headers ?? {}).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'accept',
      'accept-encoding',
      'connection',
      'host',
      'user-agent',
    ]);
  });

  it('resolves the name once and names the host to the server', async () => {
    const asked: string[] = [];
    let serverName: unknown;
    answer = (request, response) => {
      serverName = Reflect.get(request.socket, 'servername');
      response.end(JSON.stringify(DOCUMENT));
    };
    await read({
      resolve: async (host) => {
        asked.push(host);
        return ['127.0.0.1'];
      },
    });
    expect(asked).toEqual([HOST]);
    expect(serverName).toBe(HOST);
  });

  describe('the address check', () => {
    it.each([
      ['a loopback address', ['127.0.0.1']],
      ['a metadata address', ['169.254.169.254']],
      ['a mapped loopback address', ['::ffff:127.0.0.1']],
      ['one private address among public ones', ['93.184.216.34', '10.0.0.1']],
      ['text that is no address', ['pages.internal']],
    ])('connects to nothing for %s', async (_case, addresses) => {
      const reason = await read({ resolve: async () => addresses, isAllowed: undefined });
      expect(reason).toBe('address_not_public');
      expect(connections).toBe(0);
    });

    it('checks every address the resolver gave', async () => {
      const checked: string[] = [];
      await read({
        resolve: async () => ['127.0.0.1', '127.0.0.2'],
        isAllowed: (address) => {
          checked.push(address);
          return true;
        },
      });
      expect(checked).toEqual(['127.0.0.1', '127.0.0.2']);
    });

    it('tries the next address when one does not answer', async () => {
      expect(await read({ resolve: async () => ['127.0.0.9', '127.0.0.1'] })).toMatchObject({ name: 'Agent' });
    });
  });

  it('ignores a proxy named in the environment', async () => {
    const before = { ...process.env };
    process.env.HTTPS_PROXY = 'http://127.0.0.1:1';
    process.env.https_proxy = 'http://127.0.0.1:1';
    process.env.NODE_USE_ENV_PROXY = '1';
    try {
      expect(await read()).toMatchObject({ name: 'Agent' });
    } finally {
      process.env = before;
    }
  });

  describe('TLS', () => {
    it('refuses a certificate the platform does not trust', async () => {
      expect(await read({ trustedCertificates: undefined })).toBe('unreachable');
      expect(requests).toEqual([]);
    });

    it('refuses a certificate for another host', async () => {
      expect(await read({}, ClientIdPage.create('https://other.example.com/oauth/client.json'))).toBe('unreachable');
      expect(requests).toEqual([]);
    });
  });

  it.each([301, 302, 307, 308])('does not follow a %i answer', async (status) => {
    answer = (_request, response) => response.writeHead(status, { location: '/elsewhere' }).end(JSON.stringify(DOCUMENT));
    expect(await read()).toBe('not_found');
    expect(requests).toHaveLength(1);
  });

  it.each([201, 204, 206, 401, 404, 500])('refuses a %i answer without repeating it', async (status) => {
    answer = (_request, response) => response.writeHead(status).end(status === 204 ? undefined : SECRET_TEXT);
    expect(await read()).toBe('not_found');
  });

  it.each([
    ['text', Buffer.from(SECRET_TEXT)],
    ['nothing', Buffer.alloc(0)],
    ['JSON cut short', Buffer.from('{"client_id":')],
    ['a JSON list', Buffer.from('[]')],
    ['bytes that are not UTF-8', Buffer.from([0x22, 0xFF, 0x22])],
  ])('refuses %s', async (_case, body) => {
    answer = (_request, response) => response.end(body);
    expect(await read()).toBe('not_json');
  });

  it('refuses an answer in an encoding it did not accept', async () => {
    answer = (_request, response) => response.writeHead(200, { 'content-encoding': 'gzip' }).end(gzipSync(JSON.stringify(DOCUMENT)));
    expect(await read()).toBe('not_json');
  });

  it('passes on why a page is not usable', async () => {
    answer = (_request, response) => response.end(JSON.stringify({ ...DOCUMENT, client_id: 'https://evil.example/id' }));
    expect(await read()).toBe('other_client');
  });

  describe('the size limit', () => {
    it('accepts exactly 64 KiB and refuses one byte more', async () => {
      answer = (_request, response) => response.end(padded(65_536));
      expect(await read()).toMatchObject({ name: 'Agent' });
      answer = (_request, response) => response.end(padded(65_537));
      expect(await read()).toBe('too_large');
    });

    it('stops reading an endless answer and closes the connection', async () => {
      const closed = new Promise<void>((resolve) => {
        answer = (_request, response) => {
          const more = (): void => {
            while (!response.destroyed && response.write(' '.repeat(16_384)));
          };
          response.on('drain', more);
          response.on('close', resolve);
          more();
        };
      });
      expect(await read()).toBe('too_large');
      await closed;
    });
  });

  describe('the deadline', () => {
    const deadlineMs = 200;

    it('covers a name server that never answers', async () => {
      expect(await read({ deadlineMs, resolve: () => new Promise(() => {}) })).toBe('timed_out');
    });

    it('covers a server that accepts the connection and never speaks TLS', async () => {
      const silent = createTcpServer();
      await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
      const closed = new Promise((resolve) => {
        silent.on('connection', (socket) => socket.on('error', () => {}).on('close', resolve).resume());
      });
      expect(await read({ deadlineMs, port: portOf(silent) })).toBe('timed_out');
      await closed;
      await new Promise((resolve) => silent.close(resolve));
    });

    it('covers a server that never answers', async () => {
      answer = () => {};
      expect(await read({ deadlineMs })).toBe('timed_out');
    });

    it('covers an answer that trickles in, though each part comes in time', async () => {
      answer = (_request, response) => {
        const timer = setInterval(() => response.write(' '), 20);
        response.on('close', () => clearInterval(timer));
      };
      expect(await read({ deadlineMs })).toBe('timed_out');
    });
  });

  it.each<[string, () => void]>([
    [
      'before the answer',
      () => {
        answer = (request) => request.socket.destroy();
      },
    ],
    [
      'in the middle of the answer',
      () => {
        answer = (request, response) => {
          response.writeHead(200, { 'content-length': '1000' });
          response.write('{', () => request.socket.destroy());
        };
      },
    ],
  ])('says the page is unreachable when the connection breaks %s', async (_case, prepare) => {
    prepare();
    expect(await read()).toBe('unreachable');
  });

  it('says a page is unreachable when its name has no address or cannot be found', async () => {
    expect(await read({ resolve: async () => [] })).toBe('unreachable');
    expect(await read({ resolve: undefined }, ClientIdPage.create('https://pages.invalid/oauth/client.json'))).toBe('unreachable');
    expect(await read({ resolve: () => Promise.reject(new Error(`${SECRET_TEXT} ENOTFOUND`)) })).toBe('unreachable');
  });
});
