/** @file Connected-agent wire shapes of the account page and of `GET /agent/v1/me`. */
import { z } from 'zod';
import {
  AGENT_SCOPES,
  type AgentActivity,
  type AgentGrantPauseReason,
  type AgentGrantRevokedReason,
  type AgentGrantState,
  type AgentScope,
} from '@asciidocollab/primitives';
import { AGENT_LIST_MAX_LEN } from './common.dto';

/** One project a grant reaches, as listed on the account page. */
export interface AgentGrantProjectDto {
  /** Project id. */
  id: string;
  /** Project name at the time of the listing. */
  name: string;
}

/** Daily and per-project limits of one grant, with today's use. */
export interface AgentGrantQuotaDto {
  /** Writes allowed per UTC day. */
  editsPerDay: number;
  /** Writes used so far today (UTC). */
  editsUsedToday: number;
  /** Open suggestions the agent may hold in one project. */
  openSuggestionsPerProject: number;
  /** Suggestions one proposal may carry. */
  suggestionsPerProposal: number;
}

/** One connected agent as its user sees it. */
export interface AgentGrantDto {
  /** Grant id. */
  id: string;
  /** Name of the client the agent runs in. */
  clientName: string;
  /** Lifecycle state. */
  state: AgentGrantState;
  /** Why the grant is paused, when it is. */
  pauseReason: AgentGrantPauseReason | null;
  /** Why the grant was revoked, when it was. */
  revokedReason: AgentGrantRevokedReason | null;
  /** Scopes the user delegated. */
  scopes: AgentScope[];
  /** Path patterns limiting the files the agent sees; empty means every file. */
  paths: string[];
  /** Whether editors of the grant's projects may send the agent requests. */
  allowRequestsFromEditors: boolean;
  /** First page of the projects the grant still reaches. */
  projects: AgentGrantProjectDto[];
  /** Total number of projects the grant still reaches. */
  projectCount: number;
  /** ISO time the grant ends. */
  expiresAt: string;
  /** ISO time of the agent's last request. */
  lastUsedAt: string;
  /** What the agent last said it is doing, when it holds an edit session. */
  activity: AgentActivity | null;
  /** Limits and today's use. */
  quota: AgentGrantQuotaDto;
  /** ISO version stamp; revoke-all sends it back so a changed grant is never revoked unseen. */
  updatedAt: string;
}

const isoTimeSchema = z.iso.datetime({ offset: true });
const uuidSchema = z.uuid();

/** Body of `PATCH /auth/me/agents/:grantId`: every member only narrows what the grant already allows. */
export const narrowAgentGrantSchema = z
  .object({
    projects: z.array(uuidSchema).min(1).max(AGENT_LIST_MAX_LEN).optional(),
    scopes: z.array(z.enum(AGENT_SCOPES)).min(1).max(AGENT_SCOPES.length).optional(),
    paths: z.array(z.string().min(1).max(512)).max(50).optional(),
    expiresAt: isoTimeSchema.optional(),
    allowRequestsFromEditors: z.boolean().optional(),
  })
  .strict();
/** A parsed grant narrowing. */
export type NarrowAgentGrantInput = z.infer<typeof narrowAgentGrantSchema>;

/** Body of `POST /auth/me/agents/revoke-all`: exactly the grants the user saw, each with the version shown. */
export const revokeAllAgentGrantsSchema = z
  .object({
    grants: z.array(z.object({ id: uuidSchema, updatedAt: isoTimeSchema }).strict()).min(1).max(1000),
  })
  .strict();
/** A parsed revoke-all request. */
export type RevokeAllAgentGrantsInput = z.infer<typeof revokeAllAgentGrantsSchema>;
