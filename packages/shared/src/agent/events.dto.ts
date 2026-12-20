/** @file Events of the agent stream `GET /agent/v1/projects/{p}/events`. */
import type { AgentRefusalReason, PendingActionState } from '@asciidocollab/primitives';
import type { AgentPersonDto, UntrustedTextDto } from './common.dto';

/** Every SSE event name the agent stream sends. */
export const AGENT_STREAM_EVENT_NAMES = [
  'file-changed',
  'review-changed',
  'proposal-changed',
  'pending-action-changed',
  'request',
  'access-revoked',
] as const;
/** One agent stream event name. */
export type AgentStreamEventName = (typeof AGENT_STREAM_EVENT_NAMES)[number];

/** A file of the grant's paths changed. */
export interface AgentFileChangedEventDto {
  /** File id. */
  fileId: string;
  /** Path inside the project. */
  path: string;
  /** New version, or null when the change was announced without one: read the file for it. */
  version: number | null;
  /** Who changed it, or null when not known: `changes?since=` names each author. */
  by: AgentPersonDto | null;
}

/** Review items of a file changed. */
export interface AgentReviewChangedEventDto {
  /** File whose items changed, or null for project-level items. */
  fileId: string | null;
}

/** One of the agent's proposals or suggestions changed state. */
export interface AgentProposalChangedEventDto {
  /** Proposal id. */
  proposalId: string;
  /** Suggestions whose state changed. */
  suggestionIds: string[];
  /** The reviewer's reason, on a rejection. */
  reason: UntrustedTextDto | null;
}

/** One of the agent's pending actions was decided or ran. */
export interface AgentPendingActionChangedEventDto {
  /** Pending action id. */
  pendingActionId: string;
  /** Its new state. */
  state: PendingActionState;
}

/** An editor asked the agent for something, by a mention or a task assignment. */
export interface AgentStreamRequestEventDto {
  /** The review item carrying the request. */
  reviewItemId: string;
  /** Who asked. */
  from: AgentPersonDto;
  /** The request text. */
  text: UntrustedTextDto;
}

/** The grant can no longer reach the project; the stream closes after this event. */
export interface AgentAccessRevokedEventDto {
  /** Why, from the published refusal reasons. */
  reason: AgentRefusalReason;
}

/** Each event name with its payload. */
export interface AgentStreamEventPayloads {
  /** Payload of `file-changed`. */
  'file-changed': AgentFileChangedEventDto;
  /** Payload of `review-changed`. */
  'review-changed': AgentReviewChangedEventDto;
  /** Payload of `proposal-changed`. */
  'proposal-changed': AgentProposalChangedEventDto;
  /** Payload of `pending-action-changed`. */
  'pending-action-changed': AgentPendingActionChangedEventDto;
  /** Payload of `request`. */
  request: AgentStreamRequestEventDto;
  /** Payload of `access-revoked`. */
  'access-revoked': AgentAccessRevokedEventDto;
}
