import path from 'node:path';
import {
  AuthenticationFailedError,
  RemoteAccessDeniedError,
  RemoteRepositoryNotFoundError,
  RepositoryUnreachableError,
} from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import type { HostAddressResolver } from '../../src/git/egress-allowlist.js';
import { createPushedRepoPair, createTemporaryBareRemote, pushBranch } from '../helpers/temporary-git-repo.js';
import { startGitHttpServer, type GitHttpServer } from '../helpers/git-http-server.js';
import { withArgvCapturingGit } from '../helpers/argv-capturing-git.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';
import { bitbucketCloudRepositoryLocator, createRepositoryLookup } from '../../src/git/repository-lookup.js';
import type { ProviderApiClient, ProviderApiRequest } from '../../src/webhooks/provider-api-client.js';

/** The out-of-band credential the served remote demands (its username is git-worker's fixed one). */
const USERNAME = 'x-access-token';
const TOKEN = 'remote-branch-listing-token-DO-NOT-LEAK-5e1a';

/** The loopback host the test git-HTTP server binds to; allowlisted so the egress gate admits it. */
const LOOPBACK_HOST = '127.0.0.1';

/** Answers every lookup with a public IP literal so the egress gate admits the loopback test server. */
const resolveToPublicAddress: HostAddressResolver = async () => [{ address: '93.184.216.34' }];

async function newRunner(): Promise<RealGitCommandRunner> {
  const storageRoot = await createTestTemporaryDirectory('git-worker-test-remote-branches-');
  return new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);
}

describe('listing a remote’s branches before connecting (real git, served remote)', () => {
  let server: GitHttpServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  async function serve(projectRoot: string, answerAuthenticatedWith?: number): Promise<string> {
    server = await startGitHttpServer({
      projectRoot,
      requireAuth: { username: USERNAME, password: TOKEN },
      ...(answerAuthenticatedWith === undefined ? {} : { answerAuthenticatedWith }),
    });
    return server.url;
  }

  it("lists every branch and the remote's default branch, authenticating out of band", async () => {
    const { workingTree, remoteProjectRoot } = await createPushedRepoPair();
    await pushBranch(workingTree, 'release/1.0');
    await pushBranch(workingTree, 'develop');
    const baseUrl = await serve(remoteProjectRoot);
    const runner = await newRunner();

    const { result, calls } = await withArgvCapturingGit(async (getCalls) => {
      const listed = await runner.listRemoteBranches({ remoteUrl: `${baseUrl}/repo.git`, token: TOKEN, username: USERNAME });
      return { result: listed, calls: await getCalls() };
    });

    expect(result).toEqual({
      success: true,
      value: { defaultBranch: 'main', branches: ['develop', 'main', 'release/1.0'] },
    });
    expect(server?.authorizationHeadersSeen.length).toBeGreaterThan(0);
    expect(JSON.stringify(calls)).not.toContain(TOKEN);
    const lsRemote = calls.find((argv) => argv.includes('ls-remote'));
    expect(lsRemote).toBeDefined();
    expect(lsRemote).toContain('--symref');
  });

  it('reports an empty remote as having no branches', async () => {
    const bareRemote = await createTemporaryBareRemote();
    const baseUrl = await serve(path.join(bareRemote, '..'));
    const runner = await newRunner();

    const result = await runner.listRemoteBranches({ remoteUrl: `${baseUrl}/repo.git`, token: TOKEN, username: USERNAME });

    expect(result.success).toBe(true);
    if (result.success) expect(result.value.branches).toEqual([]);
  });

  it('reports a rejected token as a plain authentication failure', async () => {
    const { remoteProjectRoot } = await createPushedRepoPair();
    const baseUrl = await serve(remoteProjectRoot);
    const runner = await newRunner();

    const result = await runner.listRemoteBranches({ remoteUrl: `${baseUrl}/repo.git`, token: 'wrong-token', username: USERNAME });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.name).toBe('AuthenticationFailedError');
  });

  it('reports a token the host refuses permission to as access denied', async () => {
    const { remoteProjectRoot } = await createPushedRepoPair();
    const baseUrl = await serve(remoteProjectRoot, 403);
    const runner = await newRunner();

    const result = await runner.listRemoteBranches({ remoteUrl: `${baseUrl}/repo.git`, token: TOKEN, username: USERNAME });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(RemoteAccessDeniedError);
      expect(result.error).toBeInstanceOf(AuthenticationFailedError);
    }
  });

  it('reports a URL with no repository behind it as not found', async () => {
    const { remoteProjectRoot } = await createPushedRepoPair();
    const baseUrl = await serve(remoteProjectRoot);
    const runner = await newRunner();

    const result = await runner.listRemoteBranches({ remoteUrl: `${baseUrl}/missing.git`, token: TOKEN, username: USERNAME });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(RemoteRepositoryNotFoundError);
      expect(result.error).toBeInstanceOf(RepositoryUnreachableError);
    }
  });
});

describe('verifying a token against a remote reports why it was refused', () => {
  let server: GitHttpServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('reports a token the host refuses permission to as access denied', async () => {
    const { remoteProjectRoot } = await createPushedRepoPair();
    server = await startGitHttpServer({
      projectRoot: remoteProjectRoot,
      requireAuth: { username: USERNAME, password: TOKEN },
      answerAuthenticatedWith: 403,
    });
    const runner = await newRunner();

    const result = await runner.checkRemoteAccess({ remoteUrl: `${server.url}/repo.git`, token: TOKEN, username: USERNAME });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RemoteAccessDeniedError);
  });

  it('reports a URL with no repository behind it as not found', async () => {
    const { remoteProjectRoot } = await createPushedRepoPair();
    server = await startGitHttpServer({ projectRoot: remoteProjectRoot, requireAuth: { username: USERNAME, password: TOKEN } });
    const runner = await newRunner();

    const result = await runner.checkRemoteAccess({ remoteUrl: `${server.url}/missing.git`, token: TOKEN, username: USERNAME });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RemoteRepositoryNotFoundError);
  });

  it('reports a token the host lets read but not push as access denied on the push probe', async () => {
    const { remoteProjectRoot } = await createPushedRepoPair();
    server = await startGitHttpServer({
      projectRoot: remoteProjectRoot,
      requireAuth: { username: USERNAME, password: TOKEN },
      refusePushWith: { status: 403, body: 'You are not allowed to push code to this project.' },
    });
    const runner = await newRunner();
    const check = { remoteUrl: `${server.url}/repo.git`, token: TOKEN, username: USERNAME };

    expect(await runner.checkRemoteAccess(check)).toEqual({ success: true, value: undefined });
    const pushProbe = await runner.checkPushAccess(check);

    expect(pushProbe.success).toBe(false);
    if (!pushProbe.success) expect(pushProbe.error).toBeInstanceOf(RemoteAccessDeniedError);
  });

  it('accepts a token that may push, without changing anything on the remote', async () => {
    const { remoteProjectRoot } = await createPushedRepoPair();
    server = await startGitHttpServer({ projectRoot: remoteProjectRoot, requireAuth: { username: USERNAME, password: TOKEN } });
    const runner = await newRunner();
    const check = { remoteUrl: `${server.url}/repo.git`, token: TOKEN, username: USERNAME };
    const before = await runner.listRemoteBranches(check);

    const { result, calls } = await withArgvCapturingGit(async (getCalls) => {
      const probed = await runner.checkPushAccess(check);
      return { result: probed, calls: await getCalls() };
    });

    expect(result).toEqual({ success: true, value: undefined });
    expect(await runner.listRemoteBranches(check)).toEqual(before);
    expect(JSON.stringify(calls)).not.toContain(TOKEN);
    expect(calls.find((argv) => argv.includes('push'))).toContain('--dry-run');
  });

  it('accepts a working token', async () => {
    const { remoteProjectRoot } = await createPushedRepoPair();
    server = await startGitHttpServer({ projectRoot: remoteProjectRoot, requireAuth: { username: USERNAME, password: TOKEN } });
    const runner = await newRunner();

    const result = await runner.checkRemoteAccess({ remoteUrl: `${server.url}/repo.git`, token: TOKEN, username: USERNAME });

    expect(result).toEqual({ success: true, value: undefined });
  });
});

/** A provider REST API that answers every repository read with `status`, recording what it was asked. */
function restApiAnswering(status: number): ProviderApiClient & { readonly asked: ProviderApiRequest[] } {
  const asked: ProviderApiRequest[] = [];
  return {
    asked,
    async send(request) {
      asked.push(request);
      return { kind: 'answered', status, body: { type: 'error', error: { message: 'Repository not found' } } };
    },
  };
}

async function runnerAsking(api: ProviderApiClient): Promise<RealGitCommandRunner> {
  const storageRoot = await createTestTemporaryDirectory('git-worker-test-repository-lookup-');
  const lookup = createRepositoryLookup([bitbucketCloudRepositoryLocator('https://api.example.test/2.0', LOOPBACK_HOST)], api);
  return new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress, undefined, 500, 10_485_760, [], undefined, undefined, lookup);
}

describe('a valid token on a repository that does not exist, on a host that answers git with 401', () => {
  let server: GitHttpServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  async function serveRefusingEveryToken(): Promise<string> {
    const { remoteProjectRoot } = await createPushedRepoPair();
    server = await startGitHttpServer({
      projectRoot: remoteProjectRoot,
      requireAuth: { username: USERNAME, password: TOKEN },
      answerAuthenticatedWith: 401,
    });
    return `${server.url}/workspace/missing.git`;
  }

  it('reports the repository as not found when the REST API accepts the token and has no such repository', async () => {
    const remoteUrl = await serveRefusingEveryToken();
    const api = restApiAnswering(404);
    const runner = await runnerAsking(api);

    const checked = await runner.checkRemoteAccess({ remoteUrl, token: TOKEN, username: USERNAME });
    const listed = await runner.listRemoteBranches({ remoteUrl, token: TOKEN, username: USERNAME });

    for (const result of [checked, listed]) {
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBeInstanceOf(RemoteRepositoryNotFoundError);
    }
    expect(api.asked[0]).toMatchObject({
      method: 'GET',
      url: 'https://api.example.test/2.0/repositories/workspace/missing',
      remoteUrl,
      token: TOKEN,
    });
  });

  it('keeps "the token was rejected" when the REST API rejects the token too', async () => {
    const remoteUrl = await serveRefusingEveryToken();
    const runner = await runnerAsking(restApiAnswering(401));

    const result = await runner.checkRemoteAccess({ remoteUrl, token: TOKEN, username: USERNAME });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(AuthenticationFailedError);
      expect(result.error).not.toBeInstanceOf(RemoteRepositoryNotFoundError);
    }
  });

  it('asks the REST API nothing when git already said why it refused', async () => {
    const { remoteProjectRoot } = await createPushedRepoPair();
    server = await startGitHttpServer({
      projectRoot: remoteProjectRoot,
      requireAuth: { username: USERNAME, password: TOKEN },
      answerAuthenticatedWith: 403,
    });
    const api = restApiAnswering(404);
    const runner = await runnerAsking(api);

    const result = await runner.checkRemoteAccess({ remoteUrl: `${server.url}/workspace/repo.git`, token: TOKEN, username: USERNAME });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RemoteAccessDeniedError);
    expect(api.asked).toHaveLength(0);
  });
});
