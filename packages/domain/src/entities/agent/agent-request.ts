import { isAgentRequestNotDeliveredReason, type AgentRequestNotDeliveredReason } from '@asciidocollab/primitives';
import { ValidationError } from '../../errors/common/validation-error';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { AgentRequestId } from '../../value-objects/ids/agent-request-id';
import type { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import type { UserId } from '../../value-objects/ids/user-id';

/** The fields a request is created or loaded from; the reason arrives unchecked. */
export interface AgentRequestData {
  /** Identifier of the request. */
  readonly id: AgentRequestId;
  /** The comment or reply that mentions the agent, or the task assigned to it. */
  readonly commentId: ReviewCommentId;
  /** The grant of the agent addressed. */
  readonly grantId: AgentGrantId;
  /** Who addressed it; for an agent's own mention, the member that agent acts for. */
  readonly requestedById: UserId;
  /** Whether the agent was asked. */
  readonly delivered: boolean;
  /** Why it was not, or null when it was. */
  readonly notDeliveredReason: string | null;
  /** When. */
  readonly createdAt: Date;
}

/**
 * One time an agent was addressed in a review thread, by mention or by task assignment, and whether that
 * counts as a request to it. Whoever reads the thread sees which, and why not.
 *
 * @invariant `notDeliveredReason` is set exactly when `delivered` is false.
 */
export class AgentRequest {
  private readonly _createdAt: Date;

  private constructor(
    /** Identifier of the request. */
    public readonly id: AgentRequestId,
    /** The comment or reply that mentions the agent, or the task assigned to it. */
    public readonly commentId: ReviewCommentId,
    /** The grant of the agent addressed. */
    public readonly grantId: AgentGrantId,
    /** Who addressed it. */
    public readonly requestedById: UserId,
    /** Whether the agent was asked. */
    public readonly delivered: boolean,
    /** Why it was not, or null when it was. */
    public readonly notDeliveredReason: AgentRequestNotDeliveredReason | null,
    createdAt: Date,
  ) {
    this._createdAt = new Date(createdAt);
  }

  /**
   * Validates the fields, both for a new request and when loading a stored one.
   *
   * @param data - Who addressed which agent where, and how it ended.
   * @returns The validated request.
   * @throws {ValidationError} If the reason is unknown, missing or given for a delivered request.
   */
  static create(data: AgentRequestData): AgentRequest {
    const { notDeliveredReason: reason } = data;
    if (reason !== null && !isAgentRequestNotDeliveredReason(reason)) {
      throw new ValidationError(`Unknown reason for not asking an agent: ${reason}`);
    }
    if (data.delivered !== (reason === null)) {
      throw new ValidationError('A request to an agent has a reason exactly when the agent was not asked');
    }
    return new AgentRequest(data.id, data.commentId, data.grantId, data.requestedById, data.delivered, reason, data.createdAt);
  }

  /**
   * Ends a request the agent got, because the text it was made in was rewritten by somebody else.
   *
   * @returns The request as no longer delivered.
   * @throws {ValidationError} Never in practice; the fields were valid before.
   */
  afterTextChanged(): AgentRequest {
    return AgentRequest.create({ ...this, createdAt: this._createdAt, delivered: false, notDeliveredReason: 'TEXT_CHANGED' });
  }

  /** @returns A defensive copy of when the agent was addressed. */
  get createdAt(): Date {
    return new Date(this._createdAt);
  }
}
