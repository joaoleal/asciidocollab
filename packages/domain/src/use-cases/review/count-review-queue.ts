import type { PermissionDeniedError } from '../../errors/common/permission-denied';
import type { ProjectNotFoundError } from '../../errors/project/project-not-found';
import type { Result } from '../../types/result';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { openPendingActions, reviewQueueRefusal } from './get-review-queue';
import type { ReviewQueueDependencies } from './get-review-queue';

/** How many items wait for a decision, by kind. */
export interface ReviewQueueCount {
  /** Open suggestions; zero until agents can propose them. */
  readonly suggestions: number;
  /** Undecided pending actions. */
  readonly pendingActions: number;
  /** Both together: the number the review panel and the project header show. */
  readonly total: number;
}

/** Who asks for which project's count. */
export interface CountReviewQueueInput {
  /** The signed-in member. */
  readonly actorId: UserId;
  /** The project. */
  readonly projectId: ProjectId;
}

/**
 * Counts what the review queue lists for a member, without its filters: the badge on the review panel
 * and in the project header.
 */
export class CountReviewQueueUseCase {
  /**
   * @param dependencies - The stores the queue reads.
   */
  constructor(private readonly dependencies: Pick<ReviewQueueDependencies, 'projects' | 'members' | 'pendingActions'>) {}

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
    const open = await openPendingActions(this.dependencies, { projectId: input.projectId, grantId: null, fileNodeId: null });
    const pendingActions = open.length;
    return { success: true, value: { suggestions: 0, pendingActions, total: pendingActions } };
  }
}
