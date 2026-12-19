import { ListChangedFilesUseCase } from '../../../src/use-cases/git/list-changed-files';
import { RepositoryNotConnectedError } from '../../../src/errors/git/repository-not-connected';
import { GitCommandFailedError } from '../../../src/errors/git/git-command-failed';
import { ValidationError } from '../../../src/errors/common/validation-error';
import { GitRepository } from '../../../src/entities/git-repository';
import { GitRepositoryId } from '../../../src/value-objects/ids/git-repository-id';
import { GitProvider } from '../../../src/value-objects/project/git-provider';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { InMemoryGitRepositoryRepository } from '../../ports/project/in-memory-git-repository.repository';
import { InMemoryGitCommandRunner } from '../../ports/git/in-memory-git-command-runner';
import { InMemoryCollaborativeWritebackFlusher } from '../../ports/storage/in-memory-collaborative-writeback-flusher';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440020');
const COMMIT = 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3';

async function buildHarness(options: { connected?: boolean; withFlusher?: boolean } = {}) {
  const { connected = true, withFlusher = false } = options;
  const gitRepositoryRepo = new InMemoryGitRepositoryRepository();
  const commandRunner = new InMemoryGitCommandRunner();
  const flushedBeforeListing: boolean[] = [];
  const flusher = new InMemoryCollaborativeWritebackFlusher(() => {
    // Records whether the working tree had already been listed when the flush ran.
    flushedBeforeListing.push(commandRunner.listChangedFilesCalls.length === 0);
  });
  if (connected) {
    await gitRepositoryRepo.save(
      new GitRepository(
        GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440098'),
        PROJECT_ID,
        GitProvider.create('github'),
        'https://github.com/example/repo.git',
        PROJECT_ID.value,
      ),
    );
  }
  const useCase = new ListChangedFilesUseCase(
    gitRepositoryRepo,
    commandRunner,
    undefined,
    withFlusher ? flusher : undefined,
  );
  return { useCase, commandRunner, flusher, flushedBeforeListing };
}

describe('ListChangedFilesUseCase', () => {
  test("lists a commit's changed files, renames keeping their previous path", async () => {
    const harness = await buildHarness();
    harness.commandRunner.seedChangedFiles(PROJECT_ID, [
      { path: 'guide.adoc', changeType: 'modified' },
      { path: 'new-name.adoc', oldPath: 'old-name.adoc', changeType: 'renamed' },
    ]);

    const result = await harness.useCase.execute({ projectId: PROJECT_ID, commit: COMMIT });

    expect(result).toEqual({
      success: true,
      value: {
        files: [
          { path: 'guide.adoc', changeType: 'modified' },
          { path: 'new-name.adoc', oldPath: 'old-name.adoc', changeType: 'renamed' },
        ],
      },
    });
    expect(harness.commandRunner.listChangedFilesCalls).toEqual([{ projectId: PROJECT_ID, input: { commit: COMMIT } }]);
  });

  test('lists the uncommitted working tree when no commit is given', async () => {
    const harness = await buildHarness();

    const result = await harness.useCase.execute({ projectId: PROJECT_ID });

    expect(result).toEqual({ success: true, value: { files: [] } });
    expect(harness.commandRunner.listChangedFilesCalls).toEqual([{ projectId: PROJECT_ID, input: {} }]);
  });

  test('lands pending live edits in the working tree before listing it', async () => {
    const harness = await buildHarness({ withFlusher: true });

    await harness.useCase.execute({ projectId: PROJECT_ID });

    expect(harness.flusher.flushedProjects).toEqual([PROJECT_ID]);
    expect(harness.flushedBeforeListing).toEqual([true]);
  });

  test('still lists the working tree when the flush fails', async () => {
    const harness = await buildHarness({ withFlusher: true });
    harness.flusher.failNext(new Error('collab unreachable'));

    const result = await harness.useCase.execute({ projectId: PROJECT_ID });

    expect(result.success).toBe(true);
    expect(harness.commandRunner.listChangedFilesCalls).toHaveLength(1);
  });

  test('never flushes for a commit, whose contents live edits cannot change', async () => {
    const harness = await buildHarness({ withFlusher: true });

    await harness.useCase.execute({ projectId: PROJECT_ID, commit: COMMIT });

    expect(harness.flusher.flushedProjects).toEqual([]);
  });

  test('refuses a commit that is not a bare hash, without reading the repository', async () => {
    const harness = await buildHarness();

    const result = await harness.useCase.execute({ projectId: PROJECT_ID, commit: 'HEAD~1' });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(harness.commandRunner.listChangedFilesCalls).toHaveLength(0);
  });

  test('refuses a project with no connected repository', async () => {
    const harness = await buildHarness({ connected: false });

    const result = await harness.useCase.execute({ projectId: PROJECT_ID, commit: COMMIT });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryNotConnectedError);
  });

  test('passes through the failure the listing itself fails with', async () => {
    const harness = await buildHarness();
    const failure = new GitCommandFailedError('The changed files could not be listed.');
    harness.commandRunner.seedChangedFilesFailure(PROJECT_ID, failure);

    const result = await harness.useCase.execute({ projectId: PROJECT_ID, commit: COMMIT });

    expect(result).toEqual({ success: false, error: failure });
  });
});
