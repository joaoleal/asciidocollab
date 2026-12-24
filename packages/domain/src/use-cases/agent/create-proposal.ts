import { randomUUID } from 'node:crypto';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import { Proposal } from '../../entities/proposal';
import type { ReviewComment } from '../../entities/review-comment';
import { AUDIT_AGENT_PROPOSED } from '../../audit-actions';
import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import { ValidationError } from '../../errors/common/validation-error';
import type { Result } from '../../types/result';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { ProposalId } from '../../value-objects/ids/proposal-id';
import type { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import { recordAuditSuccess } from '../audit-recording';
import { announceSuggestions } from '../review/suggestion-events';
import { agentPath, notFound, reportActivity, type AgentReadRequest } from './agent-read-support';
import {
  agentAuditOrigin,
  authorizeReview,
  refuseDraft,
  refuseForQuota,
  targetChanges,
  threadPath,
  type AgentReviewDependencies,
} from './agent-review-support';
import {
  draftFileSuggestions,
  fileChangesProblem,
  isProposedFileChange,
  targetFileChanges,
  type FileDraftError,
  type ProposalChange,
  type ProposedFileChange,
} from './draft-file-suggestions';
import { draftSuggestions, proposedChangeProblem, type DraftError, type ProposedChange, type TargetedChange } from './draft-suggestions';

/** What an agent proposes. */
export interface CreateProposalInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
  /** What the proposal is about, in one line. */
  readonly title: string;
  /** Why the agent proposes it. */
  readonly rationale: string;
  /** The comment or task it answers, or null. */
  readonly answersThreadId: ReviewCommentId | null;
  /** The changes of text and of whole files, in one or more files. */
  readonly changes: readonly ProposalChange[];
}

/** A stored proposal. */
export interface CreatedProposal {
  /** The proposal. */
  readonly proposal: Proposal;
  /** Its suggestions, one per separate region each change touches. */
  readonly suggestions: readonly ReviewComment[];
}

/** Why a proposal was not stored. */
export type CreateProposalError = AgentRefusedError | DraftError | FileDraftError;

/**
 * Stores an agent's proposal: suggestions across one or more files that people accept or reject. Every
 * change is checked against the current text first, and nothing is stored unless all of them fit. A new
 * file, a new binary file or new bytes for one become one suggestion each; a binary one brings a file the
 * agent staged. An agent never accepts what it proposed.
 */
export class CreateProposalUseCase {
  /**
   * @param dependencies - The stores and services agent review writes use.
   */
  constructor(private readonly dependencies: AgentReviewDependencies) {}

  /**
   * Checks and stores the proposal, then tells the project and the agent's user.
   *
   * @param request - The grant and request origin.
   * @param input - What the agent proposes, and where.
   * @returns The stored proposal; a refusal, also when a quota is reached; every change that no longer
   *   fits its file; a validation error; or that the live side cannot answer.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, input: CreateProposalInput): Promise<Result<CreatedProposal, CreateProposalError>> {
    const { projectId, changes, answersThreadId } = input;
    const textChanges: { index: number; change: ProposedChange }[] = [];
    const fileChanges: { index: number; change: ProposedFileChange }[] = [];
    for (const [index, change] of changes.entries()) {
      if (isProposedFileChange(change)) fileChanges.push({ index, change });
      else textChanges.push({ index, change });
    }
    const files = await targetFileChanges(this.dependencies, projectId, fileChanges);
    if (!files.success) return files;
    const found = await targetChanges(this.dependencies, projectId, textChanges.map(({ change }) => change));
    // Positions name the change in the whole request, files included.
    const targets: TargetedChange[] | null = found?.map((target, position) => ({ ...target, index: textChanges[position].index })) ?? null;
    const fileTargets = files.value;
    const answered = answersThreadId === null ? null : await threadPath(this.dependencies, projectId, answersThreadId);
    if (targets === null || fileTargets === null || (answersThreadId !== null && answered === null)) {
      const refusal = await authorizeReview(this.dependencies, request, projectId, []);
      return refusal.success ? notFound() : refusal;
    }
    const paths = [
      ...new Set([...targets.map(({ file }) => agentPath(file)), ...fileTargets.map(({ path }) => path), ...(answered === null ? [] : [answered])]),
    ];
    const allowed = await authorizeReview(this.dependencies, request, projectId, paths);
    if (!allowed.success) return allowed;
    const { grant } = allowed.value;

    const { suggestionsPerProposal, openSuggestionsPerProject } = grant.quotas;
    if (changes.length > suggestionsPerProposal) {
      return refuseForQuota(this.dependencies, grant, 'suggestions_per_proposal', request.context);
    }
    if (changes.length === 0) return { success: false, error: new ValidationError('A proposal holds at least one suggestion') };
    const problem = textChanges.map(({ change }) => proposedChangeProblem(change)).find((text) => text !== null) ?? fileChangesProblem(fileTargets);
    if (problem !== undefined && problem !== null) return { success: false, error: new ValidationError(problem) };

    const now = this.dependencies.clock.now();
    const proposalId = ProposalId.create(randomUUID());
    const asked = answersThreadId === null ? null : await this.dependencies.requests.findLastDelivered(answersThreadId, grant.id);
    const origin = { authorId: grant.userId, grantId: grant.id, proposalId, answersThreadId, requestedById: asked?.requestedById ?? null };
    let proposal: Proposal;
    try {
      proposal = Proposal.create({ ...origin, id: proposalId, projectId, authorUserId: grant.userId, title: input.title, rationale: input.rationale, createdAt: now });
    } catch (error) {
      if (error instanceof ValidationError) return { success: false, error };
      throw error;
    }
    const fileSuggestions = await draftFileSuggestions(this.dependencies, grant, projectId, fileTargets, { origin, now });
    if (!fileSuggestions.success) return fileSuggestions;
    // Each file is one suggestion; the text changes may split into as many as are left.
    const limit = suggestionsPerProposal - fileSuggestions.value.length;
    const drafted = await draftSuggestions(this.dependencies.collaboration, targets, { origin, now, limit });
    if (!drafted.success) return refuseDraft(this.dependencies, request, grant, targets, drafted.error);
    if (drafted.value.kind === 'too_many') return refuseForQuota(this.dependencies, grant, 'suggestions_per_proposal', request.context);
    const suggestions = [...drafted.value.suggestions, ...fileSuggestions.value];

    // Reading the documents took time, in which the agent may have lost its access.
    const still = await authorizeReview(this.dependencies, request, projectId, paths);
    if (!still.success) return still;
    const stored = await this.dependencies.proposals.create(proposal, suggestions, openSuggestionsPerProject);
    if (stored.kind === 'limit') return refuseForQuota(this.dependencies, grant, 'open_suggestions', request.context);

    await this.settle(request, grant, { proposal, suggestions });
    await reportActivity(this.dependencies, grant, projectId, targets[0]?.file ?? fileTargets[0]?.file ?? null);
    return { success: true, value: { proposal, suggestions } };
  }

  /** Audits the proposal and tells the project's readers and the agent's user. */
  private async settle(request: AgentReadRequest, grant: AgentGrant, { proposal, suggestions }: CreatedProposal): Promise<void> {
    const { auditLog, logger, clients, projects, notifyUsers, events } = this.dependencies;
    const client = await clients.findById(grant.agentClientId);
    const agentName = client?.name ?? 'An agent';
    await recordAuditSuccess(
      auditLog,
      {
        actorId: grant.userId,
        projectId: proposal.projectId,
        action: AUDIT_AGENT_PROPOSED,
        resourceType: 'Proposal',
        resourceId: proposal.id.value,
        metadata: { ...agentAuditOrigin(grant, agentName, suggestions), suggestionIds: suggestions.map((item) => item.id.value) },
        context: request.context,
      },
      logger,
    );
    announceSuggestions(events, proposal.projectId, suggestions);
    const project = await projects.findById(proposal.projectId);
    const notified = await notifyUsers.execute({
      recipientIds: [grant.userId],
      projectId: proposal.projectId,
      subject: { type: 'Proposal', id: proposal.id.value },
      content: { kind: 'PROPOSAL_WAITING', agentName, projectName: project?.name.value ?? '', suggestionCount: suggestions.length },
    });
    if (!notified.success) logger?.warn('failed to notify about a proposal', { error: notified.error });
  }
}
