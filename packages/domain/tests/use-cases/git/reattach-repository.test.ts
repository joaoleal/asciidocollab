import { ReattachRepositoryUseCase } from '../../../src/use-cases/git/reattach-repository';
import { InsufficientRoleError } from '../../../src/errors/git/insufficient-role';
import { RepositoryNotConnectedError } from '../../../src/errors/git/repository-not-connected';
import { WorkingTreeMissingError } from '../../../src/errors/git/working-tree-missing';
import { GitCommandFailedError } from '../../../src/errors/git/git-command-failed';
import { GitOperationInProgressError } from '../../../src/errors/git/git-operation-in-progress';
import { AuthenticationFailedError } from '../../../src/errors/git/authentication-failed';
import { ProjectMember } from '../../../src/entities/project-member';
import { GitRepository } from '../../../src/entities/git-repository';
import { GitRepositoryId } from '../../../src/value-objects/ids/git-repository-id';
import { GitProvider } from '../../../src/value-objects/project/git-provider';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { Role } from '../../../src/value-objects/identity/role';
import { AUDIT_GIT_REPOSITORY_REATTACHED } from '../../../src/audit-actions';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { InMemoryGitRepositoryRepository } from '../../ports/project/in-memory-git-repository.repository';
import { InMemoryGitCommandRunner } from '../../ports/git/in-memory-git-command-runner';
import { InMemoryGitOperationRepository } from '../../ports/git/in-memory-git-operation-repository';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440000');
const ACTOR_ID = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const REMOTE_URL = 'https://bitbucket.corp.example/scm/DOCS/handbook.git';
const SERVER_URL = 'https://bitbucket.corp.example';
const TOKEN = 'reattach-token-DO-NOT-LEAK-4410';

function connectedRepository(provider = 'github', currentBranch = 'release'): GitRepository {
  return new GitRepository(
    GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440009'),
    PROJECT_ID,
    GitProvider.create(provider),
    REMOTE_URL,
    PROJECT_ID.value,
    currentBranch,
    'UP_TO_DATE',
    'main',
    null,
    null,
    new Date('2026-01-01T00:00:00Z'),
    ACTOR_ID,
  );
}

interface HarnessOptions {
  readonly role?: string | null;
  readonly repository?: GitRepository | null;
  readonly workingTreeMissing?: boolean;
}

async function buildHarness(options: HarnessOptions = {}) {
  const memberRepo = new InMemoryProjectMemberRepository();
  const role = options.role === undefined ? 'editor' : options.role;
  if (role !== null) await memberRepo.addMember(new ProjectMember(PROJECT_ID, ACTOR_ID, Role.create(role)));
  const gitRepositoryRepo = new InMemoryGitRepositoryRepository();
  const repository = options.repository === undefined ? connectedRepository() : options.repository;
  if (repository !== null) await gitRepositoryRepo.save(repository);
  const commandRunner = new InMemoryGitCommandRunner();
  if (options.workingTreeMissing ?? true) {
    commandRunner.seedStatusFailure(PROJECT_ID, new WorkingTreeMissingError());
  } else {
    commandRunner.seedStatus(PROJECT_ID, { currentBranch: 'release', changes: [] });
  }
  const gitOperationRepo = new InMemoryGitOperationRepository();
  const auditRepo = new InMemoryAuditLogRepository();
  const useCase = new ReattachRepositoryUseCase(gitRepositoryRepo, commandRunner, gitOperationRepo, memberRepo, auditRepo);
  return { useCase, commandRunner, gitOperationRepo, auditRepo };
}

describe('ReattachRepositoryUseCase', () => {
  it('re-attaches a missing working tree to the connected remote on the branch the project was on, with the stored credential', async () => {
    const { useCase, commandRunner, auditRepo } = await buildHarness();

    const result = await useCase.execute({ actorId: ACTOR_ID, projectId: PROJECT_ID, token: TOKEN });

    expect(result).toEqual({ success: true, value: { reattached: true, branch: 'release' } });
    expect(commandRunner.attachToRemoteCalls).toEqual([
      { projectId: PROJECT_ID, input: { remoteUrl: REMOTE_URL, token: TOKEN, username: 'x-access-token', branch: 'release' } },
    ]);
    const audited = await auditRepo.findByProjectId(PROJECT_ID);
    expect(audited.map((entry) => entry.action)).toContain(AUDIT_GIT_REPOSITORY_REATTACHED);
    expect(JSON.stringify(audited.map((entry) => entry.metadata))).not.toContain(TOKEN);
  });

  it("presents a Data Center connection's account username and reaches its own server", async () => {
    const { useCase, commandRunner } = await buildHarness({ repository: connectedRepository('bitbucket-datacenter') });

    await useCase.execute({
      actorId: ACTOR_ID,
      projectId: PROJECT_ID,
      token: TOKEN,
      accountUsername: 'jsmith',
      serverUrl: SERVER_URL,
    });

    expect(commandRunner.attachToRemoteCalls[0]?.input).toEqual({
      remoteUrl: REMOTE_URL,
      token: TOKEN,
      username: 'jsmith',
      serverUrl: SERVER_URL,
      branch: 'release',
    });
  });

  it('leaves a project whose working tree is present alone, reporting that nothing needed doing', async () => {
    const { useCase, commandRunner } = await buildHarness({ workingTreeMissing: false });

    const result = await useCase.execute({ actorId: ACTOR_ID, projectId: PROJECT_ID, token: TOKEN });

    expect(result).toEqual({ success: true, value: { reattached: false, branch: 'release' } });
    expect(commandRunner.attachToRemoteCalls).toEqual([]);
  });

  it('passes on a working-tree read that failed for another reason, attaching nothing', async () => {
    const { useCase, commandRunner } = await buildHarness();
    const failure = new GitCommandFailedError('Could not read the project working tree status.');
    commandRunner.seedStatusFailure(PROJECT_ID, failure);

    const result = await useCase.execute({ actorId: ACTOR_ID, projectId: PROJECT_ID, token: TOKEN });

    expect(result).toEqual({ success: false, error: failure });
    expect(commandRunner.attachToRemoteCalls).toEqual([]);
  });

  it("returns the remote's refusal when the attach fails, and records no re-attachment", async () => {
    const { useCase, commandRunner, auditRepo } = await buildHarness();
    commandRunner.seedAttachToRemoteFailure(PROJECT_ID, new AuthenticationFailedError());

    const result = await useCase.execute({ actorId: ACTOR_ID, projectId: PROJECT_ID, token: TOKEN });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(AuthenticationFailedError);
    const audited = await auditRepo.findByProjectId(PROJECT_ID);
    expect(audited.map((entry) => entry.action)).not.toContain(AUDIT_GIT_REPOSITORY_REATTACHED);
  });

  it('refuses a viewer', async () => {
    const { useCase, commandRunner } = await buildHarness({ role: 'viewer' });

    const result = await useCase.execute({ actorId: ACTOR_ID, projectId: PROJECT_ID, token: TOKEN });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(InsufficientRoleError);
    expect(commandRunner.attachToRemoteCalls).toEqual([]);
  });

  it('refuses a project with no connected repository', async () => {
    const { useCase } = await buildHarness({ repository: null });

    const result = await useCase.execute({ actorId: ACTOR_ID, projectId: PROJECT_ID, token: TOKEN });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryNotConnectedError);
  });

  it('refuses while another git action holds the project', async () => {
    const { useCase, commandRunner, gitOperationRepo } = await buildHarness();
    await gitOperationRepo.enqueue({ projectId: PROJECT_ID, kind: 'PULL', triggeredByUserId: ACTOR_ID });

    const result = await useCase.execute({ actorId: ACTOR_ID, projectId: PROJECT_ID, token: TOKEN });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(GitOperationInProgressError);
    expect(commandRunner.attachToRemoteCalls).toEqual([]);
  });
});
