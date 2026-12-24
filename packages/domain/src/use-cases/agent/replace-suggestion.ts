import { AUDIT_AGENT_PROPOSED } from '../../audit-actions';
import type { ReviewComment } from '../../entities/review-comment';
import { ValidationError } from '../../errors/common/validation-error';
import { ReviewOperationInvalidError } from '../../errors/review/review-operation-invalid';
import type { Result } from '../../types/result';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import { auditSuggestions } from '../review/suggestion-decisions';
import { announceSuggestions } from '../review/suggestion-events';
import { agentPath, notFound, reportActivity, type AgentReadRequest } from './agent-read-support';
import { authorizeReview, refuseDraft, refuseForQuota, suggestionPaths, targetChanges, type AgentReviewDependencies } from './agent-review-support';
import type { CreateProposalError } from './create-proposal';
import { draftSuggestions, proposedChangeProblem, type ProposedChange } from './draft-suggestions';

/** A corrected change for an outdated suggestion. */
export interface ReplaceSuggestionInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
  /** The outdated suggestion. */
  readonly suggestionId: ReviewCommentId;
  /** What takes its place. Without a rationale it keeps the old one. */
  readonly change: ProposedChange;
}

/**
 * Lets an agent put a corrected change in place of one of its suggestions that no longer fits. The
 * corrected suggestions belong to the same proposal, and the outdated one is deleted in the same step.
 */
export class ReplaceSuggestionUseCase {
  /**
   * @param dependencies - The stores and services agent review writes use.
   */
  constructor(private readonly dependencies: AgentReviewDependencies) {}

  /**
   * Checks and stores the corrected change.
   *
   * @param request - The grant and request origin.
   * @param input - The outdated suggestion and the corrected change.
   * @returns The corrected suggestions, one per separate region; a refusal; the text now there when it
   *   does not fit either; a validation error; or that the suggestion is not outdated.
   * @throws {Error} Only on a storage failure.
   */
  async execute(
    request: AgentReadRequest,
    input: ReplaceSuggestionInput,
  ): Promise<Result<readonly ReviewComment[], CreateProposalError | ReviewOperationInvalidError>> {
    const { reviews, proposals, collaboration, clock, events } = this.dependencies;
    const { projectId, suggestionId, change } = input;
    const targets = await targetChanges(this.dependencies, projectId, [change]);
    const [outdated] = await reviews.findSuggestions(projectId, [suggestionId]);
    const own = outdated?.suggestion?.grantId?.equals(request.principal.grantId) === true;
    if (targets === null || !own) {
      const refusal = await authorizeReview(this.dependencies, request, projectId, []);
      return refusal.success ? notFound() : refusal;
    }
    const oldPaths = await suggestionPaths(this.dependencies, projectId, [outdated]);
    const paths = [...new Set([agentPath(targets[0].file), ...oldPaths])];
    const allowed = await authorizeReview(this.dependencies, request, projectId, paths);
    if (!allowed.success) return allowed;
    const { grant } = allowed.value;
    if (outdated.outcome !== 'OUTDATED') return notOutdated();
    const problem = proposedChangeProblem(change);
    if (problem !== null) return { success: false, error: new ValidationError(problem) };

    const { proposalId = null, answersThreadId = null, requestedById = null } = outdated.suggestion ?? {};
    const drafted = await draftSuggestions(
      collaboration,
      [{ ...targets[0], change: { ...change, rationale: change.rationale ?? outdated.body } }],
      {
        origin: { authorId: grant.userId, grantId: grant.id, proposalId, answersThreadId, requestedById },
        now: clock.now(),
        limit: grant.quotas.suggestionsPerProposal,
      },
    );
    if (!drafted.success) return refuseDraft(this.dependencies, request, grant, targets, drafted.error);
    if (drafted.value.kind === 'too_many') return refuseForQuota(this.dependencies, grant, 'suggestions_per_proposal', request.context);
    const { suggestions } = drafted.value;

    // Reading the document took time, in which the agent may have lost its access.
    const still = await authorizeReview(this.dependencies, request, projectId, paths);
    if (!still.success) return still;
    const stored = await proposals.replaceSuggestion({
      projectId,
      grantId: grant.id,
      outdated: { id: outdated.id, updatedAt: outdated.updatedAt },
      suggestions,
      openLimit: grant.quotas.openSuggestionsPerProject,
    });
    if (stored.kind === 'limit') return refuseForQuota(this.dependencies, grant, 'open_suggestions', request.context);
    if (stored.kind === 'gone') return notOutdated();
    await auditSuggestions(
      this.dependencies,
      {
        actorId: grant.userId,
        projectId,
        action: AUDIT_AGENT_PROPOSED,
        metadata: { via: 'agent', replaces: outdated.id.value },
        context: request.context,
      },
      suggestions,
    );
    announceSuggestions(events, projectId, [outdated, ...suggestions]);
    await reportActivity(this.dependencies, grant, projectId, targets[0].file);
    return { success: true, value: suggestions };
  }
}

/** The answer for a suggestion that is open, being accepted or decided by now. */
function notOutdated(): { readonly success: false; readonly error: ReviewOperationInvalidError } {
  return { success: false, error: new ReviewOperationInvalidError('only an outdated suggestion can be replaced') };
}
