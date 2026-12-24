/** @file What an agent reads of comments, tasks and suggestions, and how it replies. */
import { z } from 'zod';
import type { SuggestionOperation } from '@asciidocollab/primitives';
import { REVIEW_BODY_MAX_LEN } from '../review/constants';
import type { ReviewItemKind } from '../review/enums';
import type { AgentPersonDto, UntrustedTextDto } from './common.dto';

/** Most people and agents one comment or reply may name. */
export const REVIEW_MENTIONS_MAX = 20;

/** Body of `POST /agent/v1/projects/{p}/review-items/{id}/replies`; names are the display names the agent read. */
export const agentReplySchema = z
  .object({
    body: z.string().min(1).max(REVIEW_BODY_MAX_LEN),
    mentions: z
      .array(z.object({ displayName: z.string().min(1).max(256), kind: z.enum(['person', 'agent']) }).strict())
      .max(REVIEW_MENTIONS_MAX)
      .optional(),
  })
  .strict();
/** A parsed reply of an agent. */
export type AgentReplyInput = z.infer<typeof agentReplySchema>;

/** One comment, task, suggestion or reply as an agent reads it. */
export interface AgentReviewEntryDto {
  /** Its id. */
  id: string;
  /** What was written. */
  body: UntrustedTextDto;
  /** Who wrote it. */
  author: AgentPersonDto;
  /** Whether the reading agent wrote it. */
  own: boolean;
  /** Whether it asks the reading agent for work, by somebody who may. */
  asksYou: boolean;
  /** ISO creation time. */
  createdAt: string;
}

/** The first item of a thread with its replies. */
export interface AgentReviewItemDto extends AgentReviewEntryDto {
  /** What it is. */
  kind: ReviewItemKind;
  /** `open` or `resolved` for a comment, a task's status, `open` or `outdated` for a suggestion. */
  state: 'open' | 'in_progress' | 'resolved' | 'wontfix' | 'outdated';
  /** The file it is on, with a null id for the file a suggestion would create; null for an own suggestion whose file is gone. */
  file: { id: string | null; path: string } | null;
  /** The 1-based line it was last seen at, or null. */
  line: number | null;
  /** The passage it is about, or null. */
  quoted: UntrustedTextDto | null;
  /** Who a task is assigned to, or null. */
  assignee: AgentPersonDto | null;
  /** Whether the task is assigned to the reading agent. */
  assignedToYou: boolean;
  /** What a suggestion does, or null for a comment or task. */
  change: { op: SuggestionOperation; text: UntrustedTextDto | null } | null;
  /** The comment or task a suggestion answers, or null. */
  answersThreadId: string | null;
  /** ISO version stamp. */
  updatedAt: string;
  /** The replies, oldest first. */
  replies: AgentReviewEntryDto[];
}

/** What a person decided about one of the reading agent's suggestions. */
export interface AgentSuggestionDecisionDto {
  /** The id its proposal was answered with; the suggestion itself is gone. */
  id: string;
  /** What was decided. */
  decision: 'accepted' | 'rejected';
  /** Why it was rejected, when the person said so. */
  reason: UntrustedTextDto | null;
  /** ISO time of the decision. */
  decidedAt: string;
}
