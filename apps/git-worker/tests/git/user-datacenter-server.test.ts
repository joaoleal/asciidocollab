import {
  AuthenticationFailedError,
  ListRemoteBranchesUseCase,
  NotBitbucketDataCenterServerError,
  RemoteAddressNotPermittedError,
  UserDataCenterServersDisabledError,
} from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import type { HostAddressResolver } from '../../src/git/egress-allowlist.js';
import { configureGitCaBundle } from '../../src/git/run-git-command.js';
import { createBitbucketServerProbe } from '../../src/git/bitbucket-server-probe.js';
import { createPinnedHttpsTransport, loadTrustedCertificates } from '../../src/git/pinned-https.js';
import type { UserDataCenterServerPolicy } from '../../src/git/remote-egress-guard.js';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ProjectId } from '@asciidocollab/domain';
import { createPushedLfsRepoPair, createPushedRepoPair } from '../helpers/temporary-git-repo.js';
import { startGitHttpServer, type GitHttpServer } from '../helpers/git-http-server.js';
import { withArgvCapturingGit } from '../helpers/argv-capturing-git.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';
import { createTestCertificateAuthority, type TestCertificateAuthority } from '../helpers/test-certificate-authority.js';

const TOKEN = 'datacenter-token-DO-NOT-LEAK-5d1e';

/** Not in any DNS: git can reach the server under this name ONLY through the worker's address pin. */
const SERVER_HOST = 'bitbucket.test';

const BITBUCKET_PROPERTIES = JSON.stringify({
  version: '9.4.2',
  buildNumber: '9004002',
  buildDate: '1712345678901',
  displayName: 'Bitbucket',
});

const BITBUCKET_ANSWER = { status: 200, body: BITBUCKET_PROPERTIES };

/**
 * End to end through the domain use case, the real runner, a real `git`, and a fake Bitbucket Data
 * Center server speaking HTTPS with a certificate from a private CA: a connection's own server is
 * reached although it is on no allowlist, only after it proves to be Bitbucket, and never at
 * loopback or a link-local (metadata) address.
 *
 * The fake server can only listen on loopback, which the exemption refuses. The development-only
 * loopback exemption (`devLoopbackRemoteHosts`, refused at startup in production) stands in for the
 * private address a real server would have; every other check runs exactly as in production.
 */
describe('a user-named Bitbucket Data Center server', () => {
  let authority: TestCertificateAuthority;
  let server: GitHttpServer | undefined;

  beforeAll(async () => {
    authority = await createTestCertificateAuthority(SERVER_HOST);
    configureGitCaBundle(authority.caPath);
  });

  afterAll(() => {
    configureGitCaBundle(null);
  });

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  async function startServer(
    requiredUsername: string,
    applicationProperties: { status: number; body: string } = BITBUCKET_ANSWER,
  ): Promise<GitHttpServer> {
    const { remoteProjectRoot } = await createPushedRepoPair();
    server = await startGitHttpServer({
      projectRoot: remoteProjectRoot,
      requireAuth: { username: requiredUsername, password: TOKEN },
      tls: { key: authority.serverKey, cert: authority.serverCertificate },
      urlHost: SERVER_HOST,
      stripPathPrefix: '/scm/DOCS',
      applicationProperties,
    });
    return server;
  }

  interface RunnerOptions {
    readonly resolveHost?: HostAddressResolver;
    readonly loopbackExempt?: boolean;
    readonly enabled?: boolean;
  }

  async function listBranches(running: GitHttpServer, accountUsername: string | undefined, options: RunnerOptions = {}) {
    const policy: UserDataCenterServerPolicy = {
      enabled: options.enabled ?? true,
      denyCidrs: [],
      probe: createBitbucketServerProbe({
        transport: createPinnedHttpsTransport(await loadTrustedCertificates(authority.caPath)),
      }),
      trustedCertificates: await loadTrustedCertificates(authority.caPath),
    };
    const storageRoot = await createTestTemporaryDirectory('git-worker-test-datacenter-');
    const runner = new RealGitCommandRunner(
      storageRoot,
      [],
      options.resolveHost ?? (async () => [{ address: '127.0.0.1' }]),
      undefined,
      500,
      10_485_760,
      undefined,
      options.loopbackExempt === false ? [] : [SERVER_HOST],
      policy,
    );
    return new ListRemoteBranchesUseCase(runner).execute({
      provider: 'bitbucket-datacenter',
      remoteUrl: `${running.url}/scm/DOCS/repo.git`,
      token: TOKEN,
      ...(accountUsername === undefined ? {} : { accountUsername }),
    });
  }

  it('is reached without being allowlisted, after an unauthenticated probe proves it is Bitbucket', async () => {
    const running = await startServer('x-token-auth');

    const result = await listBranches(running, undefined);

    expect(result).toEqual({ success: true, value: { defaultBranch: 'main', branches: ['main'] } });
    expect(running.requestPathsSeen[0]).toBe('/rest/api/1.0/application-properties');
    expect(running.probeCarriedAuthorization()).toBe(false);
  });

  it('presents a personal token with its owner username', async () => {
    const running = await startServer('jsmith');

    const result = await listBranches(running, 'jsmith');

    expect(result.success).toBe(true);
    expect(running.authorizationHeadersSeen).toContain(`Basic ${Buffer.from(`jsmith:${TOKEN}`).toString('base64')}`);
  });

  it('reports a personal token sent without its owner username as a failed authentication', async () => {
    const running = await startServer('jsmith');

    const result = await listBranches(running, undefined);

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(AuthenticationFailedError);
  });

  it('never puts the token or the account username on git argv', async () => {
    const running = await startServer('jsmith');

    const { result, calls } = await withArgvCapturingGit(async (getCalls) => {
      const listed = await listBranches(running, 'jsmith');
      return { result: listed, calls: await getCalls() };
    });

    expect(result.success).toBe(true);
    expect(calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(calls)).not.toContain(TOKEN);
    expect(JSON.stringify(calls)).not.toContain('jsmith');
  });

  it('keeps using the vetted address when DNS answers differently afterwards (no rebinding)', async () => {
    const running = await startServer('x-token-auth');
    const answers: string[] = [];
    const rebinding: HostAddressResolver = async () => {
      const address = answers.length === 0 ? '127.0.0.1' : '169.254.169.254';
      answers.push(address);
      return [{ address }];
    };

    const result = await listBranches(running, undefined, { resolveHost: rebinding });

    expect(result.success).toBe(true);
    expect(answers).toEqual(['127.0.0.1']);
    expect(running.authorizationHeadersSeen.length).toBeGreaterThan(0);
  });

  it.each([
    ['an HTML page', { status: 200, body: '<html>Jenkins</html>' }],
    ['a JSON answer from another product', { status: 200, body: JSON.stringify({ version: '2.4', displayName: 'Jira' }) }],
    ['a 404', { status: 404, body: '{}' }],
  ])('refuses a server that answers the probe with %s, and sends it no git request', async (_label, answer) => {
    const running = await startServer('x-token-auth', answer);

    const result = await listBranches(running, undefined);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(NotBitbucketDataCenterServerError);
      expect(result.error.message).not.toContain('Jenkins');
    }
    expect(running.requestPathsSeen).toEqual(['/rest/api/1.0/application-properties']);
    expect(running.authorizationHeadersSeen).toEqual([]);
  });

  it('refuses a server that resolves to loopback, contacting nothing', async () => {
    const running = await startServer('x-token-auth');

    const result = await listBranches(running, undefined, { loopbackExempt: false });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RemoteAddressNotPermittedError);
    expect(running.requestPathsSeen).toEqual([]);
  });

  it.each(['169.254.169.254', '::ffff:169.254.169.254', 'fe80::1'])(
    'refuses a server that resolves to the link-local (metadata) address %s, contacting nothing',
    async (address) => {
      const running = await startServer('x-token-auth');

      const result = await listBranches(running, undefined, { resolveHost: async () => [{ address }] });

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBeInstanceOf(RemoteAddressNotPermittedError);
      expect(running.requestPathsSeen).toEqual([]);
    },
  );

  it('is refused as disabled by the administrator when the switch is off and the host is not allowlisted', async () => {
    const running = await startServer('x-token-auth');

    const result = await listBranches(running, undefined, { enabled: false });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(UserDataCenterServersDisabledError);
    expect(running.requestPathsSeen).toEqual([]);
  });
});

/**
 * Large File Storage through a user-named Data Center server. git-lfs is a separate program with
 * its own resolver that ignores git's `http.curloptResolve` pin; the server's name resolves nowhere,
 * so an LFS transfer can only reach it through the worker's pinned CONNECT proxy — a transfer that
 * resolved the name itself would fail (and, against a real server, could be steered elsewhere by a
 * second DNS answer).
 */
describe('Large File Storage on a user-named Bitbucket Data Center server', () => {
  let authority: TestCertificateAuthority;
  let server: GitHttpServer | undefined;

  beforeAll(async () => {
    authority = await createTestCertificateAuthority(SERVER_HOST);
    configureGitCaBundle(authority.caPath);
  });

  afterAll(() => {
    configureGitCaBundle(null);
  });

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('smudges the tracked file on import, at the vetted address only, even when DNS answers differently later', async () => {
    const fixture = await createPushedLfsRepoPair();
    server = await startGitHttpServer({
      projectRoot: fixture.remoteProjectRoot,
      requireAuth: { username: 'x-token-auth', password: TOKEN },
      tls: { key: authority.serverKey, cert: authority.serverCertificate },
      urlHost: SERVER_HOST,
      stripPathPrefix: '/scm/DOCS',
      applicationProperties: BITBUCKET_ANSWER,
      lfsObjects: fixture.lfsObjects,
    });
    const answers: string[] = [];
    const rebinding: HostAddressResolver = async () => {
      const address = answers.length === 0 ? '127.0.0.1' : '169.254.169.254';
      answers.push(address);
      return [{ address }];
    };
    const policy: UserDataCenterServerPolicy = {
      enabled: true,
      denyCidrs: [],
      probe: createBitbucketServerProbe({
        transport: createPinnedHttpsTransport(await loadTrustedCertificates(authority.caPath)),
      }),
      trustedCertificates: await loadTrustedCertificates(authority.caPath),
    };
    const storageRoot = await createTestTemporaryDirectory('git-worker-test-datacenter-lfs-');
    const runner = new RealGitCommandRunner(storageRoot, [], rebinding, undefined, 500, 10_485_760, undefined, [SERVER_HOST], policy);
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440071');

    const result = await runner.clone({
      projectId,
      remoteUrl: `${server.url}/scm/DOCS/repo.git`,
      serverUrl: server.url,
      token: TOKEN,
      username: 'x-token-auth',
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    const imported = result.value.entries.find((entry) => entry.path === fixture.lfsPath);
    expect(imported?.content.equals(fixture.content)).toBe(true);
    const onDisk = await readFile(path.join(storageRoot, projectId.value, fixture.lfsPath));
    expect(onDisk.equals(fixture.content)).toBe(true);
    expect(server.lfsObjectsServed).toEqual([...fixture.lfsObjects.keys()]);
    expect(answers).toEqual(['127.0.0.1']);
  });
});
