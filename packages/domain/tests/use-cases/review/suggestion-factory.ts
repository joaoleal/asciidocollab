import { randomUUID } from 'node:crypto';
import { DocumentId, ReviewAnchor, ReviewComment, ReviewCommentId, Timestamps } from '../../../src';
import type { ProjectId, SuggestionDetails, UserId } from '../../../src';

/** What a test says about a suggestion; everything else has a default. */
export interface SuggestionSpec extends Partial<SuggestionDetails> {
  /** Its id. */
  readonly id?: string;
  /** The project. */
  readonly projectId: ProjectId;
  /** The document, or null once its file is gone. */
  readonly documentId: DocumentId | null;
  /** The text it replaces. */
  readonly exact?: string;
  /** Its anchor's packed position. */
  readonly relPos?: Uint8Array;
  /** Its explanation. */
  readonly body?: string;
  /** Who made it, or whose agent did. */
  readonly authorId?: UserId | null;
  /** When it was made. */
  readonly at?: Date;
}

/** Builds an open replacement of a passage, changed as the test says. */
export function makeSuggestion(spec: SuggestionSpec): ReviewComment {
  const { id = randomUUID(), projectId, documentId, exact = 'old', relPos, body = '', authorId = null, at = new Date(), ...details } = spec;
  return new ReviewComment(
    ReviewCommentId.create(id),
    projectId,
    documentId,
    null,
    'suggestion',
    body,
    authorId,
    null,
    null,
    null,
    null,
    null,
    new ReviewAnchor(relPos ?? null, { prefix: '', exact, suffix: '' }, 1, null),
    new Timestamps(at, at),
    {
      operation: 'REPLACE',
      text: 'new',
      assetId: null,
      targetPath: null,
      targetFileNodeId: null,
      baseAssetSha256: null,
      outcome: 'OPEN',
      rejectReason: null,
      proposalId: null,
      grantId: null,
      answersThreadId: null,
      requestedById: null,
      ...details,
    },
  );
}

/** What a test says about a suggestion about a whole file; everything else has a default. */
export interface FileSuggestionSpec extends Partial<SuggestionDetails> {
  /** The project. */
  readonly projectId: ProjectId;
  /** What it does to the file. */
  readonly operation: 'CREATE_FILE' | 'ADD_BINARY' | 'REPLACE_BINARY';
  /** Who made it, or whose agent did. */
  readonly authorId?: UserId | null;
  /** When it was made. */
  readonly at?: Date;
}

/** Builds an open suggestion about a whole file: no document and no anchor. */
export function makeFileSuggestion(spec: FileSuggestionSpec): ReviewComment {
  const { projectId, operation, authorId = null, at = new Date(), ...details } = spec;
  return new ReviewComment(
    ReviewCommentId.create(randomUUID()),
    projectId,
    null,
    null,
    'suggestion',
    '',
    authorId,
    null,
    null,
    null,
    null,
    null,
    null,
    new Timestamps(at, at),
    {
      operation,
      text: operation === 'CREATE_FILE' ? 'New text.\n' : null,
      assetId: null,
      targetPath: null,
      targetFileNodeId: null,
      baseAssetSha256: null,
      outcome: 'OPEN',
      rejectReason: null,
      proposalId: null,
      grantId: null,
      answersThreadId: null,
      requestedById: null,
      ...details,
    },
  );
}
