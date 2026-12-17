// Ignore patterns the owner saves must take effect on a project that is already connected: the
// managed `.gitignore` was written only when a project was connected or initialized, so a saved
// `build/` was stored and answered back while the next commit still took everything under `build/`.
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  GetGitStatusUseCase,
  GitRepository,
  GitRepositoryId,
  GitProvider,
  Project,
  ProjectId,
  ProjectName,
  UserId,
} from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import { buildManagedGitignore } from '../../src/git/managed-gitignore.js';
import { commitAll, createTemporaryStorageRootWithProject } from '../helpers/temporary-git-repo.js';
import { InMemoryProjectRepository } from '../helpers/in-memory-project-repository.js';
import { InMemoryGitOperationRepository } from '../helpers/in-memory-git-operation-repository.js';
import { InMemoryGitRepositoryRepository } from '../helpers/in-memory-git-repository-repository.js';
import { COMMIT_AUTHOR } from '../helpers/commit-author.js';

const execFile = promisify(execFileCallback);
const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440731');
const OWNER_ID = UserId.create('550e8400-e29b-41d4-a716-446655440732');

async function git(cwd: string, arguments_: string[]): Promise<string> {
  const { stdout } = await execFile('git', arguments_, { cwd });
  return stdout.trim();
}

function projectWithPatterns(patterns: string | null): Project {
  return new Project(PROJECT_ID, ProjectName.create('Handbook'), null, [], null, undefined, null, null, null, patterns);
}

/**
 * A connected project whose managed `.gitignore` was written with no patterns and committed, with a
 * tracked `build/kept.html` and, since then, a new `build/output.html`.
 */
async function connectedProject() {
  const storageRoot = await createTemporaryStorageRootWithProject(PROJECT_ID.value);
  const cwd = path.join(storageRoot, PROJECT_ID.value);
  await writeFile(path.join(cwd, 'index.adoc'), '= Handbook\n');
  await mkdir(path.join(cwd, 'build'));
  await writeFile(path.join(cwd, 'build', 'kept.html'), '<p>kept</p>\n');
  await writeFile(path.join(cwd, '.gitignore'), buildManagedGitignore(null, null));
  await commitAll(cwd, 'connected');
  await writeFile(path.join(cwd, 'build', 'output.html'), '<p>new</p>\n');

  const projectRepository = new InMemoryProjectRepository();
  await projectRepository.save(projectWithPatterns(null));
  const runner = new RealGitCommandRunner(storageRoot, [], undefined, undefined, 500, 10_485_760, projectRepository);
  const gitRepositoryRepository = new InMemoryGitRepositoryRepository();
  await gitRepositoryRepository.save(
    new GitRepository(
      GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440733'),
      PROJECT_ID,
      GitProvider.create('github'),
      'https://github.com/acme/handbook.git',
      PROJECT_ID.value,
    ),
  );
  const guard = new InMemoryGitOperationRepository();
  const status = new GetGitStatusUseCase(gitRepositoryRepository, runner, undefined, undefined, { rules: runner, guard });
  return { cwd, runner, projectRepository, guard, status };
}

function pathsOf(result: Awaited<ReturnType<GetGitStatusUseCase['execute']>>): string[] {
  return result.success ? result.value.changes.map((change) => change.path) : [];
}

describe('saved ignore patterns on a connected project (real git)', () => {
  it('nothing changes while the saved patterns are what the file already holds', async () => {
    const { cwd, status } = await connectedProject();
    const before = await readFile(path.join(cwd, '.gitignore'), 'utf8');

    const result = await status.execute({ projectId: PROJECT_ID });

    expect(pathsOf(result)).toEqual(['build/output.html']);
    expect(await readFile(path.join(cwd, '.gitignore'), 'utf8')).toBe(before);
  });

  it('add nothing to an imported repository while no patterns are saved', async () => {
    const { cwd, status } = await connectedProject();
    // A repository imported as it is: its own `.gitignore`, or none, and no patterns saved.
    await git(cwd, ['rm', '-q', '--cached', '.gitignore']);
    await writeFile(path.join(cwd, '.gitignore'), 'node_modules/\n');
    await git(cwd, ['add', '.gitignore']);
    await git(cwd, ['-c', 'user.name=Owner', '-c', 'user.email=owner@example.com', 'commit', '-q', '-m', 'their own']);

    const result = await status.execute({ projectId: PROJECT_ID });

    expect(pathsOf(result)).toEqual(['build/output.html']);
    expect(await readFile(path.join(cwd, '.gitignore'), 'utf8')).toBe('node_modules/\n');
  });

  it('add no .gitignore to an imported repository that has none while no patterns are saved', async () => {
    const { cwd, status } = await connectedProject();
    await git(cwd, ['rm', '-q', '.gitignore']);
    await git(cwd, ['-c', 'user.name=Owner', '-c', 'user.email=owner@example.com', 'commit', '-q', '-m', 'none']);

    const result = await status.execute({ projectId: PROJECT_ID });

    expect(pathsOf(result)).toEqual(['build/output.html']);
    expect(await git(cwd, ['ls-files', '--others', '--exclude-standard', '--', '.gitignore'])).toBe('');
  });

  it('take effect on the next status read: new files under them leave the list, and the .gitignore change is there to commit', async () => {
    const { cwd, runner, projectRepository, status } = await connectedProject();
    await projectRepository.save(projectWithPatterns('build/'));

    const result = await status.execute({ projectId: PROJECT_ID });

    expect(pathsOf(result)).toEqual(['.gitignore']);
    expect(await readFile(path.join(cwd, '.gitignore'), 'utf8')).toContain('\nbuild/\n');

    await runner.stage(PROJECT_ID, ['.gitignore']);
    const commit = await runner.commit(PROJECT_ID, { message: 'Ignore build output', author: COMMIT_AUTHOR, flush: [] });
    expect(commit.success).toBe(true);
    expect(await git(cwd, ['show', 'HEAD:.gitignore'])).toContain('\nbuild/\n');
    expect(await git(cwd, ['ls-files', 'build'])).toBe('build/kept.html');
  });

  it('keep a file that is already tracked: its edits still show, and nothing is untracked or deleted', async () => {
    const { cwd, projectRepository, status } = await connectedProject();
    await projectRepository.save(projectWithPatterns('build/'));
    await writeFile(path.join(cwd, 'build', 'kept.html'), '<p>edited</p>\n');

    const result = await status.execute({ projectId: PROJECT_ID });

    expect(pathsOf(result).toSorted()).toEqual(['.gitignore', 'build/kept.html']);
    expect(await readFile(path.join(cwd, 'build', 'output.html'), 'utf8')).toBe('<p>new</p>\n');
  });

  it('wait while another operation holds the project, and are written on the first read after it', async () => {
    const { cwd, projectRepository, guard, status } = await connectedProject();
    await projectRepository.save(projectWithPatterns('build/'));
    const pull = await guard.enqueue({ projectId: PROJECT_ID, kind: 'PULL', triggeredByUserId: OWNER_ID });

    expect(pathsOf(await status.execute({ projectId: PROJECT_ID }))).toEqual(['build/output.html']);
    expect(await readFile(path.join(cwd, '.gitignore'), 'utf8')).not.toContain('build/');

    const claimed = await guard.claimNextQueued(60_000);
    expect(claimed?.id.value).toBe(pull.id.value);
    const finished = await guard.transition(pull.id, 'SUCCEEDED');
    expect(finished.success).toBe(true);
    expect(pathsOf(await status.execute({ projectId: PROJECT_ID }))).toEqual(['.gitignore']);
  });
});
