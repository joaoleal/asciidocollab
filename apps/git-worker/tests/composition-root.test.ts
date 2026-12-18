import { randomUUID } from 'crypto';
import {
  AuthenticationFailedError,
  GitProvider,
  GitRepository,
  GitRepositoryId,
  InsufficientRoleError,
  ProjectId,
  ProjectMember,
  RepositoryAlreadyConnectedError,
  RepositoryUnreachableError,
  RemoteAccessDeniedError,
  RepositoryNotConnectedError,
  ValidationError,
  Role,
  UserId,
} from '@asciidocollab/domain';
import type { User, UserRepository } from '@asciidocollab/domain';
import { DatabasePasswordMissingError } from '@asciidocollab/infrastructure';
import { startScramOnlyPostgres } from '@asciidocollab/testing';
import {
  compositionRoot,
  createConnectOpFunction,
  createListRemoteBranchesOpFunction,
  createPreviewPullOpFunction,
  createReattachOpFunction,
  createRotateCredentialOpFunction,
} from '../src/composition-root.js';
import { FakePushCredentialSource } from './helpers/fake-push-credential-source.js';
import { InMemoryGitRepositoryRepository } from './helpers/in-memory-git-repository-repository.js';
import { InMemoryGitCredentialStore } from './helpers/in-memory-git-credential-store.js';
import { InMemoryGitCommandRunner } from './helpers/in-memory-git-command-runner.js';
import { InMemoryGitOperationRepository } from './helpers/in-memory-git-operation-repository.js';
import { InMemoryProjectMemberRepository } from './helpers/in-memory-project-member-repository.js';
import { InMemoryAuditLogRepository } from './helpers/in-memory-audit-log-repository.js';
import { InMemoryWorkerPresence } from './helpers/in-memory-worker-presence.js';

/**
 * How many TCP sockets the process holds open once the ones already closing are gone. A refused
 * connection releases its socket a tick after the refusal, so counting at once also counts sockets
 * that are on their way out; a socket that is really left open is still there 50 ms later.
 */
async function openTcpSockets(): Promise<number> {
  await new Promise((resolve) => setTimeout(resolve, 50));
  return process.getActiveResourcesInfo().filter((resource) => resource === 'TCPSocketWrap').length;
}

describe('git-worker composition root', () => {
  // Without a database URL the worker would connect to whatever Postgres listens on this machine's
  // default port, as the OS user with no password. A server that asks for a SCRAM password makes the
  // pg driver fail inside the handshake and keep that socket open past `$disconnect()`, which held
  // the jest worker open after the run. Nothing listens on port 1, so the connection is refused.
  const previousDatabaseUrl = process.env.ASCIIDOCOLLAB_DATABASE_URL;
  const previousKey = process.env.ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY;
  beforeAll(() => {
    process.env.ASCIIDOCOLLAB_DATABASE_URL = 'postgresql://git-worker-test:unused@127.0.0.1:1/git_worker_test';
    process.env.ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString('base64');
  });
  afterAll(() => {
    if (previousDatabaseUrl === undefined) delete process.env.ASCIIDOCOLLAB_DATABASE_URL;
    else process.env.ASCIIDOCOLLAB_DATABASE_URL = previousDatabaseUrl;
    if (previousKey === undefined) delete process.env.ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY;
    else process.env.ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY = previousKey;
  });

  it('refuses to start without a credential encryption key, before it touches the database', async () => {
    process.env.ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY = '';
    try {
      await expect(compositionRoot()).rejects.toThrow(/ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY is not set/);
    } finally {
      process.env.ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString('base64');
    }
  });

  it('refuses to start with an internal host the allowlist does not name', async () => {
    process.env.ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS = 'gitlab.internal';
    try {
      await expect(compositionRoot()).rejects.toThrow(/ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS lists gitlab\.internal/);
    } finally {
      delete process.env.ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS;
    }
  });

  it('constructs, starts, and cleanly shuts down without throwing', async () => {
    const workerPresence = new InMemoryWorkerPresence();
    const app = await compositionRoot({ workerPresence });

    expect(app.isRunning()).toBe(false);

    await app.start();
    expect(app.isRunning()).toBe(true);
    expect(workerPresence.records.has('git-worker')).toBe(true);

    await app.shutdown();
    expect(app.isRunning()).toBe(false);
    expect(workerPresence.records.has('git-worker')).toBe(false);
  });

  it('refuses to start while another process runs under its worker identity', async () => {
    const workerPresence = new InMemoryWorkerPresence();
    workerPresence.records.set('git-worker', { instanceId: 'the-other-process', heartbeatAt: new Date() });
    // The other process renews it while this one looks.
    workerPresence.onRead = () => workerPresence.renewAsOther('git-worker', 'the-other-process');
    process.env.ASCIIDOCOLLAB_GIT_WORKER_HEARTBEAT_INTERVAL_MS = '10';
    try {
      const app = await compositionRoot({ workerPresence });

      await expect(app.start()).rejects.toThrow('Another git worker is running as "git-worker"');
      expect(app.isRunning()).toBe(false);
      await app.shutdown();
    } finally {
      delete process.env.ASCIIDOCOLLAB_GIT_WORKER_HEARTBEAT_INTERVAL_MS;
    }
  });

  it('claims nothing and leaves no socket open when it can not reach the database to take its identity', async () => {
    const socketsBefore = await openTcpSockets();
    const app = await compositionRoot();

    await expect(app.start()).rejects.toThrow("Can't reach database server");
    expect(app.isRunning()).toBe(false);
    await app.shutdown();

    expect(await openTcpSockets()).toBe(socketsBefore);
  });

  it('refuses to start when the database asks for a password the URL does not give', async () => {
    const socketsBefore = await openTcpSockets();
    const postgres = await startScramOnlyPostgres();
    const previousPassword = process.env.PGPASSWORD;
    delete process.env.PGPASSWORD;
    process.env.ASCIIDOCOLLAB_DATABASE_URL = postgres.url;
    try {
      await expect(compositionRoot()).rejects.toBeInstanceOf(DatabasePasswordMissingError);
    } finally {
      process.env.ASCIIDOCOLLAB_DATABASE_URL = 'postgresql://git-worker-test:unused@127.0.0.1:1/git_worker_test';
      if (previousPassword !== undefined) process.env.PGPASSWORD = previousPassword;
      await postgres.close();
    }
    // The stand-in has hung up on the refused client, so nothing of the attempt is left open.
    expect(await openTcpSockets()).toBe(socketsBefore);
  });

  it('leaves no socket open once it has shut down', async () => {
    const socketsBefore = await openTcpSockets();
    const app = await compositionRoot({ workerPresence: new InMemoryWorkerPresence() });

    await app.start();
    await app.shutdown();

    expect(await openTcpSockets()).toBe(socketsBefore);
  });
});

describe('createConnectOpFunction', () => {
  const PROJECT_ID = ProjectId.create('990e8400-e29b-41d4-a716-446655440030');
  const OWNER_ID = UserId.create('990e8400-e29b-41d4-a716-446655440031');
  const REMOTE_URL = 'https://github.com/example/handbook.git';
  const TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';

  async function buildHarness(role: string | null = 'owner') {
    const gitRepositoryRepository = new InMemoryGitRepositoryRepository();
    const gitCredentialStore = new InMemoryGitCredentialStore();
    const gitCommandRunner = new InMemoryGitCommandRunner();
    const gitOperationRepository = new InMemoryGitOperationRepository();
    const projectMemberRepository = new InMemoryProjectMemberRepository();
    const auditLogRepository = new InMemoryAuditLogRepository();
    const warnings: Array<{ message: string; meta?: Record<string, unknown> }> = [];
    const logger = { warn: (message: string, meta?: Record<string, unknown>) => warnings.push({ message, meta }) };

    if (role) {
      await projectMemberRepository.addMember(new ProjectMember(PROJECT_ID, OWNER_ID, Role.create(role)));
    }

    const connect = createConnectOpFunction({
      gitRepositoryRepository,
      gitCredentialStore,
      gitCommandRunner,
      gitOperationRepository,
      projectMemberRepository,
      auditLogRepository,
      logger,
    });

    return {
      connect,
      gitRepositoryRepository,
      gitCredentialStore,
      gitCommandRunner,
      auditLogRepository,
      warnings,
    };
  }

  it('runs the use case and returns the serialized repository for a well-formed request', async () => {
    const harness = await buildHarness('owner');

    const result = await harness.connect({
      projectId: PROJECT_ID.value,
      actorId: OWNER_ID.value,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    // What crosses the wire is the JSON text, so the check reads that text back rather than cloning.
    const wire = JSON.stringify(result.value);
    const roundTripped = JSON.parse(wire);
    expect(roundTripped.repository).toEqual({
      id: expect.any(String),
      projectId: PROJECT_ID.value,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      currentBranch: 'main',
      defaultBranch: null,
      syncStatus: 'UP_TO_DATE',
      lastSyncAt: null,
      connectedByUserId: OWNER_ID.value,
      createdAt: expect.any(String),
    });
    expect(JSON.stringify(roundTripped)).not.toContain('_value');
    expect(JSON.stringify(roundTripped)).not.toContain(TOKEN);

    expect(harness.gitCommandRunner.remoteAccessCalls).toEqual([
      { remoteUrl: REMOTE_URL, token: TOKEN, username: 'x-access-token' },
    ]);
    const savedCredential = await harness.gitCredentialStore.load(PROJECT_ID);
    expect(savedCredential?.encryptedToken).not.toBe(TOKEN);

    expect(harness.warnings.every((entry) => JSON.stringify(entry) !== TOKEN)).toBe(true);
  });

  it('stores what a guided connection is renewed with next to its token', async () => {
    const harness = await buildHarness('owner');
    const tokenExpiresAt = new Date('2026-03-01T14:00:00.000Z');

    const result = await harness.connect({
      projectId: PROJECT_ID.value,
      actorId: OWNER_ID.value,
      provider: 'gitlab',
      remoteUrl: 'https://gitlab.com/example/handbook.git',
      token: TOKEN,
      refreshToken: 'the-refresh-token',
      tokenExpiresAt,
    });

    expect(result.success).toBe(true);
    expect(harness.gitCredentialStore.saveCalls.map(({ credential }) => credential)).toEqual([
      expect.objectContaining({ token: TOKEN, refreshToken: 'the-refresh-token', expiresAt: tokenExpiresAt }),
    ]);
  });

  it('connects a Bitbucket Data Center remote as the given account and stores that username with the token', async () => {
    const harness = await buildHarness('owner');
    const remoteUrl = 'https://bitbucket.example.com:7990/bitbucket/scm/DOCS/handbook.git';

    const result = await harness.connect({
      projectId: PROJECT_ID.value,
      actorId: OWNER_ID.value,
      provider: 'bitbucket-datacenter',
      remoteUrl,
      token: TOKEN,
      accountUsername: 'jsmith',
    });

    expect(result.success).toBe(true);
    if (result.success) expect(result.value.repository.provider).toBe('bitbucket-datacenter');
    expect(harness.gitCommandRunner.remoteAccessCalls).toEqual([
      { remoteUrl, token: TOKEN, username: 'jsmith', serverUrl: 'https://bitbucket.example.com:7990/bitbucket' },
    ]);
    const savedCredential = await harness.gitCredentialStore.load(PROJECT_ID);
    expect(savedCredential?.accountUsername).toBe('jsmith');
    expect(savedCredential?.serverUrl).toBe('https://bitbucket.example.com:7990/bitbucket');
    expect(harness.warnings.some((entry) => JSON.stringify(entry).includes('jsmith'))).toBe(false);
  });

  it('passes an omitted branch through as undefined, defaulting to main', async () => {
    const harness = await buildHarness('owner');

    const result = await harness.connect({
      projectId: PROJECT_ID.value,
      actorId: OWNER_ID.value,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(true);
    if (result.success) expect(result.value.repository.currentBranch).toBe('main');
  });

  it('passes a requested branch through', async () => {
    const harness = await buildHarness('owner');

    const result = await harness.connect({
      projectId: PROJECT_ID.value,
      actorId: OWNER_ID.value,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
      branch: 'develop',
    });

    expect(result.success).toBe(true);
    if (result.success) expect(result.value.repository.currentBranch).toBe('develop');
  });

  it('reports RepositoryUnreachableError as a typed failure', async () => {
    const harness = await buildHarness('owner');
    harness.gitCommandRunner.seedRemoteAccessFailure(REMOTE_URL, new RepositoryUnreachableError());

    const result = await harness.connect({
      projectId: PROJECT_ID.value,
      actorId: OWNER_ID.value,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryUnreachableError);
    expect(await harness.gitRepositoryRepository.findByProjectId(PROJECT_ID)).toBeNull();
  });

  it('reports AuthenticationFailedError as a typed failure', async () => {
    const harness = await buildHarness('owner');
    harness.gitCommandRunner.seedRemoteAccessFailure(REMOTE_URL, new AuthenticationFailedError());

    const result = await harness.connect({
      projectId: PROJECT_ID.value,
      actorId: OWNER_ID.value,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(AuthenticationFailedError);
  });

  it('reports RepositoryAlreadyConnectedError when the project already has a repository link', async () => {
    const harness = await buildHarness('owner');
    await harness.gitRepositoryRepository.save(
      new GitRepository(
        GitRepositoryId.create(randomUUID()),
        PROJECT_ID,
        GitProvider.create('gitlab'),
        'https://gitlab.com/existing/repo.git',
        PROJECT_ID.value,
      ),
    );

    const result = await harness.connect({
      projectId: PROJECT_ID.value,
      actorId: OWNER_ID.value,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryAlreadyConnectedError);
  });

  it('reports InsufficientRoleError for a non-owner, without calling the remote', async () => {
    const harness = await buildHarness('editor');

    const result = await harness.connect({
      projectId: PROJECT_ID.value,
      actorId: OWNER_ID.value,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(InsufficientRoleError);
    expect(harness.gitCommandRunner.remoteAccessCalls).toHaveLength(0);
  });
});

describe('createListRemoteBranchesOpFunction', () => {
  const REMOTE_URL = 'https://github.com/example/handbook.git';
  const TOKEN = 'ghp_listlistlistlistlistlistlistlist0000';

  it("answers the remote's branches and default branch for a typed URL and token", async () => {
    const gitCommandRunner = new InMemoryGitCommandRunner();
    gitCommandRunner.seedRemoteBranches(REMOTE_URL, { defaultBranch: 'main', branches: ['develop', 'main'] });
    const listRemoteBranches = createListRemoteBranchesOpFunction({ gitCommandRunner });

    const result = await listRemoteBranches({ provider: 'github', remoteUrl: REMOTE_URL, token: TOKEN });

    expect(result).toEqual({ success: true, value: { defaultBranch: 'main', branches: ['develop', 'main'] } });
    expect(gitCommandRunner.remoteBranchListCalls).toEqual([{ remoteUrl: REMOTE_URL, token: TOKEN, username: 'x-access-token' }]);
  });

  it('probes a Bitbucket Data Center remote as the account a personal token belongs to', async () => {
    const remoteUrl = 'https://bitbucket.example.com/scm/PROJ/handbook.git';
    const gitCommandRunner = new InMemoryGitCommandRunner();
    const listRemoteBranches = createListRemoteBranchesOpFunction({ gitCommandRunner });

    await listRemoteBranches({
      provider: 'bitbucket-datacenter',
      remoteUrl,
      token: TOKEN,
      accountUsername: 'jsmith',
    });

    expect(gitCommandRunner.remoteBranchListCalls).toEqual([
      { remoteUrl, token: TOKEN, username: 'jsmith', serverUrl: 'https://bitbucket.example.com' },
    ]);
  });

  it('passes a remote refusal through as the use case returned it', async () => {
    const gitCommandRunner = new InMemoryGitCommandRunner();
    gitCommandRunner.seedRemoteAccessFailure(REMOTE_URL, new RemoteAccessDeniedError());
    const listRemoteBranches = createListRemoteBranchesOpFunction({ gitCommandRunner });

    const result = await listRemoteBranches({ provider: 'github', remoteUrl: REMOTE_URL, token: TOKEN });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.name).toBe('RemoteAccessDeniedError');
  });

  it('refuses a malformed remote URL without contacting the remote', async () => {
    const gitCommandRunner = new InMemoryGitCommandRunner();
    const listRemoteBranches = createListRemoteBranchesOpFunction({ gitCommandRunner });

    const result = await listRemoteBranches({ provider: 'github', remoteUrl: 'ftp://example.com/x.git', token: TOKEN });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(gitCommandRunner.remoteBranchListCalls).toEqual([]);
  });
});

describe('createRotateCredentialOpFunction', () => {
  const PROJECT_ID = ProjectId.create('990e8400-e29b-41d4-a716-446655440040');
  const OWNER_ID = UserId.create('990e8400-e29b-41d4-a716-446655440041');
  const REMOTE_URL = 'https://github.com/example/rotated.git';
  const NEW_TOKEN = 'ghp_rotatedrotatedrotatedrotated4321';

  async function buildHarness(options: { connected?: boolean; provider?: string } = {}) {
    const gitRepositoryRepository = new InMemoryGitRepositoryRepository();
    const gitCredentialStore = new InMemoryGitCredentialStore();
    const gitCommandRunner = new InMemoryGitCommandRunner();
    const projectMemberRepository = new InMemoryProjectMemberRepository();
    const auditLogRepository = new InMemoryAuditLogRepository();
    await projectMemberRepository.addMember(new ProjectMember(PROJECT_ID, OWNER_ID, Role.create('owner')));
    if (options.connected ?? true) {
      await gitRepositoryRepository.save(
        new GitRepository(
          GitRepositoryId.create(randomUUID()),
          PROJECT_ID,
          GitProvider.create(options.provider ?? 'github'),
          REMOTE_URL,
          PROJECT_ID.value,
        ),
      );
    }
    const rotateCredential = createRotateCredentialOpFunction({
      gitRepositoryRepository,
      gitCredentialStore,
      gitCommandRunner,
      projectMemberRepository,
      auditLogRepository,
    });
    return { rotateCredential, gitCredentialStore, gitCommandRunner };
  }

  it('verifies the new token against the connected remote, stores it, and answers its hint', async () => {
    const { rotateCredential, gitCredentialStore, gitCommandRunner } = await buildHarness();

    const result = await rotateCredential({ projectId: PROJECT_ID.value, actorId: OWNER_ID.value, token: NEW_TOKEN });

    expect(result.success).toBe(true);
    if (result.success) expect(JSON.stringify(result.value)).not.toContain(NEW_TOKEN);
    expect(gitCommandRunner.remoteAccessCalls).toEqual([{ remoteUrl: REMOTE_URL, token: NEW_TOKEN, username: 'x-access-token' }]);
    expect(await gitCredentialStore.load(PROJECT_ID)).not.toBeNull();
  });

  it('rotates a Bitbucket Data Center credential to a personal token, verifying and storing its account username', async () => {
    const { rotateCredential, gitCredentialStore, gitCommandRunner } = await buildHarness({
      provider: 'bitbucket-datacenter',
    });

    const result = await rotateCredential({
      projectId: PROJECT_ID.value,
      actorId: OWNER_ID.value,
      token: NEW_TOKEN,
      accountUsername: 'jsmith',
    });

    expect(result.success).toBe(true);
    expect(gitCommandRunner.remoteAccessCalls).toEqual([{ remoteUrl: REMOTE_URL, token: NEW_TOKEN, username: 'jsmith' }]);
    const stored = await gitCredentialStore.load(PROJECT_ID);
    expect(stored?.accountUsername).toBe('jsmith');
  });

  it('stores nothing when the remote rejects the new token', async () => {
    const { rotateCredential, gitCredentialStore, gitCommandRunner } = await buildHarness();
    gitCommandRunner.seedRemoteAccessFailure(REMOTE_URL, new AuthenticationFailedError());

    const result = await rotateCredential({ projectId: PROJECT_ID.value, actorId: OWNER_ID.value, token: NEW_TOKEN });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(AuthenticationFailedError);
    expect(await gitCredentialStore.load(PROJECT_ID)).toBeNull();
  });

  it('refuses a project with no connected repository', async () => {
    const { rotateCredential } = await buildHarness({ connected: false });

    const result = await rotateCredential({ projectId: PROJECT_ID.value, actorId: OWNER_ID.value, token: NEW_TOKEN });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryNotConnectedError);
  });
});

describe('createReattachOpFunction', () => {
  const PROJECT_ID = ProjectId.create('990e8400-e29b-41d4-a716-446655440050');
  const EDITOR_ID = UserId.create('990e8400-e29b-41d4-a716-446655440051');
  const REMOTE_URL = 'https://github.com/example/reattached.git';
  const TOKEN = 'ghp_storedstoredstoredstoredstored77';

  async function buildHarness(options: { credential?: boolean } = {}) {
    const gitRepositoryRepository = new InMemoryGitRepositoryRepository();
    const gitCredentialStore = new FakePushCredentialSource();
    const gitCommandRunner = new InMemoryGitCommandRunner();
    const projectMemberRepository = new InMemoryProjectMemberRepository();
    await projectMemberRepository.addMember(new ProjectMember(PROJECT_ID, EDITOR_ID, Role.create('editor')));
    await gitRepositoryRepository.save(
      new GitRepository(GitRepositoryId.create(randomUUID()), PROJECT_ID, GitProvider.create('github'), REMOTE_URL, PROJECT_ID.value),
    );
    if (options.credential ?? true) gitCredentialStore.seed(PROJECT_ID, TOKEN);
    gitCommandRunner.seedMissingWorkingTree(PROJECT_ID);
    const reattach = createReattachOpFunction({
      gitRepositoryRepository,
      gitCredentialStore,
      gitCommandRunner,
      gitOperationRepository: new InMemoryGitOperationRepository(),
      projectMemberRepository,
      auditLogRepository: new InMemoryAuditLogRepository(),
    });
    return { reattach, gitCommandRunner };
  }

  it('re-attaches a missing working tree with the stored credential, never answering the token', async () => {
    const { reattach, gitCommandRunner } = await buildHarness();

    const result = await reattach({ projectId: PROJECT_ID.value, actorId: EDITOR_ID.value });

    expect(result).toEqual({ success: true, value: { reattached: true, branch: 'main' } });
    expect(gitCommandRunner.attachToRemoteCalls.map((call) => call.input)).toEqual([
      { remoteUrl: REMOTE_URL, token: TOKEN, username: 'x-access-token', branch: 'main' },
    ]);
  });

  it('refuses a project whose credential is gone, as not connected', async () => {
    const { reattach, gitCommandRunner } = await buildHarness({ credential: false });

    const result = await reattach({ projectId: PROJECT_ID.value, actorId: EDITOR_ID.value });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryNotConnectedError);
    expect(gitCommandRunner.attachToRemoteCalls).toEqual([]);
  });
});

/** A user directory with nobody in it — a pull preview with no incoming commits never looks anyone up. */
class EmptyUserRepository implements UserRepository {
  async findById(): Promise<User | null> {
    return null;
  }

  async findByEmail(): Promise<User | null> {
    return null;
  }

  async save(): Promise<void> {}

  async saveChanges(): Promise<boolean> {
    return false;
  }

  async hasAny(): Promise<boolean> {
    return false;
  }

  async search(): Promise<User[]> {
    return [];
  }

  async findAll(): Promise<User[]> {
    return [];
  }

  async delete(): Promise<void> {}

  async countAdmins(): Promise<number> {
    return 0;
  }
}

describe('createPreviewPullOpFunction', () => {
  const PROJECT_ID = ProjectId.create('990e8400-e29b-41d4-a716-446655440050');
  const EDITOR_ID = UserId.create('990e8400-e29b-41d4-a716-446655440051');
  const REMOTE_URL = 'https://bitbucket.example.com/scm/DOCS/handbook.git';
  const TOKEN = 'bbdc-previewpreviewpreview1234';

  async function buildHarness(accountUsername?: string, serverUrl?: string) {
    const gitRepositoryRepository = new InMemoryGitRepositoryRepository();
    const gitCommandRunner = new InMemoryGitCommandRunner();
    const projectMemberRepository = new InMemoryProjectMemberRepository();
    const gitCredentialStore = new FakePushCredentialSource();
    await projectMemberRepository.addMember(new ProjectMember(PROJECT_ID, EDITOR_ID, Role.create('editor')));
    await gitRepositoryRepository.save(
      new GitRepository(
        GitRepositoryId.create(randomUUID()),
        PROJECT_ID,
        GitProvider.create('bitbucket-datacenter'),
        REMOTE_URL,
        PROJECT_ID.value,
      ),
    );
    gitCredentialStore.seed(PROJECT_ID, TOKEN, accountUsername, serverUrl);
    gitCommandRunner.seedPreviewPull(PROJECT_ID, { incoming: [], changedPaths: [] });
    const previewPull = createPreviewPullOpFunction({
      projectMemberRepository,
      auditLogRepository: new InMemoryAuditLogRepository(),
      gitRepositoryRepository,
      gitCommandRunner,
      userRepository: new EmptyUserRepository(),
      gitCredentialStore,
    });
    return { previewPull, gitCommandRunner };
  }

  it('fetches with the stored account username of a Bitbucket Data Center personal token', async () => {
    const { previewPull, gitCommandRunner } = await buildHarness('jsmith');

    const result = await previewPull({ projectId: PROJECT_ID.value, actorId: EDITOR_ID.value });

    expect(result.success).toBe(true);
    expect(gitCommandRunner.previewPullCalls.map((call) => call.input.username)).toEqual(['jsmith']);
  });

  it('fetches a Bitbucket Data Center project/repository token as x-token-auth when no account username is stored', async () => {
    const { previewPull, gitCommandRunner } = await buildHarness();

    await previewPull({ projectId: PROJECT_ID.value, actorId: EDITOR_ID.value });

    expect(gitCommandRunner.previewPullCalls.map((call) => call.input.username)).toEqual(['x-token-auth']);
  });

  it('names the server the user connected, so the fetch is checked and pinned as a pull is', async () => {
    const { previewPull, gitCommandRunner } = await buildHarness('jsmith', 'https://bitbucket.example.com');

    await previewPull({ projectId: PROJECT_ID.value, actorId: EDITOR_ID.value });

    expect(gitCommandRunner.previewPullCalls.map((call) => call.input.serverUrl)).toEqual(['https://bitbucket.example.com']);
  });
});
