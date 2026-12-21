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
