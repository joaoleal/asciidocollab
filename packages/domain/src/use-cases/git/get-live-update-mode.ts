import { ProjectId } from '../../value-objects/ids/project-id';
import { RepositoryWebhookRepository } from '../../ports/git/repository-webhook-repository';
import { GitRepositoryRepository } from '../../ports/project/git-repository.repository';
import { RepositoryNotConnectedError } from '../../errors/git/repository-not-connected';
import { DomainError } from '../../errors/domain-error';
import { LiveUpdateMode } from '../../types/repository-webhook';
import { Result } from '../../types/result';

/** Input for {@link GetLiveUpdateModeUseCase.execute}. */
export interface GetLiveUpdateModeInput {
  /** The project whose repository to describe. */
  readonly projectId: ProjectId;
}

/** A repository's {@link LiveUpdateMode}, plus its provider so a reason can be worded for it. */
export interface GetLiveUpdateModeResult extends LiveUpdateMode {
  /** The repository's provider name, e.g. `'github'`. */
  readonly provider: string;
}

/**
 * Says how a connected repository's remote changes reach the server — a provider webhook, or
 * background polling and why. A read-only view: the caller's route enforces project membership.
 * A repository with no webhook record yet is reported as `pending`: the git worker registers one on
 * its next sweep.
 */
export class GetLiveUpdateModeUseCase {
  /**
   * @param gitRepositoryRepository - Confirms the project is connected and supplies its provider.
   * @param webhookRepository - Reads the repository's webhook state.
   */
  constructor(
    private readonly gitRepositoryRepository: GitRepositoryRepository,
    private readonly webhookRepository: RepositoryWebhookRepository,
  ) {}

  /**
   * @param input - The project to describe.
   * @returns The live-update mode, or `RepositoryNotConnectedError` when the project has no repository.
   */
  async execute(input: GetLiveUpdateModeInput): Promise<Result<GetLiveUpdateModeResult, DomainError>> {
    const repository = await this.gitRepositoryRepository.findByProjectId(input.projectId);
    if (repository === null) return { success: false, error: new RepositoryNotConnectedError() };

    const webhook = await this.webhookRepository.findByProjectId(input.projectId);
    const mode: LiveUpdateMode = webhook?.liveUpdateMode ?? { mode: 'polling', reason: 'pending' };
    return { success: true, value: { ...mode, provider: repository.provider.value } };
  }
}
