import { ValidationError } from '../errors/common/validation-error';
import type { AgentGrantId } from '../value-objects/ids/agent-grant-id';
import type { ProjectId } from '../value-objects/ids/project-id';
import type { ProposalId } from '../value-objects/ids/proposal-id';
import type { ReviewCommentId } from '../value-objects/ids/review-comment-id';
import type { UserId } from '../value-objects/ids/user-id';

/** Longest proposal title, in characters. */
export const PROPOSAL_TITLE_MAX_LENGTH = 200;

/** Longest explanation of a proposal, in characters. */
export const PROPOSAL_RATIONALE_MAX_LENGTH = 4000;

/** The fields a proposal is created or loaded from. */
export interface ProposalData {
  /** Identifier of the proposal. */
  readonly id: ProposalId;
  /** The project it changes. */
  readonly projectId: ProjectId;
  /** The grant it was sent under; null once that grant is gone. */
  readonly grantId: AgentGrantId | null;
  /** The member the agent acts for; null once that account is gone. */
  readonly authorUserId: UserId | null;
  /** What it is about, in one line. */
  readonly title: string;
  /** Why the agent proposes it. */
  readonly rationale: string;
  /** The comment or task it answers. */
  readonly answersThreadId: ReviewCommentId | null;
  /** The member who asked the agent for it. */
  readonly requestedById: UserId | null;
  /** When it was sent. */
  readonly createdAt: Date;
}

/**
 * A titled group of suggestions from one agent request. Where it stands follows from its suggestions,
 * so it has no state of its own. Its texts are the agent's: untrusted and shown as plain text.
 *
 * @invariant `title` is 1 to 200 characters, not only spaces.
 * @invariant `rationale` is 1 to 4000 characters, not only spaces.
 */
export class Proposal {
  private constructor(private readonly data: ProposalData) {}

  /**
   * Validates the fields and builds a proposal, both for a new one and when loading a stored one.
   *
   * @param data - The proposal's fields.
   * @returns The validated proposal.
   * @throws {ValidationError} If the title or the rationale is empty or too long.
   */
  static create(data: ProposalData): Proposal {
    if (data.title.trim() === '' || data.title.length > PROPOSAL_TITLE_MAX_LENGTH) {
      throw new ValidationError(`A proposal title has 1 to ${PROPOSAL_TITLE_MAX_LENGTH} characters`);
    }
    if (data.rationale.trim() === '' || data.rationale.length > PROPOSAL_RATIONALE_MAX_LENGTH) {
      throw new ValidationError(`A proposal rationale has 1 to ${PROPOSAL_RATIONALE_MAX_LENGTH} characters`);
    }
    return new Proposal({ ...data, createdAt: new Date(data.createdAt) });
  }

  /** @returns The identifier. */
  get id(): ProposalId {
    return this.data.id;
  }

  /** @returns The project it changes. */
  get projectId(): ProjectId {
    return this.data.projectId;
  }

  /** @returns The grant it was sent under, or null. */
  get grantId(): AgentGrantId | null {
    return this.data.grantId;
  }

  /** @returns The member the agent acts for, or null. */
  get authorUserId(): UserId | null {
    return this.data.authorUserId;
  }

  /** @returns What it is about, in one line. */
  get title(): string {
    return this.data.title;
  }

  /** @returns Why the agent proposes it. */
  get rationale(): string {
    return this.data.rationale;
  }

  /** @returns The comment or task it answers, or null. */
  get answersThreadId(): ReviewCommentId | null {
    return this.data.answersThreadId;
  }

  /** @returns The member who asked the agent for it, or null. */
  get requestedById(): UserId | null {
    return this.data.requestedById;
  }

  /** @returns A defensive copy of the time it was sent. */
  get createdAt(): Date {
    return new Date(this.data.createdAt);
  }
}
