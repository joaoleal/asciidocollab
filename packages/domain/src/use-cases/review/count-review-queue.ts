import type { PermissionDeniedError } from '../../errors/common/permission-denied';
import type { ProjectNotFoundError } from '../../errors/project/project-not-found';
import type { Result } from '../../types/result';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { reviewQueueRefusal } from './get-review-queue';
import type { PendingActionRepository } from '../../ports/agent/pending-action.repository';
import type { ReviewQueueDependencies } from './get-review-queue';

/** How many items wait for a decision, by kind. */
export interface ReviewQueueCount {
  /** Suggestions that can be accepted; outdated ones wait for their agent. */
  readonly suggestions: number;
  /** Undecided pending actions. */
  readonly pendingActions: number;
  /** Both together: the number the review panel and the project header show. */
  readonly total: number;
}

/** The stores the count reads; it loads no item. */
export interface CountReviewQueueDependencies extends Pick<ReviewQueueDependencies, 'projects' | 'members' | 'reviews'> {
  /** Agent actions waiting for a decision. */
  readonly pendingActions: Pick<PendingActionRepository, 'countOpenForProject'>;
}

/** Who asks for which project's count. */
export interface CountReviewQueueInput {
  /** The signed-in member. */
  readonly actorId: UserId;
  /** The project. */
  readonly projectId: ProjectId;
}

/**
 * Counts what waits for a member's decision, without filters: the badge on the review panel and in the
 * project header.
 */
export class CountReviewQueueUseCase {
  /**
   * @param dependencies - The stores the queue reads.
   */
  constructor(private readonly dependencies: CountReviewQueueDependencies) {}

  /**
   * Counts the queue.
   *
   * @param input - The member and the project.
   * @returns The counts, not found for a missing project, or a refusal for a non-member.
   * @throws {Error} Only on a storage failure.
   */
  async execute(input: CountReviewQueueInput): Promise<Result<ReviewQueueCount, ProjectNotFoundError | PermissionDeniedError>> {
    const refusal = await reviewQueueRefusal(this.dependencies, input.projectId, input.actorId);
    if (refusal !== null) return { success: false, error: refusal };
    const pendingActions = await this.dependencies.pendingActions.countOpenForProject(input.projectId);
    const suggestions = await this.dependencies.reviews.countOpenSuggestions(input.projectId, null);
    return { success: true, value: { suggestions, pendingActions, total: suggestions + pendingActions } };
  }
}
