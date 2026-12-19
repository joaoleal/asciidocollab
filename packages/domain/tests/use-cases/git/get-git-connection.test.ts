import { GetGitConnectionUseCase } from '../../../src/use-cases/git/get-git-connection';
import { GitRepository } from '../../../src/entities/git-repository';
import { Project } from '../../../src/entities/project';
import { GitRepositoryId } from '../../../src/value-objects/ids/git-repository-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { ProjectName } from '../../../src/value-objects/project/project-name';
import { GitProvider } from '../../../src/value-objects/project/git-provider';
import { ProjectNotFoundError } from '../../../src/errors/project/project-not-found';
import { InMemoryProjectRepository } from '../../ports/project/in-memory-project.repository';
import { InMemoryGitRepositoryRepository } from '../../ports/project/in-memory-git-repository.repository';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440000');

async function harness(options: { project: boolean; connected: boolean }) {
  const projects = new InMemoryProjectRepository();
  if (options.project) await projects.save(new Project(PROJECT_ID, ProjectName.create('Handbook'), null, [], null));
  const repositories = new InMemoryGitRepositoryRepository();
  const repository = new GitRepository(
    GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099'),
    PROJECT_ID,
    GitProvider.create('gitlab'),
    'https://gitlab.example.com/team/handbook.git',
    'ref',
  );
  if (options.connected) await repositories.save(repository);
  return { useCase: new GetGitConnectionUseCase(projects, repositories), repository };
}

describe('GetGitConnectionUseCase', () => {
  it('hands back the repository link of a connected project', async () => {
    const { useCase, repository } = await harness({ project: true, connected: true });
    expect(await useCase.execute({ projectId: PROJECT_ID })).toEqual({ success: true, value: repository });
  });

  it('answers a project that is simply not connected with no link, not a refusal', async () => {
    const { useCase } = await harness({ project: true, connected: false });
    expect(await useCase.execute({ projectId: PROJECT_ID })).toEqual({ success: true, value: null });
  });

  it('refuses a project that does not exist', async () => {
    const { useCase } = await harness({ project: false, connected: false });
    const result = await useCase.execute({ projectId: PROJECT_ID });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ProjectNotFoundError);
  });
});
