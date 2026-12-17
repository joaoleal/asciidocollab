import { GetGitStatusUseCase } from '../../../src/use-cases/git/get-git-status';
import { WorkingTreeMissingError } from '../../../src/errors/git/working-tree-missing';
import { RepositoryNotConnectedError } from '../../../src/errors/git/repository-not-connected';
import { GitCommandFailedError } from '../../../src/errors/git/git-command-failed';
import { GitRepository } from '../../../src/entities/git-repository';
import { GitRepositoryId } from '../../../src/value-objects/ids/git-repository-id';
import { GitProvider } from '../../../src/value-objects/project/git-provider';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { InMemoryGitRepositoryRepository } from '../../ports/project/in-memory-git-repository.repository';
import { InMemoryGitCommandRunner } from '../../ports/git/in-memory-git-command-runner';
import { InMemoryCollaborativeWritebackFlusher } from '../../ports/storage/in-memory-collaborative-writeback-flusher';
import { Logger } from '../../../src/ports/observability/logger';
import type { GitPendingChange } from '../../../src/ports/git/git-command-types';
import { InMemoryGitIgnoreRules } from '../../ports/git/in-memory-git-ignore-rules';
import { InMemoryGitOperationRepository } from '../../ports/git/in-memory-git-operation-repository';
import { UserId } from '../../../src/value-objects/ids/user-id';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440010');

/** A repository store holding a connected link for the test project. */
async function connectedRepository(): Promise<InMemoryGitRepositoryRepository> {
  const gitRepositoryRepo = new InMemoryGitRepositoryRepository();
  await gitRepositoryRepo.save(
    new GitRepository(
      GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099'),
      PROJECT_ID,
      GitProvider.create('github'),
      'https://github.com/example/repo.git',
      PROJECT_ID.value,
    ),
  );
  return gitRepositoryRepo;
}

/** A status read of a connected project that keeps its saved ignore patterns current through `rules`, under `guard`. */
function statusWithIgnoreRules(rules: InMemoryGitIgnoreRules, guard: InMemoryGitOperationRepository, logger?: Logger) {
  return async () => {
    const commandRunner = new InMemoryGitCommandRunner();
    commandRunner.seedStatus(PROJECT_ID, { currentBranch: 'main', changes: [] });
    const useCase = new GetGitStatusUseCase(await connectedRepository(), commandRunner, logger, undefined, { rules, guard });
    return { result: await useCase.execute({ projectId: PROJECT_ID }), commandRunner };
  };
}


describe('GetGitStatusUseCase', () => {
  test('a connected project with a mix of changes returns branch, classified changes, and repo sync metadata', async () => {
    const gitRepositoryRepo = new InMemoryGitRepositoryRepository();
    const lastSyncAt = new Date('2026-01-01T00:00:00.000Z');
    await gitRepositoryRepo.save(
      new GitRepository(
        GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099'),
        PROJECT_ID,
        GitProvider.create('github'),
        'https://github.com/example/repo.git',
        PROJECT_ID.value,
        'main',
        'BEHIND',
        'main',
        'abc123',
        lastSyncAt,
      ),
    );

    const commandRunner = new InMemoryGitCommandRunner();
    commandRunner.seedStatus(PROJECT_ID, {
      currentBranch: 'main',
      changes: [
        { path: 'docs/intro.adoc', changeType: 'modified', state: 'staged' },
        { path: 'docs/chapter1.adoc', changeType: 'modified', state: 'unstaged' },
        { path: 'docs/new-file.adoc', changeType: 'added', state: 'untracked' },
        { path: 'docs/renamed.adoc', changeType: 'renamed', state: 'staged' },
      ],
    });

    const useCase = new GetGitStatusUseCase(gitRepositoryRepo, commandRunner);

    const result = await useCase.execute({ projectId: PROJECT_ID });

    expect(result.success).toBe(true);
    if (!result.success) return;

    expect(result.value.currentBranch).toBe('main');
    expect(result.value.changes).toEqual([
      { path: 'docs/intro.adoc', changeType: 'modified', state: 'staged' },
      { path: 'docs/chapter1.adoc', changeType: 'modified', state: 'unstaged' },
      { path: 'docs/new-file.adoc', changeType: 'added', state: 'untracked' },
      { path: 'docs/renamed.adoc', changeType: 'renamed', state: 'staged' },
    ]);
    expect(result.value.syncStatus).toBe('BEHIND');
    expect(result.value.lastSyncAt).toEqual(lastSyncAt);
    expect(result.value.lastKnownRemoteHead).toBe('abc123');
    expect(result.value.defaultBranch).toBe('main');
  });

  test('reports the connected provider as its plain wire name, so the status serializes without value-object leakage', async () => {
    const gitRepositoryRepo = new InMemoryGitRepositoryRepository();
    await gitRepositoryRepo.save(
      new GitRepository(
        GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099'),
        PROJECT_ID,
        GitProvider.create('bitbucket-datacenter'),
        'https://bitbucket.example.com/scm/project/repo.git',
        PROJECT_ID.value,
      ),
    );
    const commandRunner = new InMemoryGitCommandRunner();
    commandRunner.seedStatus(PROJECT_ID, { currentBranch: 'main', changes: [] });

    const result = await new GetGitStatusUseCase(gitRepositoryRepo, commandRunner).execute({ projectId: PROJECT_ID });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.provider).toBe('bitbucket-datacenter');
    expect(JSON.stringify(result.value)).toContain('"provider":"bitbucket-datacenter"');
  });

  test('a project with no repository link is refused with RepositoryNotConnectedError, and getStatus is never called', async () => {
    const gitRepositoryRepo = new InMemoryGitRepositoryRepository();
    const commandRunner = new InMemoryGitCommandRunner();
    const useCase = new GetGitStatusUseCase(gitRepositoryRepo, commandRunner);

    const result = await useCase.execute({ projectId: PROJECT_ID });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryNotConnectedError);
    expect(commandRunner.statusCalls).toHaveLength(0);
  });

  test('a working-tree read failure propagates the GitCommandFailedError', async () => {
    const gitRepositoryRepo = new InMemoryGitRepositoryRepository();
    await gitRepositoryRepo.save(
      new GitRepository(
        GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099'),
        PROJECT_ID,
        GitProvider.create('github'),
        'https://github.com/example/repo.git',
        PROJECT_ID.value,
      ),
    );

    const commandRunner = new InMemoryGitCommandRunner();
    const failure = new GitCommandFailedError('working tree is not initialized');
    commandRunner.seedStatusFailure(PROJECT_ID, failure);

    const useCase = new GetGitStatusUseCase(gitRepositoryRepo, commandRunner);

    const result = await useCase.execute({ projectId: PROJECT_ID });

    expect(result).toEqual({ success: false, error: failure });
  });

  test('a connected project with no working tree is reported as needing re-attachment', async () => {
    const gitRepositoryRepo = new InMemoryGitRepositoryRepository();
    await gitRepositoryRepo.save(
      new GitRepository(
        GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099'),
        PROJECT_ID,
        GitProvider.create('github'),
        'https://github.com/example/repo.git',
        PROJECT_ID.value,
      ),
    );
    const commandRunner = new InMemoryGitCommandRunner();
    commandRunner.seedStatusFailure(PROJECT_ID, new WorkingTreeMissingError());

    const result = await new GetGitStatusUseCase(gitRepositoryRepo, commandRunner).execute({ projectId: PROJECT_ID });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(WorkingTreeMissingError);
  });

  describe('ignored paths', () => {
    const IGNORED = { paths: ['build/', 'notes.log'], truncated: false, totalCount: 2 };

    test('are not requested, and not returned, unless the caller asks for them', async () => {
      const commandRunner = new InMemoryGitCommandRunner();
      commandRunner.seedStatus(PROJECT_ID, { currentBranch: 'main', changes: [], ignored: IGNORED });
      const useCase = new GetGitStatusUseCase(await connectedRepository(), commandRunner);

      const result = await useCase.execute({ projectId: PROJECT_ID });

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.value.ignored).toBeUndefined();
      expect(commandRunner.statusOptionCalls).toEqual([{ includeIgnored: false }]);
    });

    test('are asked of the working tree and handed back when the caller includes them', async () => {
      const commandRunner = new InMemoryGitCommandRunner();
      commandRunner.seedStatus(PROJECT_ID, { currentBranch: 'main', changes: [], ignored: IGNORED });
      const useCase = new GetGitStatusUseCase(await connectedRepository(), commandRunner);

      const result = await useCase.execute({ projectId: PROJECT_ID, includeIgnored: true });

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.value.ignored).toEqual(IGNORED);
      expect(commandRunner.statusOptionCalls).toEqual([{ includeIgnored: true }]);
    });

    test('a rename keeps the path it was renamed from', async () => {
      const commandRunner = new InMemoryGitCommandRunner();
      const renamed: GitPendingChange = { path: 'b.adoc', previousPath: 'a.adoc', changeType: 'renamed', state: 'staged' };
      commandRunner.seedStatus(PROJECT_ID, { currentBranch: 'main', changes: [renamed] });
      const useCase = new GetGitStatusUseCase(await connectedRepository(), commandRunner);

      const result = await useCase.execute({ projectId: PROJECT_ID });

      expect(result.success && result.value.changes).toEqual([renamed]);
    });
  });

  describe('live collaborative edits', () => {
    // An edit typed a moment ago reaches the working tree only when the collaboration server's
    // debounced write-back fires; reading status inside that window reported "nothing to commit".
    test('flushes the project\'s pending collaborative write-backs BEFORE reading the working tree', async () => {
      const commandRunner = new InMemoryGitCommandRunner();
      commandRunner.seedStatus(PROJECT_ID, { currentBranch: 'main', changes: [] });
      let statusReadsBeforeFlush: number | undefined;
      const flusher = new InMemoryCollaborativeWritebackFlusher(() => {
        statusReadsBeforeFlush = commandRunner.statusCalls.length;
      });
      const useCase = new GetGitStatusUseCase(await connectedRepository(), commandRunner, undefined, flusher);

      const result = await useCase.execute({ projectId: PROJECT_ID });

      expect(result.success).toBe(true);
      expect(flusher.flushedProjects).toEqual([PROJECT_ID]);
      expect(flusher.forRunningGitAction).toEqual([false]);
      expect(statusReadsBeforeFlush).toBe(0);
      expect(commandRunner.statusCalls).toEqual([PROJECT_ID]);
    });

    test('still reads the working tree when the flush fails, and reports the failure to the logger', async () => {
      const commandRunner = new InMemoryGitCommandRunner();
      commandRunner.seedStatus(PROJECT_ID, {
        currentBranch: 'main',
        changes: [{ path: 'guide.adoc', changeType: 'modified', state: 'unstaged' }],
      });
      const flusher = new InMemoryCollaborativeWritebackFlusher();
      flusher.failNext(new Error('collaboration server unreachable'));
      const warnings: string[] = [];
      const logger: Logger = { warn: (message) => warnings.push(message) };
      const useCase = new GetGitStatusUseCase(await connectedRepository(), commandRunner, logger, flusher);

      const result = await useCase.execute({ projectId: PROJECT_ID });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.value.changes).toEqual([{ path: 'guide.adoc', changeType: 'modified', state: 'unstaged' }]);
      }
      expect(warnings).toHaveLength(1);
    });

    test('flushes nothing for a project with no repository link', async () => {
      const flusher = new InMemoryCollaborativeWritebackFlusher();
      const useCase = new GetGitStatusUseCase(
        new InMemoryGitRepositoryRepository(),
        new InMemoryGitCommandRunner(),
        undefined,
        flusher,
      );

      await useCase.execute({ projectId: PROJECT_ID });

      expect(flusher.flushedProjects).toEqual([]);
    });
  });

  describe('saved ignore patterns', () => {
    test('are written into the managed .gitignore under the project guard before the working tree is read', async () => {
      const rules = new InMemoryGitIgnoreRules();
      const guard = new InMemoryGitOperationRepository();
      const enqueueRefusedDuringWrite: boolean[] = [];
      rules.onWrite = () => {
        guard
          .enqueue({ projectId: PROJECT_ID, kind: 'PULL', triggeredByUserId: UserId.create('550e8400-e29b-41d4-a716-446655440011') })
          .then(
            () => enqueueRefusedDuringWrite.push(false),
            () => enqueueRefusedDuringWrite.push(true),
          );
      };

      const { result, commandRunner } = await statusWithIgnoreRules(rules, guard)();

      expect(result.success).toBe(true);
      expect(rules.writes).toEqual([PROJECT_ID]);
      expect(enqueueRefusedDuringWrite).toEqual([true]);
      expect(commandRunner.statusCalls).toEqual([PROJECT_ID]);
    });

    test('are not written again while the file already holds them', async () => {
      const rules = new InMemoryGitIgnoreRules();
      rules.markCurrent(PROJECT_ID);

      await statusWithIgnoreRules(rules, new InMemoryGitOperationRepository())();

      expect(rules.writes).toEqual([]);
    });

    test('wait for a busy project: the status is read as it is and nothing is written', async () => {
      const rules = new InMemoryGitIgnoreRules();
      const guard = new InMemoryGitOperationRepository();
      await guard.enqueue({ projectId: PROJECT_ID, kind: 'PULL', triggeredByUserId: UserId.create('550e8400-e29b-41d4-a716-446655440011') });

      const { result } = await statusWithIgnoreRules(rules, guard)();

      expect(result.success).toBe(true);
      expect(rules.writes).toEqual([]);
    });

    test('that cannot be written leave the status readable, and the failure is logged', async () => {
      const rules = new InMemoryGitIgnoreRules();
      rules.failNextWrite('disk full');
      const warnings: string[] = [];

      const { result } = await statusWithIgnoreRules(rules, new InMemoryGitOperationRepository(), {
        warn: (message) => warnings.push(message),
      })();

      expect(result.success).toBe(true);
      expect(warnings).toHaveLength(1);
    });
  });
});
