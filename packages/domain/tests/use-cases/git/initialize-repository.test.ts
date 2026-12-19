import { InitializeRepositoryUseCase } from '../../../src/use-cases/git/initialize-repository';
import { InsufficientRoleError } from '../../../src/errors/git/insufficient-role';
import { ValidationError } from '../../../src/errors/common/validation-error';
import { RemoteUrlHasCredentialsError } from '../../../src/errors/git/remote-url-has-credentials';
import { RepositoryUnreachableError } from '../../../src/errors/git/repository-unreachable';
import { AuthenticationFailedError } from '../../../src/errors/git/authentication-failed';
import { RemoteAlreadyInitializedError } from '../../../src/errors/git/remote-already-initialized';
import { GitCommandFailedError } from '../../../src/errors/git/git-command-failed';
import { ProjectMember } from '../../../src/entities/project-member';
import { GitRepository } from '../../../src/entities/git-repository';
import { GitRepositoryId } from '../../../src/value-objects/ids/git-repository-id';
import { GitProvider } from '../../../src/value-objects/project/git-provider';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { GitOperationId } from '../../../src/value-objects/ids/git-operation-id';
import { GitOperationInProgressError } from '../../../src/errors/git/git-operation-in-progress';
import { Role } from '../../../src/value-objects/identity/role';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { InMemoryGitRepositoryRepository } from '../../ports/project/in-memory-git-repository.repository';
import { InMemoryGitCommandRunner } from '../../ports/git/in-memory-git-command-runner';
import { InMemoryGitOperationRepository } from '../../ports/git/in-memory-git-operation-repository';
import { COMMIT_AUTHOR, seedCommitAuthor } from './commit-author-fixture';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440010');
const OWNER_ID = UserId.create('550e8400-e29b-41d4-a716-446655440011');
const PLACEHOLDER_REPOSITORY_ID = GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440012');
// A stand-in for the `GitOperation` id a worker would have claimed before running this execution.
// Never actually enqueued in most tests below — `withGuard`'s exclusion only matters when a
// matching active row exists, which none of them seed, so any well-formed id is a faithful stand-in.
const OPERATION_ID = GitOperationId.create('550e8400-e29b-41d4-a716-446655440013');
const REMOTE_URL = 'https://github.com/example/existing-project.git';
const TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';
const HEAD_COMMIT = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

async function memberRepoWithRole(role: string | null): Promise<InMemoryProjectMemberRepository> {
  const repo = new InMemoryProjectMemberRepository();
  if (role) {
    await repo.addMember(new ProjectMember(PROJECT_ID, OWNER_ID, Role.create(role)));
  }
  return repo;
}

interface Harness {
  useCase: InitializeRepositoryUseCase;
  gitRepositoryRepo: InMemoryGitRepositoryRepository;
  commandRunner: InMemoryGitCommandRunner;
  gitOperationRepo: InMemoryGitOperationRepository;
  auditRepo: InMemoryAuditLogRepository;
  memberRepo: InMemoryProjectMemberRepository;
}

async function buildHarness(
  role: string | null = 'owner',
  authorOptions: Parameters<typeof seedCommitAuthor>[1] = {},
): Promise<Harness> {
  const memberRepo = await memberRepoWithRole(role);
  const auditRepo = new InMemoryAuditLogRepository();
  const gitRepositoryRepo = new InMemoryGitRepositoryRepository();
  const commandRunner = new InMemoryGitCommandRunner();
  const gitOperationRepo = new InMemoryGitOperationRepository();

  const { userRepo, editorPreferencesRepo } = await seedCommitAuthor(OWNER_ID, authorOptions);

  const useCase = new InitializeRepositoryUseCase(
    gitRepositoryRepo,
    commandRunner,
    gitOperationRepo,
    memberRepo,
    auditRepo,
    userRepo,
    editorPreferencesRepo,
  );

  return { useCase, gitRepositoryRepo, commandRunner, gitOperationRepo, auditRepo, memberRepo };
}

/**
 * Seeds the placeholder `GitRepository` row a route pre-creates (synchronously, before ever
 * enqueuing the operation) so a worker turn later has somewhere to read `remoteUrl`/`provider`
 * from and something to write back — exactly the shape `ImportRepositoryUseCase`'s pre-created
 * `Project`/`GitRepository` rows take, except initialize's placeholder starts `DISCONNECTED`
 * rather than mid-clone.
 */
async function seedPlaceholderRepository(gitRepositoryRepo: InMemoryGitRepositoryRepository): Promise<GitRepository> {
  const placeholder = new GitRepository(
    PLACEHOLDER_REPOSITORY_ID,
    PROJECT_ID,
    GitProvider.create('github'),
    REMOTE_URL,
    PROJECT_ID.value,
    'main',
    'DISCONNECTED',
    null,
    null,
    null,
    new Date('2024-01-01T00:00:00.000Z'),
    OWNER_ID,
  );
  await gitRepositoryRepo.save(placeholder);
  return placeholder;
}

function seedSuccess(commandRunner: InMemoryGitCommandRunner): void {
  commandRunner.seedInitializeAndPublish(PROJECT_ID, {
    headCommit: HEAD_COMMIT,
    defaultBranch: 'main',
  });
}

describe('InitializeRepositoryUseCase', () => {
  test('an OWNER initializes an existing project onto an empty remote: the pre-created link is updated in place', async () => {
    const harness = await buildHarness('owner');
    await seedPlaceholderRepository(harness.gitRepositoryRepo);
    seedSuccess(harness.commandRunner);

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: OPERATION_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(true);
    if (!result.success) return;

    const repository = result.value.repository;
    // Same row, updated — never a second one minted for this project.
    expect(repository.id).toEqual(PLACEHOLDER_REPOSITORY_ID);
    expect(repository.projectId).toBe(PROJECT_ID);
    expect(repository.provider.value).toBe('github');
    expect(repository.remoteUrl).toBe(REMOTE_URL);
    expect(repository.syncStatus).toBe('UP_TO_DATE');
    expect(repository.currentBranch).toBe('main');
    expect(repository.defaultBranch).toBe('main');
    expect(repository.lastKnownRemoteHead).toBe(HEAD_COMMIT);
    expect(repository.connectedByUserId).toEqual(OWNER_ID);

    const saved = await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID);
    expect(saved).not.toBeNull();
    expect(saved!.id).toEqual(PLACEHOLDER_REPOSITORY_ID);
    expect(saved!.syncStatus).toBe('UP_TO_DATE');
    expect(saved!.lastKnownRemoteHead).toBe(HEAD_COMMIT);

    // No second row was ever inserted for the project — `findByProjectId`'s 1:1 contract already
    // guarantees at most one, but this pins the specific id it must be.
    expect((await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID))!.id).toEqual(PLACEHOLDER_REPOSITORY_ID);
  });

  test('calls the adapter with the exact remote URL, token, and branch', async () => {
    const harness = await buildHarness('owner');
    await seedPlaceholderRepository(harness.gitRepositoryRepo);
    seedSuccess(harness.commandRunner);

    await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: OPERATION_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
      branch: 'trunk',
    });

    expect(harness.commandRunner.initializeAndPublishCalls).toHaveLength(1);
    expect(harness.commandRunner.initializeAndPublishCalls[0].projectId).toBe(PROJECT_ID);
    expect(harness.commandRunner.initializeAndPublishCalls[0].input).toEqual({
      remoteUrl: REMOTE_URL,
      token: TOKEN,
      username: 'x-access-token',
      branch: 'trunk',
      author: COMMIT_AUTHOR,
    });
  });

  test('authors the initial commit as the publishing user, under their private address when they chose one', async () => {
    const harness = await buildHarness('owner', { privateEmail: true });
    await seedPlaceholderRepository(harness.gitRepositoryRepo);
    seedSuccess(harness.commandRunner);

    await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: OPERATION_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(harness.commandRunner.initializeAndPublishCalls[0].input.author).toEqual({ name: COMMIT_AUTHOR.name, email: `${OWNER_ID.value}@users.noreply.asciidocollab.invalid` });
  });

  test('publishes nothing when the publishing user cannot be found', async () => {
    const harness = await buildHarness('owner', { known: false });
    await seedPlaceholderRepository(harness.gitRepositoryRepo);
    seedSuccess(harness.commandRunner);

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: OPERATION_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(!result.success && result.error).toBeInstanceOf(GitCommandFailedError);
    expect(harness.commandRunner.initializeAndPublishCalls).toHaveLength(0);
  });

  const DATA_CENTER_SERVER = 'https://bitbucket.corp.example';
  const DATA_CENTER_REMOTE = `${DATA_CENTER_SERVER}/scm/PROJ/repo.git`;

  test.each([
    ['bitbucket-datacenter', 'jsmith', 'jsmith'],
    ['bitbucket-datacenter', undefined, 'x-token-auth'],
    ['bitbucket', 'jsmith', 'x-token-auth'],
    ['gitlab', undefined, 'oauth2'],
  ])('publishes to a %s remote (account username %j) presenting the token as %s', async (provider, accountUsername, expected) => {
    const harness = await buildHarness('owner');
    await seedPlaceholderRepository(harness.gitRepositoryRepo);
    seedSuccess(harness.commandRunner);
    const dataCenter = provider === 'bitbucket-datacenter';

    await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: OPERATION_ID,
      provider,
      remoteUrl: dataCenter ? DATA_CENTER_REMOTE : REMOTE_URL,
      token: TOKEN,
      accountUsername,
    });

    expect(harness.commandRunner.initializeAndPublishCalls.map((call) => call.input.username)).toEqual([expected]);
    expect(harness.commandRunner.initializeAndPublishCalls.map((call) => call.input.serverUrl)).toEqual([
      dataCenter ? DATA_CENTER_SERVER : undefined,
    ]);
  });

  test('refuses a Bitbucket Data Center remote that is not an /scm/ clone URL before publishing', async () => {
    const harness = await buildHarness('owner');
    await seedPlaceholderRepository(harness.gitRepositoryRepo);
    seedSuccess(harness.commandRunner);

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: OPERATION_ID,
      provider: 'bitbucket-datacenter',
      remoteUrl: 'https://elsewhere.example/projects/PROJ/repos/repo',
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(harness.commandRunner.initializeAndPublishCalls).toHaveLength(0);
  });

  test('a non-OWNER (editor) is denied with InsufficientRoleError, audited, and nothing is called or updated', async () => {
    const harness = await buildHarness('editor');
    await seedPlaceholderRepository(harness.gitRepositoryRepo);

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: OPERATION_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toBeInstanceOf(InsufficientRoleError);

    expect(harness.commandRunner.initializeAndPublishCalls).toHaveLength(0);
    const untouched = await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID);
    expect(untouched!.syncStatus).toBe('DISCONNECTED');

    const entries = await harness.auditRepo.findByProjectId(PROJECT_ID);
    expect(entries.some((entry) => entry.action === 'authz.denied')).toBe(true);
  });

  test('a non-OWNER (viewer) is denied with InsufficientRoleError', async () => {
    const harness = await buildHarness('viewer');
    await seedPlaceholderRepository(harness.gitRepositoryRepo);

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: OPERATION_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(InsufficientRoleError);
    expect(harness.commandRunner.initializeAndPublishCalls).toHaveLength(0);
  });

  test('a non-member is denied with InsufficientRoleError', async () => {
    const harness = await buildHarness(null);
    await seedPlaceholderRepository(harness.gitRepositoryRepo);

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: OPERATION_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(InsufficientRoleError);
    expect(harness.commandRunner.initializeAndPublishCalls).toHaveLength(0);
  });

  test('an invalid provider is rejected with ValidationError before the adapter is called', async () => {
    const harness = await buildHarness('owner');
    await seedPlaceholderRepository(harness.gitRepositoryRepo);

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: OPERATION_ID,
      provider: 'not-a-real-provider',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(harness.commandRunner.initializeAndPublishCalls).toHaveLength(0);
  });

  test('a malformed remote URL is rejected with ValidationError before the adapter is called', async () => {
    const harness = await buildHarness('owner');
    await seedPlaceholderRepository(harness.gitRepositoryRepo);

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: OPERATION_ID,
      provider: 'github',
      remoteUrl: 'not a url; rm -rf /',
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(harness.commandRunner.initializeAndPublishCalls).toHaveLength(0);
  });

  test('a remote URL carrying a user name and token is refused before the adapter is called', async () => {
    const harness = await buildHarness('owner');
    await seedPlaceholderRepository(harness.gitRepositoryRepo);

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: OPERATION_ID,
      provider: 'github',
      remoteUrl: 'https://octocat:ghp_inTheUrl@github.com/acme/handbook.git',
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RemoteUrlHasCredentialsError);
    expect(harness.commandRunner.initializeAndPublishCalls).toHaveLength(0);
  });

  test('a claimed operation with no pre-created repository link surfaces GitCommandFailedError, and the adapter is never called', async () => {
    const harness = await buildHarness('owner');
    // No placeholder row seeded — mirrors a route/enqueue bug, not a user-facing refusal.

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: OPERATION_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(GitCommandFailedError);
    expect(harness.commandRunner.initializeAndPublishCalls).toHaveLength(0);
    expect(await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID)).toBeNull();
  });

  test('a remote that already has commits surfaces RemoteAlreadyInitializedError, and the placeholder row is left untouched', async () => {
    const harness = await buildHarness('owner');
    await seedPlaceholderRepository(harness.gitRepositoryRepo);
    harness.commandRunner.seedInitializeAndPublishFailure(PROJECT_ID, new RemoteAlreadyInitializedError());

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: OPERATION_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RemoteAlreadyInitializedError);

    const untouched = await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID);
    expect(untouched!.id).toEqual(PLACEHOLDER_REPOSITORY_ID);
    expect(untouched!.syncStatus).toBe('DISCONNECTED');

    const entries = await harness.auditRepo.findByProjectId(PROJECT_ID);
    expect(entries.some((entry) => entry.action === 'git.repository_connected')).toBe(false);
  });

  test('a remote that cannot be reached surfaces RepositoryUnreachableError, and the placeholder row is left untouched', async () => {
    const harness = await buildHarness('owner');
    await seedPlaceholderRepository(harness.gitRepositoryRepo);
    harness.commandRunner.seedInitializeAndPublishFailure(PROJECT_ID, new RepositoryUnreachableError());

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: OPERATION_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryUnreachableError);

    const untouched = await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID);
    expect(untouched!.id).toEqual(PLACEHOLDER_REPOSITORY_ID);
    expect(untouched!.syncStatus).toBe('DISCONNECTED');
  });

  test('a rejected token surfaces AuthenticationFailedError, and the placeholder row is left untouched', async () => {
    const harness = await buildHarness('owner');
    await seedPlaceholderRepository(harness.gitRepositoryRepo);
    harness.commandRunner.seedInitializeAndPublishFailure(PROJECT_ID, new AuthenticationFailedError());

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: OPERATION_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(AuthenticationFailedError);

    const untouched = await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID);
    expect(untouched!.id).toEqual(PLACEHOLDER_REPOSITORY_ID);
    expect(untouched!.syncStatus).toBe('DISCONNECTED');
  });

  test('any other git command failure surfaces GitCommandFailedError, and the placeholder row is left untouched', async () => {
    const harness = await buildHarness('owner');
    await seedPlaceholderRepository(harness.gitRepositoryRepo);
    harness.commandRunner.seedInitializeAndPublishFailure(PROJECT_ID, new GitCommandFailedError('push failed'));

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: OPERATION_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(GitCommandFailedError);

    const untouched = await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID);
    expect(untouched!.id).toEqual(PLACEHOLDER_REPOSITORY_ID);
    expect(untouched!.syncStatus).toBe('DISCONNECTED');
  });

  test('records a successful publish in the audit trail', async () => {
    const harness = await buildHarness('owner');
    await seedPlaceholderRepository(harness.gitRepositoryRepo);
    seedSuccess(harness.commandRunner);

    await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: OPERATION_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    const entries = await harness.auditRepo.findByProjectId(PROJECT_ID);
    expect(entries.some((entry) => entry.action === 'git.repository_connected')).toBe(true);
  });

  test('regression: does not self-conflict when its own operation row is already RUNNING (the worker already claimed it before calling execute)', async () => {
    const harness = await buildHarness('owner');
    await seedPlaceholderRepository(harness.gitRepositoryRepo);
    seedSuccess(harness.commandRunner);

    // Mirrors what the worker run loop does before ever calling this use case: enqueue, then claim
    // into RUNNING. A plain active-operation check (with no exclusion) would find this exact row and
    // report the operation as conflicting with itself.
    const enqueued = await harness.gitOperationRepo.enqueue({
      projectId: PROJECT_ID,
      kind: 'INITIALIZE',
      triggeredByUserId: OWNER_ID,
    });
    const claimed = await harness.gitOperationRepo.claimNextQueued(30_000);
    expect(claimed?.id.value).toBe(enqueued.id.value);
    expect(claimed?.state).toBe('RUNNING');

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: claimed!.id,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(true);
  });

  test('regression: a DIFFERENT active operation for the same project still fails with GitOperationInProgressError', async () => {
    const harness = await buildHarness('owner');
    await seedPlaceholderRepository(harness.gitRepositoryRepo);
    seedSuccess(harness.commandRunner);

    // A genuinely different in-flight operation for the same project — excluding OPERATION_ID (this
    // execution's own claimed id) must not also excuse this unrelated one.
    await harness.gitOperationRepo.enqueue({
      projectId: PROJECT_ID,
      kind: 'PUSH',
      triggeredByUserId: OWNER_ID,
    });

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId: PROJECT_ID,
      operationId: OPERATION_ID,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(GitOperationInProgressError);
    expect(harness.commandRunner.initializeAndPublishCalls).toHaveLength(0);
    // The refusal must also leave the placeholder untouched, not half-connect the repository.
    const stored = await harness.gitRepositoryRepo.findByProjectId(PROJECT_ID);
    expect(stored?.syncStatus).toBe('DISCONNECTED');
  });
});
