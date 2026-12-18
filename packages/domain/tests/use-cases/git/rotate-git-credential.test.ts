import { RotateGitCredentialUseCase } from '../../../src/use-cases/git/rotate-git-credential';
import { InsufficientRoleError } from '../../../src/errors/git/insufficient-role';
import { RepositoryNotConnectedError } from '../../../src/errors/git/repository-not-connected';
import { AuthenticationFailedError } from '../../../src/errors/git/authentication-failed';
import { RepositoryUnreachableError } from '../../../src/errors/git/repository-unreachable';
import { RemoteHostNotAllowedError } from '../../../src/errors/git/remote-host-not-allowed';
import { RemoteAccessDeniedError } from '../../../src/errors/git/remote-access-denied';
import { PushAccessDeniedError } from '../../../src/errors/git/push-access-denied';
import { ValidationError } from '../../../src/errors/common/validation-error';
import { ProjectMember } from '../../../src/entities/project-member';
import { GitRepository } from '../../../src/entities/git-repository';
import { GitRepositoryId } from '../../../src/value-objects/ids/git-repository-id';
import { GitProvider } from '../../../src/value-objects/project/git-provider';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { Role } from '../../../src/value-objects/identity/role';
import type { GitSyncStatus } from '../../../src/types/git-sync-status';
import type { AuditLogRepository } from '../../../src/ports/admin/audit-log.repository';
import type { Logger } from '../../../src/ports/observability/logger';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { InMemoryGitRepositoryRepository } from '../../ports/project/in-memory-git-repository.repository';
import { InMemoryGitCredentialStore } from '../../ports/git/in-memory-git-credential-store';
import { InMemoryGitCommandRunner } from '../../ports/git/in-memory-git-command-runner';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440000');
const OWNER_ID = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const REMOTE_URL = 'https://github.com/example/repo.git';
const OLD_TOKEN = 'ghp_oldtokenoldtokenoldtoken0000';
const NEW_TOKEN = 'ghp_newtokennewtokennewtoken9876';

function connectedRepository(syncStatus: GitSyncStatus = 'UP_TO_DATE', provider = 'github'): GitRepository {
  return new GitRepository(
    GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440009'),
    PROJECT_ID,
    GitProvider.create(provider),
    REMOTE_URL,
    PROJECT_ID.value,
    'main',
    syncStatus,
    'main',
    'abc123',
    null,
    new Date('2026-01-01T00:00:00Z'),
    OWNER_ID,
  );
}

interface HarnessOptions {
  role?: string | null;
  repository?: GitRepository | null;
  auditLogRepo?: AuditLogRepository;
  storedServerUrl?: string;
}

async function buildHarness(options: HarnessOptions = {}) {
  const { role = 'owner', repository = connectedRepository() } = options;
  const memberRepo = new InMemoryProjectMemberRepository();
  if (role) await memberRepo.addMember(new ProjectMember(PROJECT_ID, OWNER_ID, Role.create(role)));
  const auditRepo = new InMemoryAuditLogRepository();
  const gitRepositoryRepo = new InMemoryGitRepositoryRepository();
  if (repository) await gitRepositoryRepo.save(repository);
  const credentialStore = new InMemoryGitCredentialStore();
  await credentialStore.save(PROJECT_ID, {
    token: OLD_TOKEN,
    provider: GitProvider.create('github'),
    createdByUserId: OWNER_ID,
    serverUrl: options.storedServerUrl ?? null,
  });
  const commandRunner = new InMemoryGitCommandRunner();
  const warnCalls: { message: string; meta?: Record<string, unknown> }[] = [];
  const logger: Logger = {
    warn(message: string, meta?: Record<string, unknown>) {
      warnCalls.push({ message, meta });
    },
  };
  const useCase = new RotateGitCredentialUseCase(
    gitRepositoryRepo,
    credentialStore,
    commandRunner,
    memberRepo,
    options.auditLogRepo ?? auditRepo,
    logger,
  );
  return { useCase, auditRepo, gitRepositoryRepo, credentialStore, commandRunner, warnCalls };
}

describe('RotateGitCredentialUseCase', () => {
  it('keeps the Bitbucket Data Center server the connection named: checks the new token against it, stores it again, and audits it', async () => {
    const serverUrl = 'https://bitbucket.corp.example:7990';
    const { useCase, commandRunner, credentialStore, auditRepo } = await buildHarness({
      repository: connectedRepository('UP_TO_DATE', 'bitbucket-datacenter'),
      storedServerUrl: serverUrl,
    });

    const result = await useCase.execute({ actorId: OWNER_ID, projectId: PROJECT_ID, token: NEW_TOKEN });

    expect(result.success).toBe(true);
    expect(commandRunner.remoteAccessCalls.map((call) => call.serverUrl)).toEqual([serverUrl]);
    const stored = await credentialStore.load(PROJECT_ID);
    expect(stored?.serverUrl).toBe(serverUrl);
    const audited = await auditRepo.findByProjectId(PROJECT_ID);
    expect(audited.map((entry) => entry.metadata)).toContainEqual(expect.objectContaining({ serverUrl }));
  });

  it('verifies and stores a Bitbucket Data Center personal token together with its account username', async () => {
    const { useCase, commandRunner, credentialStore } = await buildHarness({
      repository: connectedRepository('UP_TO_DATE', 'bitbucket-datacenter'),
    });

    const result = await useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      token: NEW_TOKEN,
      accountUsername: 'jsmith',
    });

    expect(result.success).toBe(true);
    expect(commandRunner.remoteAccessCalls).toEqual([{ remoteUrl: REMOTE_URL, token: NEW_TOKEN, username: 'jsmith' }]);
    const stored = await credentialStore.load(PROJECT_ID);
    expect(stored?.accountUsername).toBe('jsmith');
  });

  it('a Bitbucket Data Center rotation without an account username stores a project/repository token as x-token-auth', async () => {
    const { useCase, commandRunner, credentialStore } = await buildHarness({
      repository: connectedRepository('UP_TO_DATE', 'bitbucket-datacenter'),
    });

    await useCase.execute({ actorId: OWNER_ID, projectId: PROJECT_ID, token: NEW_TOKEN });

    expect(commandRunner.remoteAccessCalls.map((call) => call.username)).toEqual(['x-token-auth']);
    const stored = await credentialStore.load(PROJECT_ID);
    expect(stored?.accountUsername).toBeNull();
  });

  it('refuses an account username git could not present, without contacting the remote or touching the stored token', async () => {
    const { useCase, commandRunner, credentialStore } = await buildHarness({
      repository: connectedRepository('UP_TO_DATE', 'bitbucket-datacenter'),
    });

    const result = await useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      token: NEW_TOKEN,
      accountUsername: 'a\u0000b',
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(commandRunner.remoteAccessCalls).toHaveLength(0);
    const stored = await credentialStore.load(PROJECT_ID);
    expect(stored?.encryptedToken).toBe(`encrypted:${OLD_TOKEN}`);
  });

  it('verifies the new token against the connected remote before storing it', async () => {
    const { useCase, commandRunner, credentialStore } = await buildHarness();

    const result = await useCase.execute({ actorId: OWNER_ID, projectId: PROJECT_ID, token: NEW_TOKEN });

    expect(result).toEqual({ success: true, value: { tokenHint: NEW_TOKEN.slice(-4) } });
    expect(commandRunner.remoteAccessCalls).toEqual([{ remoteUrl: REMOTE_URL, token: NEW_TOKEN, username: 'x-access-token' }]);
    const storedCredential = await credentialStore.load(PROJECT_ID);
    expect(storedCredential?.encryptedToken).toBe(`encrypted:${NEW_TOKEN}`);
  });

  it.each([
    ['a rejected token', new AuthenticationFailedError()],
    ['a token without permission on the repository', new RemoteAccessDeniedError()],
    ['an unreachable remote', new RepositoryUnreachableError()],
    ['a host the egress policy refuses', new RemoteHostNotAllowedError()],
  ])('refuses to store the token and keeps the old one on %s', async (_label, failure) => {
    const { useCase, commandRunner, credentialStore, auditRepo } = await buildHarness();
    commandRunner.seedRemoteAccessFailure(REMOTE_URL, failure);

    const result = await useCase.execute({ actorId: OWNER_ID, projectId: PROJECT_ID, token: NEW_TOKEN });

    expect(result).toEqual({ success: false, error: failure });
    const storedCredential = await credentialStore.load(PROJECT_ID);
    expect(storedCredential?.encryptedToken).toBe(`encrypted:${OLD_TOKEN}`);
    expect(await auditRepo.findAll()).toHaveLength(0);
  });

  it('refuses a token that may read but not push, and keeps the old one', async () => {
    const { useCase, commandRunner, credentialStore, auditRepo } = await buildHarness();
    commandRunner.seedPushAccessFailure(REMOTE_URL, new RemoteAccessDeniedError());

    const result = await useCase.execute({ actorId: OWNER_ID, projectId: PROJECT_ID, token: NEW_TOKEN });

    expect(result).toEqual({ success: false, error: new PushAccessDeniedError() });
    if (!result.success) expect(result.error).toBeInstanceOf(PushAccessDeniedError);
    expect(commandRunner.pushAccessCalls).toEqual([{ remoteUrl: REMOTE_URL, token: NEW_TOKEN, username: 'x-access-token' }]);
    const storedCredential = await credentialStore.load(PROJECT_ID);
    expect(storedCredential?.encryptedToken).toBe(`encrypted:${OLD_TOKEN}`);
    expect(await auditRepo.findAll()).toHaveLength(0);
  });

  it.each([
    ['an unreachable remote', new RepositoryUnreachableError()],
    ['an unclassified refusal', new AuthenticationFailedError()],
  ])('stores the token when the push probe gives no answer (%s)', async (_label, failure) => {
    const { useCase, commandRunner, credentialStore } = await buildHarness();
    commandRunner.seedPushAccessFailure(REMOTE_URL, failure);

    const result = await useCase.execute({ actorId: OWNER_ID, projectId: PROJECT_ID, token: NEW_TOKEN });

    expect(result.success).toBe(true);
    const storedCredential = await credentialStore.load(PROJECT_ID);
    expect(storedCredential?.encryptedToken).toBe(`encrypted:${NEW_TOKEN}`);
  });

  it('re-admits a repository parked in NEEDS_REAUTH once the new token verifies', async () => {
    const { useCase, gitRepositoryRepo } = await buildHarness({ repository: connectedRepository('NEEDS_REAUTH') });

    const result = await useCase.execute({ actorId: OWNER_ID, projectId: PROJECT_ID, token: NEW_TOKEN });

    expect(result.success).toBe(true);
    const saved = await gitRepositoryRepo.findByProjectId(PROJECT_ID);
    expect(saved?.syncStatus).toBe('UP_TO_DATE');
    expect(saved?.remoteUrl).toBe(REMOTE_URL);
    expect(saved?.lastKnownRemoteHead).toBe('abc123');
    expect(saved?.connectedByUserId?.value).toBe(OWNER_ID.value);
  });

  it('leaves every other sync status exactly as stored', async () => {
    const { useCase, gitRepositoryRepo } = await buildHarness({ repository: connectedRepository('BEHIND') });

    await useCase.execute({ actorId: OWNER_ID, projectId: PROJECT_ID, token: NEW_TOKEN });

    const storedRepository = await gitRepositoryRepo.findByProjectId(PROJECT_ID);
    expect(storedRepository?.syncStatus).toBe('BEHIND');
  });

  it('keeps a NEEDS_REAUTH repository parked when the new token is rejected too', async () => {
    const { useCase, commandRunner, gitRepositoryRepo } = await buildHarness({
      repository: connectedRepository('NEEDS_REAUTH'),
    });
    commandRunner.seedRemoteAccessFailure(REMOTE_URL, new AuthenticationFailedError());

    await useCase.execute({ actorId: OWNER_ID, projectId: PROJECT_ID, token: NEW_TOKEN });

    const storedRepository = await gitRepositoryRepo.findByProjectId(PROJECT_ID);
    expect(storedRepository?.syncStatus).toBe('NEEDS_REAUTH');
  });

  it('records a rotation audit entry that carries the provider and never the token', async () => {
    const { useCase, auditRepo } = await buildHarness();

    await useCase.execute({ actorId: OWNER_ID, projectId: PROJECT_ID, token: NEW_TOKEN });

    const entries = await auditRepo.findAll();
    expect(entries).toHaveLength(1);
    expect(entries[0].action).toBe('git.credential_rotated');
    expect(entries[0].metadata).toEqual({ provider: 'github' });
    expect(JSON.stringify(entries[0])).not.toContain(NEW_TOKEN);
  });

  it('still succeeds when recording the audit entry fails, and never logs the token', async () => {
    const failingAudit = new InMemoryAuditLogRepository();
    failingAudit.save = async () => {
      throw new Error('audit store unavailable');
    };
    const { useCase, warnCalls } = await buildHarness({ auditLogRepo: failingAudit });

    const result = await useCase.execute({ actorId: OWNER_ID, projectId: PROJECT_ID, token: NEW_TOKEN });

    expect(result.success).toBe(true);
    expect(warnCalls.length).toBeGreaterThan(0);
    expect(JSON.stringify(warnCalls)).not.toContain(NEW_TOKEN);
  });

  it.each([['editor'], ['viewer'], [null]])('refuses a %s caller before contacting the remote', async (role) => {
    const { useCase, commandRunner, credentialStore } = await buildHarness({ role });

    const result = await useCase.execute({ actorId: OWNER_ID, projectId: PROJECT_ID, token: NEW_TOKEN });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(InsufficientRoleError);
    expect(commandRunner.remoteAccessCalls).toHaveLength(0);
    const storedCredential = await credentialStore.load(PROJECT_ID);
    expect(storedCredential?.encryptedToken).toBe(`encrypted:${OLD_TOKEN}`);
  });

  it('refuses when the project has no connected repository', async () => {
    const { useCase, commandRunner } = await buildHarness({ repository: null });

    const result = await useCase.execute({ actorId: OWNER_ID, projectId: PROJECT_ID, token: NEW_TOKEN });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryNotConnectedError);
    expect(commandRunner.remoteAccessCalls).toHaveLength(0);
  });

  it('refuses an empty token without contacting the remote', async () => {
    const { useCase, commandRunner } = await buildHarness();

    const result = await useCase.execute({ actorId: OWNER_ID, projectId: PROJECT_ID, token: '' });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(commandRunner.remoteAccessCalls).toHaveLength(0);
  });
});
