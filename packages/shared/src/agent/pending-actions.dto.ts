/** @file Pending actions and the review queue on the wire. */
import type { PendingActionKind, PendingActionState } from '@asciidocollab/primitives';
import type { AgentPersonDto } from './common.dto';
import type { SuggestionDto } from './suggestions.dto';

/** The image a pending action would add, or put in place of a file, for the person deciding to see. */
export interface PendingActionImageDto {
  /** What the new image is, such as `image/png`. */
  mediaType: string;
  /** The file whose image it replaces, or null when it adds a file. */
  replacedFileId: string | null;
}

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
  /** The member who asked the agent for it, or null. */
  askedBy: string | null;
  /** Whether the signed-in person may approve it: the agent's user and project owners may. */
  mayApprove: boolean;
  /** Whether the signed-in person may reject it: every editor may too. */
  mayReject: boolean;
  /** Who decided it, once decided. */
  decidedBy: AgentPersonDto | null;
  /** Why the approved action failed to run, when it did. */
  failureReason: string | null;
  /** ISO creation time. */
  createdAt: string;
  /** ISO time it expires unless decided. */
  expiresAt: string;
  /** The image it would add or replace a file with, served at `…/pending-actions/{id}/image`; null when none. */
  image: PendingActionImageDto | null;
}

/** An agent's own request as the agent reads it back. */
export interface AgentPendingActionDto {
  /** Pending action id. */
  id: string;
  /** What it asked to do. */
  kind: PendingActionKind;
  /** Where it is in its lifecycle. */
  state: PendingActionState;
  /** Why it did not take effect once approved, or null. */
  failureReason: string | null;
  /** ISO creation time. */
  createdAt: string;
  /** ISO time it expires unless decided. */
  expiresAt: string;
}

/** What a person's decision about a pending action came to. */
export interface PendingActionDecisionDto {
  /** `APPLIED` or `FAILED` after an approval, `REJECTED` after a rejection. */
  state: PendingActionState;
  /** Why the approved action did not take effect, when it did not. */
  failureReason: string | null;
}

/** Text an agent changed directly in a file, as the editor marks it. */
export interface AgentChangeDto {
  /** Id of the mark. */
  id: string;
  /** Follows the text through later edits: a packed pair of relative positions, base64. */
  relPos: string;
  /** The agent's name when it made the change: untrusted plain text. */
  agentName: string;
  /** The person it acted for; empty once the account is gone. */
  actsFor: string;
  /** ISO time of the change. */
  appliedAt: string;
}

/** The changes agents made directly to one file. */
export interface AgentChangesDto {
  /** The latest first; a file shows a limited number. */
  changes: AgentChangeDto[];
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
