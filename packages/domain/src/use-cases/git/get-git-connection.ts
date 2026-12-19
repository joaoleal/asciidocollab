import { ProjectId } from '../../value-objects/ids/project-id';
import { GitRepository } from '../../entities/git-repository';
import { ProjectRepository } from '../../ports/project/project.repository';
import { GitRepositoryRepository } from '../../ports/project/git-repository.repository';
import { ProjectNotFoundError } from '../../errors/project/project-not-found';
import { DomainError } from '../../errors/domain-error';
import { Result } from '../../types/result';

/** Input for {@link GetGitConnectionUseCase.execute}. */
export interface GetGitConnectionInput {
  /** The project whose connection to describe. */
  readonly projectId: ProjectId;
}

/**
 * Says whether a project is connected to a remote repository, and to which. A read-only view the
 * settings show and every git read is gated on: unlike the status, branch and file-status reads,
 * which refuse a project without a repository, a project that is simply not connected is a normal
 * answer here, not a refusal. The caller's route enforces project membership.
 */
export class GetGitConnectionUseCase {
  /**
   * @param projectRepository - Tells a project that does not exist from one that is not connected.
   * @param gitRepositoryRepository - Reads the project's repository link.
   */
  constructor(
    private readonly projectRepository: ProjectRepository,
    private readonly gitRepositoryRepository: GitRepositoryRepository,
  ) {}

  /**
   * @param input - The project to describe.
   * @returns The project's repository link, or null when it has none; a `ProjectNotFoundError`
   *   when the project does not exist.
   */
  async execute(input: GetGitConnectionInput): Promise<Result<GitRepository | null, DomainError>> {
    const project = await this.projectRepository.findById(input.projectId);
    if (project === null) return { success: false, error: new ProjectNotFoundError(input.projectId.value) };
    return { success: true, value: await this.gitRepositoryRepository.findByProjectId(input.projectId) };
  }
}
