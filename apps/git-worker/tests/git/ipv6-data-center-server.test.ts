import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ProjectId } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import { configureGitCaBundle } from '../../src/git/run-git-command.js';
import { createBitbucketServerProbe } from '../../src/git/bitbucket-server-probe.js';
import { createPinnedHttpsTransport, loadTrustedCertificates } from '../../src/git/pinned-https.js';
import { createPushedLfsRepoPair } from '../helpers/temporary-git-repo.js';
import { startGitHttpServer } from '../helpers/git-http-server.js';
import { createTestCertificateAuthority } from '../helpers/test-certificate-authority.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440078');
const TOKEN = 'datacenter-token-DO-NOT-LEAK-6c01';
const USERNAME = 'x-token-auth';

describe('a Data Center server named by an IPv6 literal', () => {
  afterEach(() => {
    configureGitCaBundle(null);
  });

  it('is imported, large files included, with its certificate verified at every step', async () => {
    const authority = await createTestCertificateAuthority('::1');
    configureGitCaBundle(authority.caPath);
    const fixture = await createPushedLfsRepoPair();
    const storageRoot = await createTestTemporaryDirectory('git-worker-test-ipv6-');
    const server = await startGitHttpServer({
      projectRoot: fixture.remoteProjectRoot,
      requireAuth: { username: USERNAME, password: TOKEN },
      tls: { key: authority.serverKey, cert: authority.serverCertificate },
      urlHost: '[::1]',
      listenAddress: '::1',
      stripPathPrefix: '/scm/DOCS',
      applicationProperties: {
        status: 200,
        body: JSON.stringify({ version: '9.4.2', buildNumber: '9004002', displayName: 'Bitbucket' }),
      },
      lfsObjects: fixture.lfsObjects,
    });
    try {
      const trustedCertificates = await loadTrustedCertificates(authority.caPath);
      const policy = {
        enabled: true,
        denyCidrs: [],
        probe: createBitbucketServerProbe({ transport: createPinnedHttpsTransport(trustedCertificates) }),
        trustedCertificates,
      };
      const runner = new RealGitCommandRunner(
        storageRoot, [], async (host) => [{ address: host }], undefined, 500, 10_485_760, undefined, ['::1'], policy,
      );

      const imported = await runner.clone({
        projectId: PROJECT_ID,
        remoteUrl: `${server.url}/scm/DOCS/repo.git`,
        serverUrl: server.url,
        token: TOKEN,
        username: USERNAME,
      });

      expect(imported).toMatchObject({ success: true });
      const onDisk = await readFile(path.join(storageRoot, PROJECT_ID.value, fixture.lfsPath));
      expect(onDisk.equals(fixture.content)).toBe(true);
    } finally {
      await server.close();
    }
  });
});
