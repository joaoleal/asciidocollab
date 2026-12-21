import { randomUUID } from 'node:crypto';
import { withUnixLineEndings, type TextRange } from '@asciidocollab/asciidoc-core';
import type { Document } from '../../entities/document';
import type { FileNode } from '../../entities/file-node';
import { ReviewComment } from '../../entities/review-comment';
import { ValidationError } from '../../errors/common/validation-error';
import { CollaborativeDocumentUnavailableError } from '../../errors/content/collaborative-document-unavailable';
import { AnchorsChangedError, type ChangedAnchor } from '../../errors/review/anchors-changed';
import type { CollaborativeDocumentService, EditAnchor, FollowingRange } from '../../ports/storage/collaborative-document-service';
import type { TextEdit } from '../../text/carry-over';
import { changedRegions, resolveTextAnchor } from '../../text/text-anchor';
import type { Result } from '../../types/result';
import { Timestamps } from '../../value-objects/common/timestamps';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProposalId } from '../../value-objects/ids/proposal-id';
import { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { ReviewAnchor } from '../../value-objects/review/review-anchor';
import { SUGGESTION_TEXT_MAX_BYTES } from '../../value-objects/review/suggestion-details';
import { outlineOf, type OutlineSection } from './get-file-outline';

/** How much text around a passage is kept with it, in characters, as for a comment made in the editor. */
const QUOTE_CONTEXT_LENGTH = 32;

/** Reads made before giving up on a document whose history does not reach back to what was just read. */
const MAX_ATTEMPTS = 3;

/** The operations an agent can propose on a text file. */
export type ProposedOperation = 'REPLACE' | 'INSERT' | 'DELETE';

/** One change an agent proposes to a text file. */
export interface ProposedChange {
  /** The file. */
  readonly fileNodeId: FileNodeId;
  /** Where; an insertion goes right behind it. */
  readonly anchor: EditAnchor;
  /** The text the agent read there. */
  readonly expected: string;
  /** What to do there. */
  readonly operation: ProposedOperation;
  /** The new text; null for a deletion. */
  readonly text: string | null;
  /** Why, when it needs a reason of its own. */
  readonly rationale: string | null;
}

/** A proposed change with the text file it names. */
export interface TargetedChange {
  /** Its position in the request. */
  readonly index: number;
  /** The change. */
  readonly change: ProposedChange;
  /** The file it names. */
  readonly file: FileNode;
  /** The file's live document. */
  readonly document: Document;
}

/** Who the suggestions come from and what they belong to. */
export interface SuggestionOrigin {
  /** The member the agent acts for. */
  readonly authorId: UserId;
  /** The grant it acts under. */
  readonly grantId: AgentGrantId;
  /** The proposal they are part of. */
  readonly proposalId: ProposalId | null;
  /** The comment or task they answer. */
  readonly answersThreadId: ReviewCommentId | null;
  /** The member who asked for them. */
  readonly requestedById: UserId | null;
}

/** Why changes cannot become suggestions. */
export type DraftError = AnchorsChangedError | CollaborativeDocumentUnavailableError | ValidationError;

/** One separate change in a document, ready to be anchored. */
interface Region {
  readonly target: TargetedChange;
  readonly edit: TextEdit;
  readonly gone: string;
}

/**
 * Checks what can be checked without reading the document.
 *
 * @param change - The change as the agent sent it.
 * @returns What is wrong with it, or null.
 */
export function proposedChangeProblem(change: ProposedChange): string | null {
  if (change.operation === 'DELETE') {
    if (change.text !== null) return 'A deletion carries no text';
    return change.expected === '' ? 'A deletion names the text it removes' : null;
  }
  if (change.text === null) return 'A replacement or insertion carries its text';
  if (change.operation === 'INSERT' && change.text === '') return 'An insertion carries its text';
  if (Buffer.byteLength(change.text, 'utf8') > SUGGESTION_TEXT_MAX_BYTES) return 'A suggestion text must not exceed 256 KiB';
  return null;
}

/** Splits a change into the separate regions it touches, in the coordinates of the whole text. */
function regionsOf({ operation, expected, text }: ProposedChange, range: TextRange): TextEdit[] {
  const insert = withUnixLineEndings(text ?? '');
  if (operation === 'INSERT') return [{ from: range.to, to: range.to, insert }];
  if (operation === 'DELETE') return [{ from: range.from, to: range.to, insert: '' }];
  const before = withUnixLineEndings(expected);
  return changedRegions(before, insert).map((edit) => {
    // The line break both texts end with is no part of the change: whoever types behind the line leaves it alone.
    const shared = edit.to - edit.from > 1 && edit.insert.length > 1 && before[edit.to - 1] === '\n' && edit.insert.endsWith('\n') ? 1 : 0;
    return { from: edit.from + range.from, to: edit.to - shared + range.from, insert: edit.insert.slice(0, edit.insert.length - shared) };
  });
}

/** The id of the innermost section a line is in. */
function sectionAt(sections: readonly OutlineSection[], line: number): string | null {
  return sections.findLast(({ lines }) => lines.from <= line && line <= lines.to)?.id ?? null;
}

/** Builds the stored suggestion of one anchored region. */
function suggestionOf(
  region: Region,
  text: string,
  sections: readonly OutlineSection[],
  relativePos: FollowingRange,
  origin: SuggestionOrigin,
  now: Date,
): ReviewComment {
  const { from, to, insert } = region.edit;
  const lineHint = text.slice(0, from).split('\n').length;
  const quote = {
    prefix: text.slice(Math.max(0, from - QUOTE_CONTEXT_LENGTH), from),
    exact: region.gone,
    suffix: text.slice(to, to + QUOTE_CONTEXT_LENGTH),
  };
  const replacementOperation = from === to ? 'INSERT' : 'REPLACE';
  return new ReviewComment(
    ReviewCommentId.create(randomUUID()),
    region.target.file.projectId,
    region.target.document.id,
    null,
    'suggestion',
    region.target.change.rationale ?? '',
    origin.authorId,
    null,
    null,
    null,
    null,
    null,
    new ReviewAnchor(relativePos, quote, lineHint, sectionAt(sections, lineHint)),
    new Timestamps(now, now),
    {
      operation: insert === '' ? 'DELETE' : replacementOperation,
      text: insert === '' ? null : insert,
      assetId: null,
      targetPath: null,
      targetFileNodeId: null,
      baseAssetSha256: null,
      outcome: 'OPEN',
      rejectReason: null,
      proposalId: origin.proposalId,
      grantId: origin.grantId,
      answersThreadId: origin.answersThreadId,
      requestedById: origin.requestedById,
    },
  );
}

/** What one document's changes became. */
type DocumentDraft = { readonly suggestions: ReviewComment[] } | { readonly changed: ChangedAnchor[] };

/** Finds each change's place in the text and the regions it touches there, or that the text is another by now. */
function locate(text: string, fileId: string, targets: readonly TargetedChange[]): { regions: Region[]; changed: ChangedAnchor[] } {
  const regions: Region[] = [];
  const changed: ChangedAnchor[] = [];
  for (const target of targets) {
    const range = resolveTextAnchor(text, target.change.anchor, () => outlineOf(fileId, text));
    const current = range === null ? null : text.slice(range.from, range.to);
    if (range === null || current !== withUnixLineEndings(target.change.expected)) {
      changed.push({ index: target.index, current });
      continue;
    }
    for (const edit of regionsOf(target.change, range)) regions.push({ target, edit, gone: text.slice(edit.from, edit.to) });
  }
  return { regions, changed };
}

/** Drafts the suggestions of one document, reading again when its history starts later than the read. */
async function draftDocument(
  collaboration: CollaborativeDocumentService,
  targets: readonly TargetedChange[],
  origin: SuggestionOrigin,
  now: Date,
): Promise<Result<DocumentDraft, DraftError>> {
  const [{ file, document }] = targets;
  const key = { projectId: file.projectId, yjsStateId: document.yjsStateId };
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const read = await collaboration.readVersioned(key);
    if (!read.success) return read;
    const text = read.value.content ?? '';
    const { regions, changed } = locate(text, file.id.value, targets);
    if (changed.length > 0) return { success: true, value: { changed } };
    const idle = targets.find((target) => !regions.some((region) => region.target === target));
    if (idle !== undefined) return { success: false, error: new ValidationError(`Suggestion ${idle.index} changes nothing`) };

    const anchored = await collaboration.anchorPlaces({
      document: key,
      baseVersion: read.value.version,
      places: regions.map(({ edit, gone }) => ({ from: edit.from, to: edit.to, expected: gone })),
    });
    if (!anchored.success) return anchored;
    if (anchored.value.kind === 'too_old') continue;
    const sections = outlineOf(file.id.value, text);
    const suggestions: ReviewComment[] = [];
    for (const [index, place] of anchored.value.places.entries()) {
      const region = regions[index];
      if (place.status === 'anchored') suggestions.push(suggestionOf(region, text, sections, place.anchor, origin, now));
      else changed.push({ index: region.target.index, current: place.current });
    }
    return { success: true, value: changed.length > 0 ? { changed } : { suggestions } };
  }
  return { success: false, error: new CollaborativeDocumentUnavailableError() };
}

/**
 * Turns proposed changes into suggestions anchored in their live documents: each separate region a
 * change touches becomes one suggestion. Every place is checked against the current text first, across
 * all files, and nothing comes of it unless all of them fit.
 *
 * @param collaboration - The live documents.
 * @param targets - The changes with their files.
 * @param origin - Who they come from.
 * @param now - When they are made.
 * @returns The suggestions in the order of the changes, not stored yet; or every change that does not
 *   fit with the text now there; or that a change does nothing; or that the live side cannot answer.
 * @throws {Error} Only on a programming error.
 */
export async function draftSuggestions(
  collaboration: CollaborativeDocumentService,
  targets: readonly TargetedChange[],
  origin: SuggestionOrigin,
  now: Date,
): Promise<Result<ReviewComment[], DraftError>> {
  const byDocument = new Map<string, TargetedChange[]>();
  for (const target of targets) {
    byDocument.set(target.document.id.value, [...(byDocument.get(target.document.id.value) ?? []), target]);
  }
  const suggestions: ReviewComment[] = [];
  const changed: ChangedAnchor[] = [];
  for (const documentTargets of byDocument.values()) {
    const draft = await draftDocument(collaboration, documentTargets, origin, now);
    if (!draft.success) return draft;
    if ('changed' in draft.value) changed.push(...draft.value.changed);
    else suggestions.push(...draft.value.suggestions);
  }
  if (changed.length > 0) {
    // Two regions of one change may both have moved; the change is named once.
    const byIndex = new Map(changed.toReversed().map((change) => [change.index, change]));
    return { success: false, error: new AnchorsChangedError([...byIndex.values()].toSorted((a, b) => a.index - b.index)) };
  }
  return { success: true, value: suggestions };
}
