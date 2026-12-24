import { AUDIT_AGENT_SUGGESTION_REJECTED } from '../../audit-actions';
import type { PermissionDeniedError } from '../../errors/common/permission-denied';
import { ValidationError } from '../../errors/common/validation-error';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { ReviewCommentRepository, SuggestionVersion } from '../../ports/review/review-comment.repository';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { REJECT_REASON_MAX_LENGTH } from '../../value-objects/review/suggestion-details';
import { requireProjectEditor } from './review-authorization';
import { auditSuggestions, skippedSuggestions, type SkippedSuggestion, type SuggestionAuditDependencies } from './suggestion-decisions';
import { announceSuggestions } from './suggestion-events';

/** The stores rejecting suggestions touches. */
export interface RejectSuggestionsDependencies extends SuggestionAuditDependencies {
  /** Memberships: editors and owners reject. */
  readonly members: ProjectMemberRepository;
  /** The suggestions, deleted once rejected. */
  readonly reviews: Pick<ReviewCommentRepository, 'findSuggestions' | 'closeSuggestions'>;
}

/** Suggestions a person rejects. */
export interface RejectSuggestionsInput {
  /** The person. */
  readonly actorId: UserId;
  /** The project. */
  readonly projectId: ProjectId;
  /** Exactly the suggestions the person saw, in the version they saw. */
  readonly items: readonly SuggestionVersion[];
  /** What the agent is told, or null. */
  readonly reason: string | null;
  /** The request origin. */
  readonly context?: RequestContext;
}

/** How a rejection ended for each suggestion listed. */
export interface RejectSuggestionsResult {
  /** Rejected and gone. */
  readonly rejected: readonly ReviewCommentId[];
  /** Left alone: changed since the person saw them, being accepted, or gone. */
  readonly skipped: readonly SkippedSuggestion[];
}

/**
 * Rejects open or outdated suggestions for an editor or owner. A rejected suggestion is deleted with
 * its thread; the agent that made it is told, with the reviewer's reason when there is one.
 */
export class RejectSuggestionsUseCase {
  /**
   * @param dependencies - The stores a rejection touches.
   */
  constructor(private readonly dependencies: RejectSuggestionsDependencies) {}

  /**
   * Rejects exactly the listed suggestions.
   *
   * @param input - The person, the suggestions with their versions and the reason.
   * @returns What was rejected and what was left alone, or a refusal.
   * @throws {Error} Only on a storage failure.
   */
  async execute(input: RejectSuggestionsInput): Promise<Result<RejectSuggestionsResult, PermissionDeniedError | ValidationError>> {
    const { members, auditLog, logger, reviews, events } = this.dependencies;
    const { actorId, projectId, items, context } = input;
    const denied = await requireProjectEditor(members, auditLog, { actorId, projectId, resourceId: items[0]?.id.value ?? '', context }, logger);
    if (denied) return { success: false, error: denied };
    const reason = input.reason?.trim() || null;
    if (reason !== null && reason.length > REJECT_REASON_MAX_LENGTH) {
      return { success: false, error: new ValidationError(`A reason has at most ${REJECT_REASON_MAX_LENGTH} characters`) };
    }

    const closed = await reviews.closeSuggestions(projectId, items, null);
    const metadata = reason === null ? {} : { reason };
    await auditSuggestions(this.dependencies, { actorId, projectId, context, action: AUDIT_AGENT_SUGGESTION_REJECTED, metadata }, closed);
    announceSuggestions(events, projectId, closed, reason);
    const rejected = closed.map(({ id }) => id);
    const skipped = await skippedSuggestions(reviews, projectId, items, new Set(rejected.map(({ value }) => value)));
    return { success: true, value: { rejected, skipped } };
  }
}
