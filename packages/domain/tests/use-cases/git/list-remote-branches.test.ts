import { ListRemoteBranchesUseCase, type ListRemoteBranchesInput } from '../../../src/use-cases/git/list-remote-branches';
import { ValidationError } from '../../../src/errors/common/validation-error';
import { RemoteUrlHasCredentialsError } from '../../../src/errors/git/remote-url-has-credentials';
import { AuthenticationFailedError } from '../../../src/errors/git/authentication-failed';
import { InMemoryGitCommandRunner } from '../../ports/git/in-memory-git-command-runner';

const REMOTE_URL = 'https://github.com/example/repo.git';
const TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';

describe('ListRemoteBranchesUseCase', () => {
  it("reports the remote's branches and default branch, authenticated with the given token", async () => {
    const runner = new InMemoryGitCommandRunner();
    runner.seedRemoteBranches(REMOTE_URL, { defaultBranch: 'main', branches: ['develop', 'main'] });
    const useCase = new ListRemoteBranchesUseCase(runner);

    const result = await useCase.execute({ provider: 'github', remoteUrl: REMOTE_URL, token: TOKEN });

    expect(result).toEqual({ success: true, value: { defaultBranch: 'main', branches: ['develop', 'main'] } });
    expect(runner.remoteBranchListCalls).toEqual([{ remoteUrl: REMOTE_URL, token: TOKEN, username: 'x-access-token' }]);
  });

  it('reports an empty remote as no branches rather than a failure', async () => {
    const useCase = new ListRemoteBranchesUseCase(new InMemoryGitCommandRunner());

    const result = await useCase.execute({ provider: 'github', remoteUrl: REMOTE_URL, token: TOKEN });

    expect(result).toEqual({ success: true, value: { defaultBranch: null, branches: [] } });
  });

  it('passes a remote refusal through unchanged', async () => {
    const runner = new InMemoryGitCommandRunner();
    const failure = new AuthenticationFailedError();
    runner.seedRemoteAccessFailure(REMOTE_URL, failure);
    const useCase = new ListRemoteBranchesUseCase(runner);

    const result = await useCase.execute({ provider: 'github', remoteUrl: REMOTE_URL, token: TOKEN });

    expect(result).toEqual({ success: false, error: failure });
  });

  it.each([
    ['a non-git scheme', 'ftp://example.com/repo.git'],
    ['shell metacharacters', 'https://example.com/repo.git;rm -rf /'],
    ['whitespace', 'https://example.com/my repo.git'],
    ['an option-looking value', '--upload-pack=touch /tmp/x'],
  ])('refuses a remote URL with %s without contacting the remote', async (_label, remoteUrl) => {
    const runner = new InMemoryGitCommandRunner();
    const useCase = new ListRemoteBranchesUseCase(runner);

    const result = await useCase.execute({ provider: 'github', remoteUrl, token: TOKEN });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(runner.remoteBranchListCalls).toHaveLength(0);
  });

  it('refuses a remote URL carrying a user name and token without contacting the remote', async () => {
    const runner = new InMemoryGitCommandRunner();
    const useCase = new ListRemoteBranchesUseCase(runner);

    const result = await useCase.execute({ provider: 'github', remoteUrl: 'https://octocat:ghp_inTheUrl@github.com/o/r.git', token: TOKEN });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RemoteUrlHasCredentialsError);
    expect(runner.remoteBranchListCalls).toHaveLength(0);
  });

  it('refuses an empty token without contacting the remote', async () => {
    const runner = new InMemoryGitCommandRunner();
    const useCase = new ListRemoteBranchesUseCase(runner);

    const result = await useCase.execute({ provider: 'github', remoteUrl: REMOTE_URL, token: '' });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(runner.remoteBranchListCalls).toHaveLength(0);
  });

  it('probes a Bitbucket Data Center remote with the account username a personal token belongs to', async () => {
    const remoteUrl = 'https://bitbucket.example.com:7990/bitbucket/scm/PROJ/repo.git';
    const runner = new InMemoryGitCommandRunner();
    runner.seedRemoteBranches(remoteUrl, { defaultBranch: 'main', branches: ['main'] });
    const useCase = new ListRemoteBranchesUseCase(runner);

    const result = await useCase.execute({
      provider: 'bitbucket-datacenter',
      remoteUrl,
      token: TOKEN,
      accountUsername: ' jsmith ',
    });

    expect(result.success).toBe(true);
    expect(runner.remoteBranchListCalls).toEqual([
      { remoteUrl, token: TOKEN, username: 'jsmith', serverUrl: 'https://bitbucket.example.com:7990/bitbucket' },
    ]);
  });

  it('probes Bitbucket Cloud with its documented token username, ignoring any account username', async () => {
    const remoteUrl = 'https://bitbucket.org/workspace/repo.git';
    const runner = new InMemoryGitCommandRunner();
    const useCase = new ListRemoteBranchesUseCase(runner);

    await useCase.execute({ provider: 'bitbucket', remoteUrl, token: TOKEN, accountUsername: 'jsmith' });

    expect(runner.remoteBranchListCalls).toEqual([{ remoteUrl, token: TOKEN, username: 'x-token-auth' }]);
  });

  it.each([
    ['an unknown provider', { provider: 'gitea' }],
    ['an account username with a line break', { provider: 'bitbucket-datacenter', accountUsername: 'a\nb' }],
    ['a Data Center remote that is not an /scm/ clone URL', { provider: 'bitbucket-datacenter', remoteUrl: 'https://bb.corp/projects/P/repos/r' }],
  ])('refuses %s without contacting the remote', async (_label, overrides) => {
    const runner = new InMemoryGitCommandRunner();
    const useCase = new ListRemoteBranchesUseCase(runner);

    const input: ListRemoteBranchesInput = { provider: 'github', remoteUrl: REMOTE_URL, token: TOKEN };
    const result = await useCase.execute({ ...input, ...overrides });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(runner.remoteBranchListCalls).toHaveLength(0);
  });
});
