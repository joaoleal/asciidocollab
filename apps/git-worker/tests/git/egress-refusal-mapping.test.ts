import {
  ProjectId,
  RemoteHostNotAllowedError,
  RemoteHostPrivateAddressError,
  RemoteRequiresHttpsError,
  RemoteUrlHasCredentialsError,
  RepositoryUnreachableError,
  type DomainError,
  type Result,
} from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import type { HostAddressResolver } from '../../src/git/egress-allowlist.js';
import { withArgvCapturingGit } from '../helpers/argv-capturing-git.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';
import { COMMIT_AUTHOR } from '../helpers/commit-author.js';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440301');
const DISALLOWED_REMOTE = 'https://git.internal.example/team/notes.git';
const ALLOWED_REMOTE = 'https://git.example.com/team/notes.git';

const privateResolver: HostAddressResolver = async () => [{ address: '10.0.0.5' }];
const failingResolver: HostAddressResolver = async () => {
  throw new Error('ENOTFOUND');
};

/** Every network-facing runner method, each aimed at `remoteUrl`. */
const NETWORK_CALLS: ReadonlyArray<
  [string, (runner: RealGitCommandRunner, remoteUrl: string) => Promise<Result<unknown, DomainError>>]
> = [
  ['checkRemoteAccess', (runner, remoteUrl) => runner.checkRemoteAccess({ remoteUrl, token: 'x', username: 'x-access-token' })],
  ['listRemoteBranches', (runner, remoteUrl) => runner.listRemoteBranches({ remoteUrl, token: 'x', username: 'x-access-token' })],
  ['clone', (runner, remoteUrl) => runner.clone({ projectId: PROJECT_ID, remoteUrl, token: 'x', username: 'x-access-token' })],
  ['push', (runner, remoteUrl) => runner.push(PROJECT_ID, { remoteUrl, token: 'x', username: 'x-access-token', branch: 'main' })],
  ['initializeAndPublish', (runner, remoteUrl) => runner.initializeAndPublish(PROJECT_ID, { author: COMMIT_AUTHOR, remoteUrl, token: 'x', username: 'x-access-token' })],
  ['fetch', (runner, remoteUrl) => runner.fetch(PROJECT_ID, { remoteUrl, token: 'x', username: 'x-access-token', branch: 'main' })],
  ['previewPull', (runner, remoteUrl) => runner.previewPull(PROJECT_ID, { remoteUrl, token: 'x', username: 'x-access-token', branch: 'main' })],
];

async function runAgainst(
  runner: RealGitCommandRunner,
  call: (runner: RealGitCommandRunner, remoteUrl: string) => Promise<Result<unknown, DomainError>>,
  remoteUrl: string,
): Promise<{ error: DomainError; gitCalls: unknown[] }> {
  const capture = await withArgvCapturingGit(async (getCalls) => {
    const result = await call(runner, remoteUrl);
    return { result, calls: await getCalls() };
  });
  if (capture.result.success) throw new Error('expected the egress check to refuse the remote');
  return { error: capture.result.error, gitCalls: capture.calls };
}

async function newStorageRoot(): Promise<string> {
  return createTestTemporaryDirectory('git-worker-test-egress-refusal-');
}

describe('egress refusals surface as their own typed error, distinct from an unreachable remote', () => {
  it.each(NETWORK_CALLS)('%s says that a plain http address is the reason', async (_name, call) => {
    const runner = new RealGitCommandRunner(await newStorageRoot(), ['git.example.com']);

    const { error, gitCalls } = await runAgainst(runner, call, ALLOWED_REMOTE.replace('https:', 'http:'));

    expect(error).toBeInstanceOf(RemoteRequiresHttpsError);
    expect(gitCalls).toEqual([]);
  });

  it.each(NETWORK_CALLS)('%s never hands git a stored remote that carries a user name and token', async (_name, call) => {
    const runner = new RealGitCommandRunner(await newStorageRoot(), ['git.example.com']);

    const { error, gitCalls } = await runAgainst(runner, call, ALLOWED_REMOTE.replace('https://', 'https://octocat:ghp_inTheUrl@'));

    expect(error).toBeInstanceOf(RemoteUrlHasCredentialsError);
    expect(error.message).not.toContain('ghp_inTheUrl');
    expect(gitCalls).toEqual([]);
  });

  it.each(NETWORK_CALLS)('%s refuses a host missing from the allowlist as not allowed', async (_name, call) => {
    const runner = new RealGitCommandRunner(await newStorageRoot(), ['github.com']);

    const { error, gitCalls } = await runAgainst(runner, call, DISALLOWED_REMOTE);

    expect(error).toBeInstanceOf(RemoteHostNotAllowedError);
    expect(error.name).toBe('RemoteHostNotAllowedError');
    expect(gitCalls).toEqual([]);
  });

  it.each(NETWORK_CALLS)(
    '%s refuses an allowlisted host that resolves to a private address as one needing the internal listing',
    async (_name, call) => {
      const runner = new RealGitCommandRunner(await newStorageRoot(), ['git.example.com'], privateResolver);

      const { error, gitCalls } = await runAgainst(runner, call, ALLOWED_REMOTE);

      expect(error).toBeInstanceOf(RemoteHostPrivateAddressError);
      expect(error).toBeInstanceOf(RemoteHostNotAllowedError);
      expect(gitCalls).toEqual([]);
    },
  );

  it.each(NETWORK_CALLS)(
    '%s still reports an allowlisted host that cannot be resolved as plainly unreachable',
    async (_name, call) => {
      const runner = new RealGitCommandRunner(await newStorageRoot(), ['git.example.com'], failingResolver);

      const { error } = await runAgainst(runner, call, ALLOWED_REMOTE);

      expect(error).toBeInstanceOf(RepositoryUnreachableError);
      expect(error).not.toBeInstanceOf(RemoteHostNotAllowedError);
      expect(error.name).toBe('RepositoryUnreachableError');
    },
  );

  it('never puts the resolved private address in the refusal', async () => {
    const runner = new RealGitCommandRunner(await newStorageRoot(), ['git.example.com'], privateResolver);

    const { error } = await runAgainst(runner, (r, remoteUrl) => r.checkRemoteAccess({ remoteUrl, token: 'x', username: 'x-access-token' }), ALLOWED_REMOTE);

    expect(error.message).not.toContain('10.0.0.5');
    expect(JSON.stringify(error)).not.toContain('10.0.0.5');
  });
});
