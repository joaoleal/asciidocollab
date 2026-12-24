/** @file What a person sees of one of their agents' work, and the list they decline as a whole. */
import { z } from 'zod';
import type { SuggestionOperation } from '@asciidocollab/primitives';
import type { ActiveProjectAgentDto } from './policy.dto';

/** One recorded action of an agent, or of its user on it. */
export interface AgentActivityEntryDto {
  /** Record id. */
  id: string;
  /** What was done, as an audit action such as `agent.proposed`. */
  action: string;
  /** ISO time it was recorded. */
  at: string;
  /** Who acted: the agent, its user, or the system, such as pausing it at a limit. */
  by: 'agent' | 'user' | 'system';
  /** The project's name, or null outside any project or once it was deleted. */
  projectName: string | null;
  /** The kind of read, such as `search`, or null. */
  operation: string | null;
  /** The file it was about, or null when there is none or it is gone. */
  path: string | null;
  /** What the agent asked a person to decide, in one line, or null. Untrusted plain text. */
  request: string | null;
  /** Why it was refused, rejected or paused, or null. */
  reason: string | null;
}

/** Answer of `GET /auth/me/agents/:grantId/activity`. */
export interface AgentActivityPageDto {
  /** The entries, newest first. */
  data: AgentActivityEntryDto[];
  /** How many entries there are across every page. */
  total: number;
  /** Cursor of the next page, or null on the last. */
  nextCursor: string | null;
  /** What the agent is doing now, per project; empty after the first page. */
  now: { projectName: string; agent: ActiveProjectAgentDto }[];
  /** Where it has the most suggestions waiting; null when none waits, and after the first page. */
  mostOpenSuggestions: { projectName: string; count: number } | null;
}

/** Something an agent proposed, as the person about to decline it recognises it. Its texts are untrusted plain text. */
export type AgentWaitingItemDto = {
  /** Item id. */
  id: string;
  /** ISO version stamp, sent back to decline it. */
  updatedAt: string;
  /** The project it would change. */
  projectName: string;
} & (
  | {
      kind: 'suggestion';
      /** The file, or null once it is gone. */
      filePath: string | null;
      /** The 1-based line it was last seen at, or null. */
      line: number | null;
      /** What it does. */
      operation: SuggestionOperation;
      /** The start of the text it changes, or null. */
      before: string | null;
      /** The start of the new text, or null. */
      after: string | null;
    }
  | {
      kind: 'pending-action';
      /** Lines naming exactly what it does. */
      effects: string[];
    }
);

/** Answer of `GET /auth/me/agents/:grantId/waiting`. */
export interface AgentWaitingItemsDto {
  /** The agent's name: untrusted plain text. */
  agentName: string;
  /** The member it acts for. */
  userName: string;
  /** The items. */
  data: AgentWaitingItemDto[];
  /** How many wait; more than `data` holds when there are too many to decline at once. */
  total: number;
}

/** Most items one decline-all may list. */
export const DECLINE_ALL_ITEMS_MAX = 5000;

/** Body of `POST /auth/me/agents/:grantId/decline-all`: exactly what the person was shown, each item with its version. */
export const declineAllForAgentSchema = z
  .object({
    items: z
      .array(
        z
          .object({ id: z.uuid(), kind: z.enum(['suggestion', 'pending-action']), updatedAt: z.iso.datetime({ offset: true }) })
          .strict(),
      )
      .min(1)
      .max(DECLINE_ALL_ITEMS_MAX),
    projectId: z.uuid().optional(),
  })
  .strict();
/** A parsed decline-all request. */
export type DeclineAllForAgentBody = z.infer<typeof declineAllForAgentSchema>;

/** Answer of a decline-all. */
export interface DeclineAllForAgentResultDto {
  /** Suggestions rejected. */
  suggestions: number;
  /** Actions rejected. */
  pendingActions: number;
}
