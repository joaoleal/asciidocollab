/** @file Pending actions and the review queue on the wire. */
import type { PendingActionKind, PendingActionState } from '@asciidocollab/primitives';
import type { AgentPersonDto } from './common.dto';
import type { SuggestionDto } from './suggestions.dto';

/** An agent's request a person must approve before it happens. */
export interface PendingActionDto {
  /** Pending action id. */
  id: string;
  /** Project it changes. */
  projectId: string;
  /** What the agent wants to do. */
  kind: PendingActionKind;
  /** Where it is in its lifecycle. */
  state: PendingActionState;
  /** One-line description of the change for the reviewer, such as the path to delete. */
  summary: string;
  /** Every line naming exactly what the action removes or sends. */
  effects: string[];
  /** The grant it was asked under, to filter by agent. */
  grantId: string;
  /** The agent that asked. */
  agent: AgentPersonDto;
  /** The member the agent acts for. */
  actsFor: string;
  /** Who decided it, once decided. */
  decidedBy: AgentPersonDto | null;
  /** Why the approved action failed to run, when it did. */
  failureReason: string | null;
  /** ISO creation time. */
  createdAt: string;
  /** ISO time it expires unless decided. */
  expiresAt: string;
}

/** One entry of a project's review queue: suggestions and pending actions together. */
export type ReviewQueueEntryDto =
  | { kind: 'suggestion'; suggestion: SuggestionDto }
  | { kind: 'pending-action'; pendingAction: PendingActionDto };

/** One page of the review queue. */
export interface ReviewQueuePageDto {
  /** Entries, oldest first. */
  entries: ReviewQueueEntryDto[];
  /** How many entries match across every page. */
  total: number;
  /** Opaque cursor for the next page, or null at the end. */
  nextCursor: string | null;
}

/** What waits for a decision in a project: the review panel's and the project header's count. */
export interface ReviewQueueCountDto {
  /** Open suggestions. */
  suggestions: number;
  /** Undecided pending actions. */
  pendingActions: number;
  /** Both together. */
  total: number;
}
