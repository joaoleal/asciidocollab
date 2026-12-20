/** @file Proposals, suggestions, direct edit batches and the reviewer's decisions on the wire. */
import { z } from 'zod';
import { SUGGESTION_OPERATIONS, type SuggestionOperation, type SuggestionOutcome } from '@asciidocollab/primitives';
import type { AgentPersonDto, UntrustedTextDto } from './common.dto';

const uuidSchema = z.uuid();
const isoTimeSchema = z.iso.datetime({ offset: true });

/** Longest anchor, expected or replacement text one change may carry, in characters. */
export const AGENT_CHANGE_TEXT_MAX_LEN = 262_144;

/**
 * Where a change applies: an inclusive 1-based line range, a section id, or the n-th occurrence of a text.
 * Each form is resolved against the live document and checked with the change's `expected` text.
 */
export const textAnchorSchema = z.union([
  z
    .object({
      lines: z
        .tuple([z.number().int().min(1), z.number().int().min(1)])
        .refine(([from, to]) => from <= to, { error: 'The line range ends before it starts.' }),
    })
    .strict(),
  z.object({ section: z.string().min(1).max(256) }).strict(),
  z
    .object({ occurrence: z.object({ text: z.string().min(1).max(4096), n: z.number().int().min(1) }).strict() })
    .strict(),
]);
/** A parsed anchor. */
export type TextAnchorInput = z.infer<typeof textAnchorSchema>;

/** One suggestion of an agent's proposal. */
export const proposedSuggestionSchema = z
  .object({
    fileId: uuidSchema,
    anchor: textAnchorSchema,
    expected: z.string().max(AGENT_CHANGE_TEXT_MAX_LEN),
    op: z.enum(SUGGESTION_OPERATIONS),
    text: z.string().max(AGENT_CHANGE_TEXT_MAX_LEN).optional(),
    stagedAssetId: uuidSchema.optional(),
    rationale: z.string().max(4000).optional(),
  })
  .strict();

/** Body of `POST /agent/v1/projects/{p}/proposals`: anchors are checked before anything is stored. */
export const agentProposalSchema = z
  .object({
    title: z.string().min(1).max(200),
    rationale: z.string().min(1).max(4000),
    answersThreadId: uuidSchema.optional(),
    suggestions: z.array(proposedSuggestionSchema).min(1),
  })
  .strict();
/** A parsed proposal. */
export type AgentProposalInput = z.infer<typeof agentProposalSchema>;

/** How a batch lands: all changes or none, or every clean change. */
export const DIRECT_EDIT_MODES = ['atomic', 'partial'] as const;
/** One batch mode. */
export type DirectEditMode = (typeof DIRECT_EDIT_MODES)[number];

/**
 * Body of `POST /agent/v1/projects/{p}/files/{f}/edits`. The change-count and byte limits are instance
 * settings, so the route checks them before any work; this schema checks only the shape.
 */
export const directEditBatchSchema = z
  .object({
    baseVersion: z.number().int().nonnegative(),
    mode: z.enum(DIRECT_EDIT_MODES),
    edits: z
      .array(
        z
          .object({
            anchor: textAnchorSchema,
            expected: z.string().max(AGENT_CHANGE_TEXT_MAX_LEN),
            replacement: z.string().max(AGENT_CHANGE_TEXT_MAX_LEN),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();
/** A parsed edit batch. */
export type DirectEditBatchInput = z.infer<typeof directEditBatchSchema>;

/** One suggestion as reviewers and its agent see it. */
export interface SuggestionDto {
  /** Suggestion id (a review item). */
  id: string;
  /** The proposal it belongs to. */
  proposalId: string;
  /** File it changes. */
  fileId: string;
  /** What it does. */
  op: SuggestionOperation;
  /** Whether it can still be accepted. */
  outcome: SuggestionOutcome;
  /** The text it expects at its place. */
  expected: UntrustedTextDto;
  /** The text it puts there, absent for a deletion or a binary change. */
  text: UntrustedTextDto | null;
  /** Why the agent suggests it. */
  rationale: UntrustedTextDto | null;
  /** Who proposed it. */
  author: AgentPersonDto;
  /** ISO creation time. */
  createdAt: string;
  /** ISO version stamp the reviewer sends back with a decision. */
  updatedAt: string;
}

/** One reviewed item and the version the reviewer saw. */
const decidedItemSchema = z.object({ id: uuidSchema, updatedAt: isoTimeSchema }).strict();

/** Body of `POST /projects/:projectId/suggestions/accept`: exactly the suggestions the reviewer saw. */
export const decideSuggestionsSchema = z.object({ items: z.array(decidedItemSchema).min(1).max(200) }).strict();
/** A parsed accept request. */
export type DecideSuggestionsInput = z.infer<typeof decideSuggestionsSchema>;

/** Body of `POST /projects/:projectId/suggestions/reject`; the reason reaches the agent. */
export const rejectSuggestionsSchema = z
  .object({ items: z.array(decidedItemSchema).min(1).max(200), reason: z.string().max(1000).optional() })
  .strict();
/** A parsed reject request. */
export type RejectSuggestionsInput = z.infer<typeof rejectSuggestionsSchema>;

/** A half-open character range in a document. */
export interface CharacterRangeDto {
  /** First character offset. */
  from: number;
  /** Offset just past the last character. */
  to: number;
}

const characterRangeSchema = z
  .object({ from: z.number().int().nonnegative(), to: z.number().int().nonnegative() })
  .strict()
  .refine(({ from, to }) => from <= to, { error: 'The range ends before it starts.' });

/** Body of `POST /projects/:projectId/suggestions/undo-accept`: the changes the accept notice reported. */
export const undoAcceptSuggestionsSchema = z
  .object({
    changes: z
      .array(
        z
          .object({
            fileId: uuidSchema,
            range: characterRangeSchema,
            expected: z.string().max(AGENT_CHANGE_TEXT_MAX_LEN),
            replacement: z.string().max(AGENT_CHANGE_TEXT_MAX_LEN),
          })
          .strict(),
      )
      .min(1)
      .max(200),
  })
  .strict();
/** A parsed undo request. */
export type UndoAcceptSuggestionsInput = z.infer<typeof undoAcceptSuggestionsSchema>;

/** Result of an accept: what landed (kept in the browser for Undo), what was outdated, what was skipped. */
export interface AcceptSuggestionsResultDto {
  /** Suggestions applied, with where they landed and the text they replaced. */
  accepted: { id: string; fileId: string; range: CharacterRangeDto; replaced: string }[];
  /** Suggestions whose expected text no longer matched, with the text now there. */
  outdated: { id: string; current: string | null }[];
  /** Suggestions not attempted because they changed since the reviewer saw them or are gone. */
  skipped: { id: string; reason: 'changed' | 'missing' }[];
}
