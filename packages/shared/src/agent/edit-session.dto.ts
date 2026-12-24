/** @file Agents' edit sessions, and what others changed meanwhile, on the agent interface. */
import { z } from 'zod';
import { AGENT_ACTIVITIES, type AgentActivity } from '@asciidocollab/primitives';
import { AGENT_LIST_MAX_LEN } from './common.dto';
import type { AgentPersonDto, UntrustedTextDto } from './common.dto';

const lineRangeSchema = z
  .tuple([z.number().int().min(1), z.number().int().min(1)])
  .refine(([from, to]) => from <= to, { error: 'The line range ends before it starts.' });

/** A region an agent claims in one of the session's files: a line range or a section. */
export const claimedRegionSchema = z.union([
  z.object({ fileId: z.uuid(), lines: lineRangeSchema }).strict(),
  z.object({ fileId: z.uuid(), section: z.string().min(1).max(256) }).strict(),
]);
/** A parsed region. */
export type ClaimedRegionInput = z.infer<typeof claimedRegionSchema>;

/** Body of `POST /agent/v1/projects/{p}/edit-sessions`. The server says how many files and regions one may hold. */
export const openEditSessionSchema = z
  .object({ files: z.array(z.uuid()).min(1).max(AGENT_LIST_MAX_LEN), regions: z.array(claimedRegionSchema).max(AGENT_LIST_MAX_LEN).default([]), activity: z.enum(AGENT_ACTIVITIES) })
  .strict();
/** A parsed opening. */
export type OpenEditSessionBody = z.infer<typeof openEditSessionSchema>;

/** Body of `PATCH /agent/v1/projects/{p}/edit-sessions/{id}`: `regions` replaces those the session has. */
export const updateEditSessionSchema = z
  .object({ regions: z.array(claimedRegionSchema).max(AGENT_LIST_MAX_LEN).optional(), activity: z.enum(AGENT_ACTIVITIES).optional() })
  .strict()
  .refine(({ regions, activity }) => regions !== undefined || activity !== undefined, { error: 'Name the regions or the activity.' });
/** A parsed change. */
export type UpdateEditSessionBody = z.infer<typeof updateEditSessionSchema>;

/** Both bodies as JSON Schema, for the agent interface's OpenAPI document. */
export function editSessionBodySchemas(): { opening: Record<string, unknown>; change: Record<string, unknown> } {
  return {
    opening: { ...z.toJSONSchema(openEditSessionSchema, { io: 'input' }) },
    change: { ...z.toJSONSchema(updateEditSessionSchema, { io: 'input' }) },
  };
}

/** Answer to an opening. */
export interface OpenedEditSessionDto {
  /** Session id. */
  id: string;
  /** ISO time it ends without another request; every request of the agent starts the ten minutes again. */
  expiresAt: string;
  /** The version of each file from which on others' changes are reported. */
  files: { fileId: string; version: number }[];
}

/** Answer to a change of a session. */
export interface EditSessionDto {
  /** Session id. */
  id: string;
  /** What the agent says it does. */
  activity: AgentActivity;
  /** ISO time it ends without another request. */
  expiresAt: string;
}

/** The agent that holds a region, by display names. */
export interface ClaimHolderDto extends AgentPersonDto {
  /** Always an agent: a person never claims. */
  kind: 'agent';
  /** Name of the person it works for. */
  onBehalfOf: string;
}

/** A change someone else made to a file of an open session, reported with every answer. */
export interface ConcurrentChangeDto {
  /** Project the file is in. */
  projectId: string;
  /** The file. */
  fileId: string;
  /** Its path now, or null when it is gone. */
  path: string | null;
  /** True when the agent can no longer reach the file. */
  gone: boolean;
  /** Who made it, or null when the file is to be read again because it changed too long ago to tell. */
  by: AgentPersonDto | null;
  /** ISO time of it, or null likewise. */
  at: string | null;
  /** First and last line as the file is now, or null likewise. */
  lines: [number, number] | null;
  /** Whether it reaches into a region the agent claimed. */
  overlapsClaim: boolean;
}

/** One change of `GET …/files/{f}/changes?since=`. */
export interface FileRevisionDto {
  /** Who made it. */
  by: AgentPersonDto;
  /** ISO time of it. */
  at: string;
  /** First and last line as the file is now. */
  lines: [number, number];
  /** What those lines say now. */
  text: UntrustedTextDto;
}

/** Answer of `GET …/files/{f}/changes?since=`. */
export interface FileRevisionsDto {
  /** The version asked about. */
  from: number;
  /** The version the file is at now. */
  to: number;
  /** Others' changes in between, joined where they touch. */
  revisions: FileRevisionDto[];
}

/** Answer of `GET …/files/{f}/presence`: display names only. */
export interface FilePresenceDto {
  /** The people who have the file open, with the line their cursor is in, or null. */
  people: (AgentPersonDto & { line: number | null })[];
  /** The agents that work on it, with the regions they claimed. */
  agents: (ClaimHolderDto & { activity: AgentActivity; claims: { lines: [number, number]; until: string }[] })[];
}
