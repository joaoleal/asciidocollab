import type { ReviewComment } from '../../entities/review-comment';
import type { DomainError } from '../../errors/domain-error';
import { ReviewItemChangedError } from '../../errors/review/review-item-changed';
import { ReviewItemNotFoundError } from '../../errors/review/review-item-not-found';
import { ReviewOperationInvalidError } from '../../errors/review/review-operation-invalid';
import type { ReviewCommentRepository } from '../../ports/review/review-comment.repository';
import type { Result } from '../../types/result';

/** How often a change is tried again on a fresh read when somebody else changed the item first. */
export const REVIEW_ITEM_CHANGE_ATTEMPTS = 5;

/**
 * Applies a change to a comment, task or reply and stores it only over the version it was applied to,
 * so that concurrent changes cannot undo each other. When somebody else changed the item first, the
 * change is applied again to what is stored now, a bounded number of times.
 *
 * @param reviews - Reads the item again and stores it.
 * @param item - The item as the caller read it.
 * @param change - Changes the item; returns why it may not change, or null. A `ReviewOperationInvalidError`
 *   it throws counts as such an answer.
 * @param store - Stores the changed item; defaults to `reviews.update`, and a caller wrapping it passes it on.
 * @returns The stored item; why the change may not be made; `ReviewItemNotFoundError` when the item is
 *   gone; `ReviewItemChangedError` when it kept changing.
 * @throws {Error} Only on a storage failure or a programmer error in `change`.
 */
export async function changeReviewItem(
  reviews: Pick<ReviewCommentRepository, 'findById' | 'update'>,
  item: ReviewComment,
  change: (item: ReviewComment) => DomainError | null,
  store: (item: ReviewComment) => Promise<boolean> = (changed) => reviews.update(changed),
): Promise<Result<ReviewComment, DomainError>> {
  let current: ReviewComment | null = item;
  for (let attempt = 0; attempt < REVIEW_ITEM_CHANGE_ATTEMPTS; attempt += 1) {
    if (current === null) return { success: false, error: new ReviewItemNotFoundError(item.id.value) };
    const refused = applied(current, change);
    if (refused !== null) return { success: false, error: refused };
    if (await store(current)) return { success: true, value: current };
    current = await reviews.findById(item.projectId, item.id);
  }
  return { success: false, error: new ReviewItemChangedError(item.id.value) };
}

/** Runs a change, turning an invalid operation the entity throws into an answer. */
function applied(item: ReviewComment, change: (item: ReviewComment) => DomainError | null): DomainError | null {
  try {
    return change(item);
  } catch (error) {
    if (error instanceof ReviewOperationInvalidError) return error;
    throw error;
  }
}
