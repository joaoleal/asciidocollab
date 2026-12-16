import { ListRemoteBranchesUseCase } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import type { HostAddressResolver } from '../../src/git/egress-allowlist.js';
import { createPushedRepoPair } from '../helpers/temporary-git-repo.js';
import { startGitHttpServer, type GitHttpServer } from '../helpers/git-http-server.js';
import { withArgvCapturingGit } from '../helpers/argv-capturing-git.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';

const TOKEN = 'provider-username-token-DO-NOT-LEAK-71c4';

/** The loopback host the test git-HTTP server binds to; allowlisted so the egress gate admits it. */
const LOOPBACK_HOST = '127.0.0.1';

/** Answers every lookup with a public IP literal so the egress gate admits the loopback test server. */
const resolveToPublicAddress: HostAddressResolver = async () => [{ address: '93.184.216.34' }];

/**
 * End to end through the domain use case, the real runner, the `GIT_ASKPASS` helper and a real
 * `git` process, against a served remote that — like a real host — accepts the token ONLY with one
 * username. Proves the per-provider username actually reaches git's Basic-auth challenge, rather than
 * only that a fake runner was handed the right string. Bitbucket Data Center — HTTPS only, behind its
 * own server's exemption — is covered the same way in `user-datacenter-server.test.ts`.
 */
describe('per-provider credential username (real git, served remote demanding one username)', () => {
  let server: GitHttpServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  async function listBranches(
    requiredUsername: string,
    request: { provider: string; accountUsername?: string },
  ): Promise<Awaited<ReturnType<ListRemoteBranchesUseCase['execute']>>> {
    const { remoteProjectRoot } = await createPushedRepoPair();
    server = await startGitHttpServer({
      projectRoot: remoteProjectRoot,
      requireAuth: { username: requiredUsername, password: TOKEN },
    });
    const storageRoot = await createTestTemporaryDirectory('git-worker-test-provider-username-');
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);
    return new ListRemoteBranchesUseCase(runner).execute({
      ...request,
      remoteUrl: `${server.url}/repo.git`,
      token: TOKEN,
    });
  }

  it.each([
    ['github', 'x-access-token'],
    ['gitlab', 'oauth2'],
    ['bitbucket', 'x-token-auth'],
  ])('a %s token is accepted by a remote that only admits the username %s', async (provider, requiredUsername) => {
    const result = await listBranches(requiredUsername, { provider });

    expect(result).toEqual({ success: true, value: { defaultBranch: 'main', branches: ['main'] } });
  });

  it('a Bitbucket Cloud token never borrows an account username, even when one is supplied', async () => {
    const result = await listBranches('x-token-auth', { provider: 'bitbucket', accountUsername: 'jsmith' });

    expect(result.success).toBe(true);
  });

  it('neither the token nor a supplied account username ever rides git argv', async () => {
    const { result, calls } = await withArgvCapturingGit(async (getCalls) => {
      const listed = await listBranches('x-token-auth', { provider: 'bitbucket', accountUsername: 'jsmith' });
      return { result: listed, calls: await getCalls() };
    });

    expect(result.success).toBe(true);
    expect(calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(calls)).not.toContain(TOKEN);
    expect(JSON.stringify(calls)).not.toContain('jsmith');
  });
});
