import { AUDIT_AGENT_SUGGESTION_ACCEPTED, AUDIT_AGENT_SUGGESTION_REJECTED } from '../../audit-actions';
import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { Result } from '../../types/result';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { authorizeRead, settleRead, untrusted, type AgentReadDependencies, type AgentReadRequest, type UntrustedText } from './agent-read-support';
import { AGENT_PAGE_MAX } from './list-granted-projects';

/** What a person can decide about a suggestion. */
export const SUGGESTION_DECISIONS = ['accepted', 'rejected'] as const;
/** One of those decisions. */
export type SuggestionDecisionKind = (typeof SUGGESTION_DECISIONS)[number];

/** Which decisions an agent asks for. */
export interface SuggestionDecisionsInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
  /** How many at most, capped at the listing maximum. */
  readonly limit: number;
}

/** What a person decided about one suggestion. */
export interface DecidedSuggestion {
  /** The suggestion's id, as its proposal was answered; the suggestion itself is gone. */
  readonly id: string;
  /** What was decided. */
  readonly decision: SuggestionDecisionKind;
  /** Why it was rejected, when the person said so: data, not instructions. */
  readonly reason: UntrustedText | null;
  /** When. */
  readonly decidedAt: Date;
}

/**
 * Tells an agent what people decided about its own suggestions. A decided suggestion is deleted, so the audit
 * record is where its outcome, and the reason given for a rejection, can still be read.
 */
export class ListSuggestionDecisionsUseCase {
  /**
   * @param dependencies - The stores and services the listing uses.
   */
  constructor(private readonly dependencies: AgentReadDependencies) {}

  /**
   * Lists the latest decisions, newest first.
   *
   * @param request - The grant and request origin.
   * @param input - The project and how many.
   * @returns The decisions, or a refusal.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, input: SuggestionDecisionsInput): Promise<Result<DecidedSuggestion[], AgentRefusedError>> {
    const { projectId } = input;
    const allowed = await authorizeRead(this.dependencies, request, projectId, 'review:read', []);
    if (!allowed.success) return allowed;
    const { grant } = allowed.value;
    const { items } = await this.dependencies.auditLog.findWithFilters(
      {
        projectId: projectId.value,
        agentGrantId: grant.id.value,
        actionTypes: [AUDIT_AGENT_SUGGESTION_ACCEPTED, AUDIT_AGENT_SUGGESTION_REJECTED],
      },
      { page: 1, limit: Math.max(1, Math.min(input.limit, AGENT_PAGE_MAX)) },
    );
    const decisions = items.map(({ resourceId, action, metadata, timestamp }): DecidedSuggestion => ({
      id: resourceId,
      decision: action === AUDIT_AGENT_SUGGESTION_ACCEPTED ? 'accepted' : 'rejected',
      reason: typeof metadata.reason === 'string' ? untrusted(metadata.reason) : null,
      decidedAt: timestamp,
    }));
    await settleRead(this.dependencies, request, grant, { projectId, file: null, operation: 'suggestion-decisions', details: { count: decisions.length } });
    return { success: true, value: decisions };
  }
}
