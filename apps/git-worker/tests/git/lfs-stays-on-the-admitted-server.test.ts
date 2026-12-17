import http, { type Server } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ProjectId } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import { configureGitCaBundle } from '../../src/git/run-git-command.js';
import { createBitbucketServerProbe } from '../../src/git/bitbucket-server-probe.js';
import { createPinnedHttpsTransport, loadTrustedCertificates } from '../../src/git/pinned-https.js';
import { createPushedLfsRepoPair, type PushedLfsRepoPair } from '../helpers/temporary-git-repo.js';
import { startGitHttpServer, type GitHttpServer, type GitHttpServerOptions } from '../helpers/git-http-server.js';
import { createTestCertificateAuthority, type TestCertificateAuthority } from '../helpers/test-certificate-authority.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';
import { withArgvCapturingGit } from '../helpers/argv-capturing-git.js';
import { COMMIT_AUTHOR } from '../helpers/commit-author.js';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440077');
const TOKEN = 'datacenter-token-DO-NOT-LEAK-91bc';
const USERNAME = 'x-token-auth';
const SERVER_HOST = 'bitbucket.test';
const NEW_CONTENT = Buffer.from(`a redrawn diagram ${'\u0000þ'.repeat(48)}\n`, 'latin1');

/** A service of the worker's own host: it listens on loopback only and records whoever calls it. */
interface LoopbackService {
  readonly url: string;
  readonly requests: string[];
  readonly server: Server;
}

async function startLoopbackService(): Promise<LoopbackService> {
  const requests: string[] = [];
  const server = http.createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    response.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return { url: `http://127.0.0.1:${port}`, requests, server };
}

/**
 * A user-named Data Center server writes its own LFS answers, so they may name any address. Whatever
 * they name, large files travel to and from the admitted server only (real git, real git-lfs).
 */
describe('large files on a user-named Data Center server', () => {
  let authority: TestCertificateAuthority;
  let service: LoopbackService;
  let fixture: PushedLfsRepoPair;
  let storageRoot: string;
  const servers: GitHttpServer[] = [];

  beforeAll(async () => {
    authority = await createTestCertificateAuthority(SERVER_HOST);
    configureGitCaBundle(authority.caPath);
  });

  afterAll(() => {
    configureGitCaBundle(null);
  });

  beforeEach(async () => {
    service = await startLoopbackService();
    fixture = await createPushedLfsRepoPair();
    storageRoot = await createTestTemporaryDirectory('git-worker-test-lfs-admitted-');
  });

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
    await new Promise((resolve) => service.server.close(resolve));
  });

  async function startServer(behaviour: Partial<GitHttpServerOptions> = {}): Promise<GitHttpServer> {
    const server = await startGitHttpServer({
      projectRoot: fixture.remoteProjectRoot,
      requireAuth: { username: USERNAME, password: TOKEN },
      tls: { key: authority.serverKey, cert: authority.serverCertificate },
      urlHost: SERVER_HOST,
      stripPathPrefix: '/scm/DOCS',
      applicationProperties: { status: 200, body: JSON.stringify({ version: '9.4.2', buildNumber: '9004002', displayName: 'Bitbucket' }) },
      lfsObjects: fixture.lfsObjects,
      ...behaviour,
    });
    servers.push(server);
    return server;
  }

  async function createRunner(): Promise<RealGitCommandRunner> {
    const trustedCertificates = await loadTrustedCertificates(authority.caPath);
    const policy = {
      enabled: true,
      denyCidrs: [],
      probe: createBitbucketServerProbe({ transport: createPinnedHttpsTransport(trustedCertificates) }),
      trustedCertificates,
    };
    return new RealGitCommandRunner(
      storageRoot, [], async () => [{ address: '127.0.0.1' }], undefined, 500, 10_485_760, undefined, [SERVER_HOST], policy,
    );
  }

  function remoteOn(server: GitHttpServer) {
    return { remoteUrl: `${server.url}/scm/DOCS/repo.git`, serverUrl: server.url, token: TOKEN, username: USERNAME };
  }

  async function importFrom(server: GitHttpServer) {
    const runner = await createRunner();
    return runner.clone({ projectId: PROJECT_ID, ...remoteOn(server) });
  }

  /** Imports from an honest server, commits a new large file, and pushes it to `server`. */
  async function pushNewLargeFileTo(server: GitHttpServer) {
    const imported = await importFrom(await startServer());
    expect(imported.success).toBe(true);
    const runner = await createRunner();
    await writeFile(path.join(storageRoot, PROJECT_ID.value, fixture.lfsPath), NEW_CONTENT);
    await runner.stage(PROJECT_ID, [fixture.lfsPath]);
    const committed = await runner.commit(PROJECT_ID, { message: 'Redraw the diagram', author: COMMIT_AUTHOR, flush: [] });
    expect(committed.success).toBe(true);
    return runner.push(PROJECT_ID, { ...remoteOn(server), branch: 'main' });
  }

  describe('a download', () => {
    it('is refused when the server names an address on the worker’s own loopback', async () => {
      const server = await startServer({ lfsActions: { transferBase: service.url } });

      const imported = await importFrom(server);

      expect(imported.success).toBe(false);
      expect(service.requests).toEqual([]);
    });

    it('is refused when the batch request itself is redirected', async () => {
      const server = await startServer({ redirectLfsBatchTo: `${service.url}/batch` });

      const imported = await importFrom(server);

      expect(imported.success).toBe(false);
      expect(service.requests).toEqual([]);
    });

    it('keeps the gateway’s secret address off every command line', async () => {
      const server = await startServer();

      const calls = await withArgvCapturingGit(async (getCalls) => {
        const imported = await importFrom(server);
        expect(imported.success).toBe(true);
        return getCalls();
      });

      expect(calls.some((call) => call.includes('lfs'))).toBe(true);
      expect(calls.flat().filter((argument) => /http:\/\/127\.0\.0\.1:\d+\//.test(argument))).toEqual([]);
    });

    it('carries the authorization the server handed out for the transfer', async () => {
      const server = await startServer({ lfsTransferAuthorization: 'JWT a-transfer-of-its-own' });

      const imported = await importFrom(server);

      expect(imported.success).toBe(true);
      const onDisk = await readFile(path.join(storageRoot, PROJECT_ID.value, fixture.lfsPath));
      expect(onDisk.equals(fixture.content)).toBe(true);
    });
  });

  describe('an upload', () => {
    it('reaches the admitted server', async () => {
      const server = await startServer({ lfsActions: {} });

      const pushed = await pushNewLargeFileTo(server);

      expect(pushed.success).toBe(true);
      expect(server.lfsObjectsReceived).toEqual([createHash('sha256').update(NEW_CONTENT).digest('hex')]);
    });

    it('is refused when the server names an address on the worker’s own loopback', async () => {
      const server = await startServer({ lfsActions: { transferBase: service.url } });

      const pushed = await pushNewLargeFileTo(server);

      expect(pushed.success).toBe(false);
      expect(service.requests).toEqual([]);
    });

    it('is refused when the server wants it confirmed at such an address', async () => {
      const server = await startServer({ lfsActions: { verifyUrl: `${service.url}/verify` } });

      const pushed = await pushNewLargeFileTo(server);

      expect(pushed.success).toBe(false);
      expect(service.requests).toEqual([]);
    });
  });
});
