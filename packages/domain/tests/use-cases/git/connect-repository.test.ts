import { ConnectRepositoryUseCase } from '../../../src/use-cases/git/connect-repository';
import { InsufficientRoleError } from '../../../src/errors/git/insufficient-role';
import { ValidationError } from '../../../src/errors/common/validation-error';
import { RepositoryUnreachableError } from '../../../src/errors/git/repository-unreachable';
import { AuthenticationFailedError } from '../../../src/errors/git/authentication-failed';
import { RemoteAccessDeniedError } from '../../../src/errors/git/remote-access-denied';
import { PushAccessDeniedError } from '../../../src/errors/git/push-access-denied';
import { RepositoryAlreadyConnectedError } from '../../../src/errors/git/repository-already-connected';
import { RemoteUrlHasCredentialsError } from '../../../src/errors/git/remote-url-has-credentials';
import { ProjectMember } from '../../../src/entities/project-member';
import { GitRepository } from '../../../src/entities/git-repository';
import { GitRepositoryId } from '../../../src/value-objects/ids/git-repository-id';
import { GitProvider } from '../../../src/value-objects/project/git-provider';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { Role } from '../../../src/value-objects/identity/role';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { InMemoryGitRepositoryRepository } from '../../ports/project/in-memory-git-repository.repository';
import { InMemoryGitCredentialStore } from '../../ports/git/in-memory-git-credential-store';
import { InMemoryGitCommandRunner } from '../../ports/git/in-memory-git-command-runner';
import { InMemoryGitOperationRepository } from '../../ports/git/in-memory-git-operation-repository';
import { GitOperationInProgressError } from '../../../src/errors/git/git-operation-in-progress';
import { GitCommandFailedError } from '../../../src/errors/git/git-command-failed';
import type { Logger } from '../../../src/ports/observability/logger';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440000');
const OWNER_ID = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const REMOTE_URL = 'https://github.com/example/repo.git';
const TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';

function makeLogger(): Logger & { warnCalls: { message: string; meta?: Record<string, unknown> }[] } {
  const warnCalls: { message: string; meta?: Record<string, unknown> }[] = [];
  return {
    warnCalls,
    warn(message: string, meta?: Record<string, unknown>) {
      warnCalls.push({ message, meta });
    },
  };
}

async function memberRepoWithRole(role: string | null): Promise<InMemoryProjectMemberRepository> {
  const repo = new InMemoryProjectMemberRepository();
  if (role) {
    await repo.addMember(new ProjectMember(PROJECT_ID, OWNER_ID, Role.create(role)));
  }
  return repo;
}

interface Harness {
  useCase: ConnectRepositoryUseCase;
  gitRepositoryRepo: InMemoryGitRepositoryRepository;
  credentialStore: InMemoryGitCredentialStore;
  commandRunner: InMemoryGitCommandRunner;
  gitOperationRepo: InMemoryGitOperationRepository;
  auditRepo: InMemoryAuditLogRepository;
  memberRepo: InMemoryProjectMemberRepository;
  logger: Logger & { warnCalls: { message: string; meta?: Record<string, unknown> }[] };
}

async function buildHarness(role: string | null = 'owner'): Promise<Harness> {
  const memberRepo = await memberRepoWithRole(role);
  const auditRepo = new InMemoryAuditLogRepository();
  const gitRepositoryRepo = new InMemoryGitRepositoryRepository();
  const credentialStore = new InMemoryGitCredentialStore();
  const commandRunner = new InMemoryGitCommandRunner();
  const gitOperationRepo = new InMemoryGitOperationRepository();
  const logger = makeLogger();

  const useCase = new ConnectRepositoryUseCase(
    gitRepositoryRepo,
    credentialStore,
    commandRunner,
    gitOperationRepo,
    memberRepo,
    auditRepo,
    logger,
  );

  return {
    useCase,
    gitRepositoryRepo,
    credentialStore,
    commandRunner,
    gitOperationRepo,
    auditRepo,
    memberRepo,
    logger,
  };
}

describe('ConnectRepositoryUseCase', () => {
  test('an OWNER connects a valid remote: the repository is created and the credential stored encrypted', async () => {
    const harness = await buildHarness('owner');

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(true);
    if (!result.success) return;

    const repository = result.value.repository;
    expect(repository.projectId).toBe(PROJECT_ID);
    expect(repository.provider.value).toBe('github');
    expect(repository.remoteUrl).toBe(REMOTE_URL);
    expect(repository.syncStatus).toBe('UP_TO_DATE');
    expect(repository.connectedByUserId).toEqual(OWNER_ID);

    const saved = await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID);
    expect(saved).not.toBeNull();
    expect(saved!.connectedByUserId).toEqual(OWNER_ID);

    // The credential store encrypts internally — never the raw token.
    const storedCredential = await harness.credentialStore.load(PROJECT_ID);
    expect(storedCredential).not.toBeNull();
    expect(storedCredential!.encryptedToken).not.toBe(TOKEN);
    expect(storedCredential!.tokenHint).toBe('7890');
  });

  test('connects under the project guard recorded as a connect, so whoever lost its answer can tell it is still at work', async () => {
    const harness = await buildHarness('owner');
    const seenWhileConnecting: boolean[] = [];
    const attach = harness.commandRunner.attachToRemote.bind(harness.commandRunner);
    harness.commandRunner.attachToRemote = async (...attached) => {
      seenWhileConnecting.push(await harness.gitOperationRepo.isGuardedByWorkerFor(PROJECT_ID, 'CONNECT'));
      return attach(...attached);
    };

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(true);
    expect(seenWhileConnecting).toEqual([true]);
    expect(await harness.gitOperationRepo.isGuardedByWorkerFor(PROJECT_ID, 'CONNECT')).toBe(false);
  });

  test('an OWNER connecting authenticates against the remote before storing anything', async () => {
    const harness = await buildHarness('owner');

    await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(harness.commandRunner.remoteAccessCalls).toHaveLength(1);
    expect(harness.commandRunner.remoteAccessCalls[0]).toEqual({
      remoteUrl: REMOTE_URL,
      token: TOKEN,
      username: 'x-access-token',
    });
  });

  test('a Bitbucket Data Center remote on a self-hosted server with a port and context path connects, authenticating as the given account', async () => {
    const harness = await buildHarness('owner');
    const remoteUrl = 'https://bitbucket.example.com:8443/bitbucket/scm/PROJ/repo.git';

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'bitbucket-datacenter',
      remoteUrl,
      token: TOKEN,
      accountUsername: '  jsmith ',
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.repository.provider.value).toBe('bitbucket-datacenter');
    const serverUrl = 'https://bitbucket.example.com:8443/bitbucket';
    expect(harness.commandRunner.remoteAccessCalls).toEqual([{ remoteUrl, token: TOKEN, username: 'jsmith', serverUrl }]);
    const stored = await harness.credentialStore.load(PROJECT_ID);
    expect(stored!.accountUsername).toBe('jsmith');
    expect(stored!.serverUrl).toBe(serverUrl);
    const audited = await harness.auditRepo.findByProjectId(PROJECT_ID);
    const connected = audited.find(
      (entry) => entry.action === 'git.repository_connected',
    );
    expect(connected?.metadata).toEqual(expect.objectContaining({ serverUrl }));
  });

  test.each([
    ['a repository URL with no /scm/ segment', 'https://bitbucket.example.com/projects/PROJ/repos/repo'],
    ['a plain-HTTP repository URL', 'http://bitbucket.example.com/scm/PROJ/repo.git'],
  ])('a Bitbucket Data Center connection with %s is refused before the remote is contacted', async (_label, remoteUrl) => {
    const harness = await buildHarness('owner');

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'bitbucket-datacenter',
      remoteUrl,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(harness.commandRunner.remoteAccessCalls).toHaveLength(0);
    expect(await harness.credentialStore.load(PROJECT_ID)).toBeNull();
  });

  test('a Bitbucket Data Center project/repository token with no account username authenticates as x-token-auth', async () => {
    const harness = await buildHarness('owner');
    const remoteUrl = 'https://bitbucket.example.com/scm/PROJ/repo.git';

    await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'bitbucket-datacenter',
      remoteUrl,
      token: TOKEN,
    });

    expect(harness.commandRunner.remoteAccessCalls).toEqual([
      { remoteUrl, token: TOKEN, username: 'x-token-auth', serverUrl: 'https://bitbucket.example.com' },
    ]);
    expect((await harness.credentialStore.load(PROJECT_ID))!.accountUsername).toBeNull();
  });

  test('Bitbucket Cloud authenticates as x-token-auth and stores no account username even when one is sent', async () => {
    const harness = await buildHarness('owner');
    const remoteUrl = 'https://bitbucket.org/workspace/repo.git';

    await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'bitbucket',
      remoteUrl,
      token: TOKEN,
      accountUsername: 'jsmith',
    });

    expect(harness.commandRunner.remoteAccessCalls).toEqual([{ remoteUrl, token: TOKEN, username: 'x-token-auth' }]);
    expect((await harness.credentialStore.load(PROJECT_ID))!.accountUsername).toBeNull();
    expect((await harness.credentialStore.load(PROJECT_ID))!.serverUrl).toBeNull();
  });

  test('an account username git could not present is refused before the remote is contacted', async () => {
    const harness = await buildHarness('owner');

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'bitbucket-datacenter',
      remoteUrl: 'https://bitbucket.example.com/scm/PROJ/repo.git',
      token: TOKEN,
      accountUsername: 'js\nmith',
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(harness.commandRunner.remoteAccessCalls).toHaveLength(0);
    expect(await harness.credentialStore.load(PROJECT_ID)).toBeNull();
  });

  test('connecting gives the project a working tree on the chosen branch of the remote, so status can be read at once', async () => {
    const harness = await buildHarness('owner');

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
      branch: 'docs',
    });

    expect(result.success).toBe(true);
    expect(harness.commandRunner.attachToRemoteCalls).toEqual([
      { projectId: PROJECT_ID, input: { remoteUrl: REMOTE_URL, token: TOKEN, username: 'x-access-token', branch: 'docs' } },
    ]);
    const stored = await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID);
    expect(stored?.currentBranch).toBe('docs');
  });

  test("with no branch chosen the working tree tracks the remote's own default, and the link records the branch attached", async () => {
    const harness = await buildHarness('owner');

    await harness.useCase.execute({ actorId: OWNER_ID, projectId: PROJECT_ID, provider: 'github', remoteUrl: REMOTE_URL, token: TOKEN });

    expect(harness.commandRunner.attachToRemoteCalls[0]?.input).toEqual({ remoteUrl: REMOTE_URL, token: TOKEN, username: 'x-access-token' });
    const stored = await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID);
    expect(stored?.currentBranch).toBe('main');
  });

  test('a Bitbucket Data Center working tree is attached through the server derived from the repository URL', async () => {
    const harness = await buildHarness('owner');
    const remoteUrl = 'https://bitbucket.example.com/ctx/scm/PROJ/repo.git';

    await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'bitbucket-datacenter',
      remoteUrl,
      token: TOKEN,
    });

    expect(harness.commandRunner.attachToRemoteCalls[0]?.input).toEqual({
      remoteUrl,
      token: TOKEN,
      username: 'x-token-auth',
      serverUrl: 'https://bitbucket.example.com/ctx',
    });
  });

  test('a working tree that cannot be attached fails the connect, and nothing is stored', async () => {
    const harness = await buildHarness('owner');
    harness.commandRunner.seedAttachToRemoteFailure(PROJECT_ID, new GitCommandFailedError('fetch failed'));

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(GitCommandFailedError);
    expect(await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID)).toBeNull();
    expect(await harness.credentialStore.load(PROJECT_ID)).toBeNull();
  });

  test('a refused remote check never attaches a working tree', async () => {
    const harness = await buildHarness('owner');
    harness.commandRunner.seedRemoteAccessFailure(REMOTE_URL, new AuthenticationFailedError());

    await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(harness.commandRunner.attachToRemoteCalls).toHaveLength(0);
  });

  test('a non-OWNER (editor) is denied with InsufficientRoleError and nothing is created or stored', async () => {
    const harness = await buildHarness('editor');

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toBeInstanceOf(InsufficientRoleError);

    expect(await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID)).toBeNull();
    expect(await harness.credentialStore.load(PROJECT_ID)).toBeNull();
    expect(harness.commandRunner.remoteAccessCalls).toHaveLength(0);

    const entries = await harness.auditRepo.findByProjectId(PROJECT_ID);
    expect(entries.some((entry) => entry.action === 'authz.denied')).toBe(true);
  });

  test('a non-OWNER (viewer) is denied with InsufficientRoleError', async () => {
    const harness = await buildHarness('viewer');

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(InsufficientRoleError);
  });

  test('a non-member is denied with InsufficientRoleError', async () => {
    const harness = await buildHarness(null);

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(InsufficientRoleError);
  });

  test('an invalid provider is rejected with ValidationError before any remote check runs', async () => {
    const harness = await buildHarness('owner');

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'not-a-real-provider',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(harness.commandRunner.remoteAccessCalls).toHaveLength(0);
  });

  test.each([
    ['a malformed remote URL', { remoteUrl: 'not a url; rm -rf /' }],
    ['a plain HTTP remote URL', { remoteUrl: 'http://gitlab.example.com/acme/handbook.git' }],
    ['something that is no branch name', { remoteUrl: 'https://github.com/acme/handbook.git', branch: 'main:other' }],
  ])('%s is rejected with ValidationError before any remote check runs', async (_label, sent) => {
    const harness = await buildHarness('owner');

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      ...sent,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(harness.commandRunner.remoteAccessCalls).toHaveLength(0);
  });

  test('a remote URL carrying a user name and token is refused before any remote check, without repeating it', async () => {
    const harness = await buildHarness('owner');

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: 'https://octocat:ghp_inTheUrl@github.com/acme/handbook.git',
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(RemoteUrlHasCredentialsError);
      expect(result.error.message).not.toContain('ghp_inTheUrl');
    }
    expect(harness.commandRunner.remoteAccessCalls).toHaveLength(0);
    expect(await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID)).toBeNull();
  });

  test('a project that already has a repository link is refused with RepositoryAlreadyConnectedError', async () => {
    const harness = await buildHarness('owner');
    await harness.gitRepositoryRepo.save(
      new GitRepository(
        GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099'),
        PROJECT_ID,
        GitProvider.create('gitlab'),
        'https://gitlab.com/existing/repo.git',
        PROJECT_ID.value,
      ),
    );

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryAlreadyConnectedError);
    expect(harness.commandRunner.remoteAccessCalls).toHaveLength(0);
    expect(await harness.credentialStore.load(PROJECT_ID)).toBeNull();
  });

  test('a connect that waited for another one to finish is refused, leaving that connection and its token alone', async () => {
    const harness = await buildHarness('owner');
    const other = new GitRepository(
      GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440098'),
      PROJECT_ID,
      GitProvider.create('gitlab'),
      'https://gitlab.com/other/repo.git',
      PROJECT_ID.value,
    );
    const otherToken = 'token-of-the-first-connection-0001';
    // The other connect holds the project's guard while this one is checked, and finishes before
    // this one gets the guard.
    const { gitOperationRepo, credentialStore, gitRepositoryRepo } = harness;
    const withGuard = gitOperationRepo.withGuard.bind(gitOperationRepo);
    gitOperationRepo.withGuard = async (projectId, action, options) => {
      await credentialStore.save(PROJECT_ID, { token: otherToken, provider: GitProvider.create('gitlab'), createdByUserId: OWNER_ID });
      await gitRepositoryRepo.save(other);
      return withGuard(projectId, action, options);
    };

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryAlreadyConnectedError);
    expect(harness.commandRunner.attachToRemoteCalls).toHaveLength(0);
    const repository = await gitRepositoryRepo.findByProjectId(PROJECT_ID);
    expect(repository?.remoteUrl).toBe('https://gitlab.com/other/repo.git');
    const credential = await credentialStore.load(PROJECT_ID);
    expect(credential?.tokenHint).toBe('0001');
  });

  test('a remote that cannot be reached surfaces RepositoryUnreachableError, and nothing is stored', async () => {
    const harness = await buildHarness('owner');
    harness.commandRunner.seedRemoteAccessFailure(REMOTE_URL, new RepositoryUnreachableError());

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryUnreachableError);
    expect(await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID)).toBeNull();
    expect(await harness.credentialStore.load(PROJECT_ID)).toBeNull();
  });

  test('a rejected token surfaces AuthenticationFailedError, and nothing is stored', async () => {
    const harness = await buildHarness('owner');
    harness.commandRunner.seedRemoteAccessFailure(REMOTE_URL, new AuthenticationFailedError());

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(AuthenticationFailedError);
    expect(await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID)).toBeNull();
    expect(await harness.credentialStore.load(PROJECT_ID)).toBeNull();
  });

  test('a token that may read but not push surfaces PushAccessDeniedError, and nothing is stored or attached', async () => {
    const harness = await buildHarness('owner');
    harness.commandRunner.seedPushAccessFailure(REMOTE_URL, new RemoteAccessDeniedError());

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(PushAccessDeniedError);
    expect(harness.commandRunner.attachToRemoteCalls).toHaveLength(0);
    expect(await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID)).toBeNull();
    expect(await harness.credentialStore.load(PROJECT_ID)).toBeNull();
  });

  test('a push probe that gives no answer does not stand in the way of a connection', async () => {
    const harness = await buildHarness('owner');
    harness.commandRunner.seedPushAccessFailure(REMOTE_URL, new RepositoryUnreachableError());

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(true);
    expect(harness.commandRunner.pushAccessCalls).toHaveLength(1);
  });

  test('records a successful connection in the audit trail', async () => {
    const harness = await buildHarness('owner');

    await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    const entries = await harness.auditRepo.findByProjectId(PROJECT_ID);
    expect(entries.some((entry) => entry.action === 'git.repository_connected')).toBe(true);
  });

  test('when the repository link fails to save after the credential was stored, the credential is rolled back and the original error propagates', async () => {
    const harness = await buildHarness('owner');
    const linkSaveError = new Error('database constraint violation');
    harness.gitRepositoryRepo.save = async () => {
      throw linkSaveError;
    };

    await expect(
      harness.useCase.execute({
        actorId: OWNER_ID,
        projectId: PROJECT_ID,
        provider: 'github',
        remoteUrl: REMOTE_URL,
        token: TOKEN,
      }),
    ).rejects.toBe(linkSaveError);

    // No orphaned credential material: the just-saved credential was rolled back.
    expect(await harness.credentialStore.load(PROJECT_ID)).toBeNull();
    expect(await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID)).toBeNull();
  });

  test('a rollback-delete failure is swallowed and logged without the token, and the original save error still propagates', async () => {
    const harness = await buildHarness('owner');
    const linkSaveError = new Error('database constraint violation');
    harness.gitRepositoryRepo.save = async () => {
      throw linkSaveError;
    };
    harness.credentialStore.delete = async () => {
      throw new Error('credential store unavailable');
    };

    await expect(
      harness.useCase.execute({
        actorId: OWNER_ID,
        projectId: PROJECT_ID,
        provider: 'github',
        remoteUrl: REMOTE_URL,
        token: TOKEN,
      }),
    ).rejects.toBe(linkSaveError);

    for (const call of harness.logger.warnCalls) {
      expect(call.message).not.toContain(TOKEN);
      expect(JSON.stringify(call.meta ?? {})).not.toContain(TOKEN);
    }
  });

  test('the token never appears in anything logged, nor in any audit entry, on either a denied or a failed connect', async () => {
    const denied = await buildHarness('editor');
    await denied.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });
    for (const call of denied.logger.warnCalls) {
      expect(call.message).not.toContain(TOKEN);
      expect(JSON.stringify(call.meta ?? {})).not.toContain(TOKEN);
    }
    for (const entry of await denied.auditRepo.findByProjectId(PROJECT_ID)) {
      expect(JSON.stringify(entry.metadata)).not.toContain(TOKEN);
    }

    const failed = await buildHarness('owner');
    failed.commandRunner.seedRemoteAccessFailure(REMOTE_URL, new AuthenticationFailedError());
    await failed.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });
    for (const call of failed.logger.warnCalls) {
      expect(call.message).not.toContain(TOKEN);
      expect(JSON.stringify(call.meta ?? {})).not.toContain(TOKEN);
    }
    for (const entry of await failed.auditRepo.findByProjectId(PROJECT_ID)) {
      expect(JSON.stringify(entry.metadata)).not.toContain(TOKEN);
    }
  });

  test('another operation already running for the project refuses with GitOperationInProgressError and stores nothing', async () => {
    const harness = await buildHarness('owner');
    await harness.gitOperationRepo.enqueue({
      projectId: PROJECT_ID,
      kind: 'PULL',
      triggeredByUserId: OWNER_ID,
    });

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(GitOperationInProgressError);
    expect(await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID)).toBeNull();
    expect(await harness.credentialStore.load(PROJECT_ID)).toBeNull();
  });
});
