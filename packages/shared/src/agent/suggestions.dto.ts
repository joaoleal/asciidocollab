/** @file Proposals, suggestions, direct edit batches and the reviewer's decisions on the wire. */
import { z } from 'zod';
import type { SuggestionOperation, SuggestionOutcome } from '@asciidocollab/primitives';
import { agentReplySchema } from './review-items.dto';
import type { EditConflictDto } from './problem.dto';
import { AGENT_LIST_MAX_LEN } from './common.dto';
import type { AgentPersonDto, UntrustedTextDto } from './common.dto';

const uuidSchema = z.uuid();
const isoTimeSchema = z.iso.datetime({ offset: true });

/** Longest anchor, expected or replacement text one change may carry, in characters. */
export const AGENT_CHANGE_TEXT_MAX_LEN = 262_144;

/**
 * A text of a change. Half a character is refused: a document cannot hold one, and would replace it with
 * another character.
 *
 * @param max - Its longest length in characters.
 * @returns The schema.
 */
const changeText = (max: number) => z.string().max(max).refine((text) => text.isWellFormed(), { error: 'The text ends or starts inside a character.' });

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
    .object({ occurrence: z.object({ text: changeText(4096).min(1), n: z.number().int().min(1) }).strict() })
    .strict(),
]);
/** A parsed anchor. */
export type TextAnchorInput = z.infer<typeof textAnchorSchema>;

/** Longest project path a suggestion about a whole file names, in characters. */
export const AGENT_SUGGESTION_PATH_MAX_LEN = 4096;

/** A project path inside the grant, such as `images/diagram.png`. */
const projectPathSchema = z.string().min(1).max(AGENT_SUGGESTION_PATH_MAX_LEN);

/** Why one change is suggested, when it needs a reason of its own. */
const rationaleSchema = z.string().max(4000).optional();

/** A change of a passage of a text file, anchored and checked against the text the agent read. */
export const proposedTextChangeSchema = z
  .object({
    fileId: uuidSchema,
    anchor: textAnchorSchema,
    expected: changeText(AGENT_CHANGE_TEXT_MAX_LEN),
    op: z.enum(['REPLACE', 'INSERT', 'DELETE']),
    text: changeText(AGENT_CHANGE_TEXT_MAX_LEN).optional(),
    rationale: rationaleSchema,
  })
  .strict();
/** A parsed change of text. */
export type ProposedTextChangeInput = z.infer<typeof proposedTextChangeSchema>;

/**
 * One suggestion of an agent's proposal, by what it does: a change of text, a new text file, a new binary
 * file from a staged one, or new bytes for a binary file from a staged one, made against the digest the
 * agent last read.
 */
export const proposedSuggestionSchema = z.discriminatedUnion('op', [
  proposedTextChangeSchema,
  z.object({ op: z.literal('CREATE_FILE'), path: projectPathSchema, text: changeText(AGENT_CHANGE_TEXT_MAX_LEN), rationale: rationaleSchema }).strict(),
  z.object({ op: z.literal('ADD_BINARY'), path: projectPathSchema, stagedAssetId: uuidSchema, rationale: rationaleSchema }).strict(),
  z
    .object({
      op: z.literal('REPLACE_BINARY'),
      fileId: uuidSchema,
      stagedAssetId: uuidSchema,
      baseSha256: z.string().regex(/^[0-9a-f]{64}$/),
      rationale: rationaleSchema,
    })
    .strict(),
]);
/** A parsed suggestion of a proposal. */
export type ProposedSuggestionInput = z.infer<typeof proposedSuggestionSchema>;

/** Body of `POST /agent/v1/projects/{p}/proposals`: anchors are checked before anything is stored. */
export const agentProposalSchema = z
  .object({
    title: z.string().min(1).max(200),
    rationale: z.string().min(1).max(4000),
    answersThreadId: uuidSchema.optional(),
    suggestions: z.array(proposedSuggestionSchema).min(1).max(AGENT_LIST_MAX_LEN),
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
    mode: z.enum(DIRECT_EDIT_MODES).default('atomic'),
    edits: z
      .array(
        z
          .object({
            anchor: textAnchorSchema,
            expected: changeText(AGENT_CHANGE_TEXT_MAX_LEN),
            replacement: changeText(AGENT_CHANGE_TEXT_MAX_LEN),
          })
          .strict(),
      )
      .min(1)
      .max(AGENT_LIST_MAX_LEN),
  })
  .strict();
/** A parsed edit batch. */
export type DirectEditBatchInput = z.infer<typeof directEditBatchSchema>;

/** The body of a direct edit as JSON Schema, for the agent interface's OpenAPI document. */
export function directEditBodySchema(): Record<string, unknown> {
  return { ...z.toJSONSchema(directEditBatchSchema, { io: 'input' }) };
}

/** Answer to a direct edit that changed the document. */
export interface DirectEditResultDto {
  /** The file's version now. */
  version: number;
  /** Positions of the changes that were made, in the request's `edits`. */
  applied: number[];
  /** In `partial` mode, the changes that did not fit; absent when all did. */
  conflicts?: EditConflictDto[];
}

/** Answer to a direct edit a person must approve first; the document is as it was. */
export interface PendingEditResultDto {
  /** What waits for the decision. */
  pendingActionId: string;
  /** In `partial` mode, the changes that did not fit and are not part of it; absent when all did. */
  conflicts?: EditConflictDto[];
}

/** The proposal a suggestion came with, as its reviewers read it: untrusted plain text. */
export interface SuggestionProposalDto {
  /** Proposal id. */
  id: string;
  /** What it is about. */
  title: UntrustedTextDto;
  /** Why the agent proposes it. */
  rationale: UntrustedTextDto;
}

/** The new image a binary suggestion brings, shown beside the one it replaces. */
export interface SuggestionImageDto {
  /** What the new image is, such as `image/png`. */
  mediaType: string;
  /** The file whose image it replaces, served at `…/assets/{id}`; null when it adds a file. */
  replacedFileId: string | null;
}

/** One suggestion as reviewers see it. */
export interface SuggestionDto {
  /** Suggestion id (a review item). */
  id: string;
  /** The proposal it belongs to; null for a person's own suggestion. */
  proposal: SuggestionProposalDto | null;
  /** The grant of the agent that made it, to filter by; null for a person's own. */
  grantId: string | null;
  /** File it changes; null once that file is gone, and for a file it would create. */
  fileId: string | null;
  /** The file's project path, or the path of the file it would create; null once that file is gone. */
  filePath: string | null;
  /** The 1-based line it was last seen at, or null. */
  line: number | null;
  /** What it does. */
  op: SuggestionOperation;
  /** Whether it can still be accepted. */
  outcome: SuggestionOutcome;
  /** The text it expects at its place; empty for an insertion. */
  expected: UntrustedTextDto;
  /** The text it puts there, or a new text file's whole text; null for a deletion or a binary change. */
  text: UntrustedTextDto | null;
  /** The new image a binary change brings, served at `…/suggestions/{id}/image`; null for any other change. */
  image: SuggestionImageDto | null;
  /** Why it is suggested, or null when only the proposal says so. */
  rationale: UntrustedTextDto | null;
  /** Who made it. */
  author: AgentPersonDto;
  /** The member the agent acts for; null for a person's own suggestion. */
  actsFor: string | null;
  /** The member who asked the agent for it, or null. */
  askedBy: string | null;
  /** The comment or task it answers, or null. */
  answersThreadId: string | null;
  /** ISO creation time. */
  createdAt: string;
  /** ISO version stamp the reviewer sends back with a decision. */
  updatedAt: string;
}

/** Longest packed position of a passage, in base64 characters. */
const PACKED_POSITION_MAX_LEN = 4096;

/** A packed position pair in a shared document, opaque to everyone but the live side. */
const packedPositionSchema = z.base64().min(1).max(PACKED_POSITION_MAX_LEN);

/** Body of `POST /projects/:projectId/suggestions`: a change a person suggests to a passage they selected. */
export const createSuggestionSchema = z
  .object({
    fileId: uuidSchema,
    anchor: z
      .object({
        relPos: packedPositionSchema,
        quote: z
          .object({ prefix: z.string().max(256), exact: changeText(AGENT_CHANGE_TEXT_MAX_LEN), suffix: z.string().max(256) })
          .strict(),
        lineHint: z.number().int().min(1).optional(),
        sectionId: z.string().max(256).optional(),
      })
      .strict(),
    text: changeText(AGENT_CHANGE_TEXT_MAX_LEN),
    rationale: z.string().max(4000).optional(),
  })
  .strict();
/** A parsed suggestion of a person. */
export type CreateSuggestionInput = z.infer<typeof createSuggestionSchema>;

/** Most suggestions one decision may name. */
export const DECIDED_SUGGESTIONS_MAX = 200;

/** One reviewed item and the version the reviewer saw. */
const decidedItemSchema = z.object({ id: uuidSchema, updatedAt: isoTimeSchema }).strict();

/** Body of `POST /projects/:projectId/suggestions/accept`: exactly the suggestions the reviewer saw. */
export const decideSuggestionsSchema = z.object({ items: z.array(decidedItemSchema).min(1).max(DECIDED_SUGGESTIONS_MAX) }).strict();
/** A parsed accept request. */
export type DecideSuggestionsInput = z.infer<typeof decideSuggestionsSchema>;

/** Body of `POST /projects/:projectId/suggestions/reject`; the reason reaches the agent. */
export const rejectSuggestionsSchema = z
  .object({ items: z.array(decidedItemSchema).min(1).max(DECIDED_SUGGESTIONS_MAX), reason: z.string().max(1000).optional() })
  .strict();
/** A parsed reject request. */
export type RejectSuggestionsInput = z.infer<typeof rejectSuggestionsSchema>;

/**
 * Most UTF-8 bytes one undo request may take as JSON. The API refuses more, and the browser splits an undo to fit; a
 * single change, two texts of the longest length in any characters, always fits.
 */
export const UNDO_ACCEPT_BODY_MAX_BYTES = 8 * 1024 * 1024;

/** Body of `POST /projects/:projectId/suggestions/undo-accept`: the changes the accept notice reported. */
export const undoAcceptSuggestionsSchema = z
  .object({
    changes: z
      .array(
        z
          .object({
            fileId: uuidSchema,
            range: packedPositionSchema,
            expected: changeText(AGENT_CHANGE_TEXT_MAX_LEN),
            replacement: changeText(AGENT_CHANGE_TEXT_MAX_LEN),
          })
          .strict(),
      )
      .min(1)
      .max(DECIDED_SUGGESTIONS_MAX),
  })
  .strict();
/** A parsed undo request. */
export type UndoAcceptSuggestionsInput = z.infer<typeof undoAcceptSuggestionsSchema>;

/** A listed suggestion a decision left alone. */
export interface SkippedSuggestionDto {
  /** The suggestion. */
  id: string;
  /** Whether it is another version or being accepted by now, gone, or still open because its document could not be reached. */
  reason: 'changed' | 'missing' | 'unavailable';
}

/** Result of an accept: what landed (kept in the browser for Undo), what was outdated, what was skipped. */
export interface AcceptSuggestionsResultDto {
  /** Suggestions applied: where the text is now (opaque, sent back to undo), the text put there and the text it replaced. */
  accepted: { id: string; fileId: string; range: string; text: string; replaced: string }[];
  /** Files created or replaced; no undo takes them back, git keeps the history. */
  acceptedFiles: { id: string; fileId: string; path: string }[];
  /** Suggestions not applied, with the text now there; null when that is not known. */
  outdated: { id: string; current: string | null }[];
  /** Suggestions left alone because they changed since the reviewer saw them, are gone, or their document could not be reached. */
  skipped: SkippedSuggestionDto[];
}

/** Result of an undo. */
export interface UndoAcceptSuggestionsResultDto {
  /** How many changes were taken back. */
  undone: number;
  /** The others, by their position in the request: edited since, or with an unknown end. */
  left: { index: number; reason: 'changed' | 'unknown' }[];
}

/** Result of a rejection. */
export interface RejectSuggestionsResultDto {
  /** Suggestions rejected and gone. */
  rejected: string[];
  /** Suggestions left alone. */
  skipped: SkippedSuggestionDto[];
}

/** Body of `POST /agent/v1/projects/{p}/suggestions/withdraw`. */
export const withdrawSuggestionsSchema = z.object({ ids: z.array(uuidSchema).min(1).max(DECIDED_SUGGESTIONS_MAX) }).strict();
/** A parsed withdrawal. */
export type WithdrawSuggestionsInput = z.infer<typeof withdrawSuggestionsSchema>;

/** Result of a withdrawal. */
export interface WithdrawSuggestionsResultDto {
  /** Suggestions taken back. */
  withdrawn: string[];
  /** Suggestions that are decided, being accepted or not this agent's. */
  skipped: string[];
}

/** A stored suggestion as the agent that made it is told: one for each separate region its change touches. */
export interface StoredSuggestionDto {
  /** Suggestion id. */
  id: string;
  /** What it does. */
  op: SuggestionOperation;
  /** Its first line, 1-based. */
  line: number | null;
  /** The text it changes, empty for an insertion. */
  expected: UntrustedTextDto;
  /** ISO version stamp. */
  updatedAt: string;
}

/** Answer to a stored proposal. */
export interface AgentProposalResultDto {
  /** The proposal. */
  proposalId: string;
  /** Its suggestions. */
  suggestions: StoredSuggestionDto[];
}

/** The bodies of the agent interface's review writes as JSON Schema, for its OpenAPI document. */
export function agentReviewBodySchemas(): Record<'proposal' | 'replacement' | 'withdrawal' | 'reply', Record<string, unknown>> {
  return {
    proposal: { ...z.toJSONSchema(agentProposalSchema) },
    replacement: { ...z.toJSONSchema(proposedTextChangeSchema) },
    withdrawal: { ...z.toJSONSchema(withdrawSuggestionsSchema) },
    reply: { ...z.toJSONSchema(agentReplySchema) },
  };
}
