import { ListRemoteBranchesUseCase, ProjectId, RemoteHostPrivateAddressError } from '@asciidocollab/domain';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import type { HostAddressResolver } from '../../src/git/egress-allowlist.js';
import { configureGitCaBundle } from '../../src/git/run-git-command.js';
import { loadTrustedCertificates } from '../../src/git/pinned-https.js';
import type { InternalHostPolicy } from '../../src/git/remote-egress-guard.js';
import { createPushedLfsRepoPair, createPushedRepoPair } from '../helpers/temporary-git-repo.js';
import { startGitHttpServer, type GitHttpServer } from '../helpers/git-http-server.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';
import { createTestCertificateAuthority, type TestCertificateAuthority } from '../helpers/test-certificate-authority.js';

const TOKEN = 'internal-gitlab-token-DO-NOT-LEAK-7c2a';

/** Not in any DNS: git can reach the server under this name ONLY through the worker's address pin. */
const SERVER_HOST = 'gitlab.internal';

/** A runner whose egress allowlist and loopback exemption name only the test server. */
async function runnerFor(resolveHost: HostAddressResolver, internal: InternalHostPolicy | undefined) {
  const storageRoot = await createTestTemporaryDirectory('git-worker-test-internal-');
  const runner = new RealGitCommandRunner(
    storageRoot,
    [SERVER_HOST],
    resolveHost,
    undefined,
    500,
    10_485_760,
    [SERVER_HOST],
    undefined,
    internal,
  );
  return { runner, storageRoot };
}

/**
 * End to end through the real runner, a real `git` and git-lfs, and a fake self-managed GitLab
 * speaking HTTPS with a certificate from a private CA (`ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH`): a host the
 * administrator listed as internal is reached on its own network although it resolves to a private
 * address, and only at the address vetted for it.
 *
 * The fake server can only listen on loopback, which the internal path refuses like any other. The
 * development-only loopback exemption (refused at startup in production) stands in for the private
 * address a real server would have; every other check runs as in production.
 */
describe('an internal git server the administrator listed', () => {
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

  async function policy(): Promise<InternalHostPolicy> {
    return { hosts: [SERVER_HOST], trustedCertificates: await loadTrustedCertificates(authority.caPath) };
  }

  async function startServer(): Promise<GitHttpServer> {
    const { remoteProjectRoot } = await createPushedRepoPair();
    server = await startGitHttpServer({
      projectRoot: remoteProjectRoot,
      requireAuth: { username: 'oauth2', password: TOKEN },
      tls: { key: authority.serverKey, cert: authority.serverCertificate },
      urlHost: SERVER_HOST,
      stripPathPrefix: '/docs',
    });
    return server;
  }

  it('lists the branches through the pinned address, and keeps to it when DNS answers differently later', async () => {
    const running = await startServer();
    const answers: string[] = [];
    const rebinding: HostAddressResolver = async () => {
      const address = answers.length === 0 ? '127.0.0.1' : '169.254.169.254';
      answers.push(address);
      return [{ address }];
    };
    const { runner } = await runnerFor(rebinding, await policy());

    const result = await new ListRemoteBranchesUseCase(runner).execute({
      provider: 'gitlab',
      remoteUrl: `${running.url}/docs/repo.git`,
      token: TOKEN,
    });

    expect(result).toEqual({ success: true, value: { defaultBranch: 'main', branches: ['main'] } });
    expect(answers).toEqual(['127.0.0.1']);
    expect(running.authorizationHeadersSeen.length).toBeGreaterThan(0);
  });

  it('refuses the same host on a private network when it is not listed as internal, contacting nothing', async () => {
    const running = await startServer();
    const { runner } = await runnerFor(async () => [{ address: '10.20.30.40' }], undefined);

    const result = await new ListRemoteBranchesUseCase(runner).execute({
      provider: 'gitlab',
      remoteUrl: `${running.url}/docs/repo.git`,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RemoteHostPrivateAddressError);
    expect(running.requestPathsSeen).toEqual([]);
  });

  it('smudges a large file on import through the gateway, at the vetted address only', async () => {
    const fixture = await createPushedLfsRepoPair();
    server = await startGitHttpServer({
      projectRoot: fixture.remoteProjectRoot,
      requireAuth: { username: 'oauth2', password: TOKEN },
      tls: { key: authority.serverKey, cert: authority.serverCertificate },
      urlHost: SERVER_HOST,
      stripPathPrefix: '/docs',
      lfsObjects: fixture.lfsObjects,
    });
    const answers: string[] = [];
    const rebinding: HostAddressResolver = async () => {
      const address = answers.length === 0 ? '127.0.0.1' : '169.254.169.254';
      answers.push(address);
      return [{ address }];
    };
    const { runner, storageRoot } = await runnerFor(rebinding, await policy());
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440072');

    const result = await runner.clone({
      projectId,
      remoteUrl: `${server.url}/docs/repo.git`,
      token: TOKEN,
      username: 'oauth2',
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    const onDisk = await readFile(path.join(storageRoot, projectId.value, fixture.lfsPath));
    expect(onDisk.equals(fixture.content)).toBe(true);
    expect(server.lfsObjectsServed).toEqual([...fixture.lfsObjects.keys()]);
    expect(answers).toEqual(['127.0.0.1']);
  });
});
