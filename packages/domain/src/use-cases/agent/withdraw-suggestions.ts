import { AUDIT_AGENT_SUGGESTION_WITHDRAWN } from '../../audit-actions';
import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { Result } from '../../types/result';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import { auditSuggestions } from '../review/suggestion-decisions';
import { announceSuggestions } from '../review/suggestion-events';
import { reportActivity, type AgentReadRequest } from './agent-read-support';
import { authorizeReview, suggestionPaths, type AgentReviewDependencies } from './agent-review-support';

/** What an agent takes back. */
export interface WithdrawSuggestionsInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
  /** The suggestions. */
  readonly ids: readonly ReviewCommentId[];
}

/** How a withdrawal ended for each suggestion named. */
export interface WithdrawSuggestionsResult {
  /** Taken back and gone. */
  readonly withdrawn: readonly ReviewCommentId[];
  /** Not taken back: decided already, being accepted, or not this agent's. */
  readonly skipped: readonly ReviewCommentId[];
}

/**
 * Lets an agent take back undecided suggestions it made under its own grant. It cannot tell another
 * agent's suggestion from one that does not exist.
 */
export class WithdrawSuggestionsUseCase {
  /**
   * @param dependencies - The stores and services agent review writes use.
   */
  constructor(private readonly dependencies: AgentReviewDependencies) {}

  /**
   * Withdraws the agent's own suggestions among those named.
   *
   * @param request - The grant and request origin.
   * @param input - Which ones to take back.
   * @returns What was withdrawn and what was not, or a refusal.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, input: WithdrawSuggestionsInput): Promise<Result<WithdrawSuggestionsResult, AgentRefusedError>> {
    const { reviews, events } = this.dependencies;
    const { projectId, ids } = input;
    const allowed = await authorizeReview(this.dependencies, request, projectId, []);
    if (!allowed.success) return allowed;
    const { grant } = allowed.value;
    const found = await reviews.findSuggestions(projectId, ids);
    const own = found.filter((item) => item.suggestion?.grantId?.equals(grant.id) === true);

    const still = await authorizeReview(this.dependencies, request, projectId, await suggestionPaths(this.dependencies, projectId, own));
    if (!still.success) return still;
    const closed = await reviews.closeSuggestions(projectId, own.map(({ id, updatedAt }) => ({ id, updatedAt })), grant.id);
    await auditSuggestions(
      this.dependencies,
      { actorId: grant.userId, projectId, action: AUDIT_AGENT_SUGGESTION_WITHDRAWN, metadata: { via: 'agent' }, context: request.context },
      closed,
    );
    announceSuggestions(events, projectId, closed);
    await reportActivity(this.dependencies, grant, projectId, null);
    const gone = new Set(closed.map(({ id }) => id.value));
    return { success: true, value: { withdrawn: closed.map(({ id }) => id), skipped: ids.filter((id) => !gone.has(id.value)) } };
  }
}
