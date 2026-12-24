import { randomUUID } from 'node:crypto';
import { withUnixLineEndings } from '@asciidocollab/asciidoc-core';
import { AUDIT_REVIEW_ITEM_CREATED } from '../../audit-actions';
import { REVIEW_BODY_MAX_LEN } from '../../constants/review';
import { ReviewComment } from '../../entities/review-comment';
import type { PermissionDeniedError } from '../../errors/common/permission-denied';
import { ValidationError } from '../../errors/common/validation-error';
import { FileNodeNotFoundError } from '../../errors/file-tree/file-node-not-found';
import { AnchorInvalidError } from '../../errors/review/anchor-invalid';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { ProjectEventPublisher } from '../../ports/events/project-event-publisher';
import type { DocumentRepository } from '../../ports/file-tree/document.repository';
import type { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import type { Logger } from '../../ports/observability/logger';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { ReviewCommentRepository } from '../../ports/review/review-comment.repository';
import type { Clock } from '../../ports/time/clock';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import { Timestamps } from '../../value-objects/common/timestamps';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { ReviewAnchor, type AnchorQuote } from '../../value-objects/review/review-anchor';
import { SUGGESTION_TEXT_MAX_BYTES } from '../../value-objects/review/suggestion-details';
import { recordAuditSuccess } from '../audit-recording';
import { requireProjectEditor, REVIEW_RESOURCE_TYPE } from './review-authorization';
import { announceSuggestions } from './suggestion-events';

/** The stores a person's suggestion touches. */
export interface CreateHumanSuggestionDependencies {
  /** Where the suggestion is stored. */
  readonly reviews: Pick<ReviewCommentRepository, 'create'>;
  /** Memberships: editors and owners suggest. */
  readonly members: ProjectMemberRepository;
  /** The file tree, to keep a suggestion inside its project. */
  readonly fileNodes: Pick<FileNodeRepository, 'findById'>;
  /** The file's live document. */
  readonly documents: Pick<DocumentRepository, 'findByFileNodeId'>;
  /** Tells the document's readers. */
  readonly events: ProjectEventPublisher;
  /** Records the suggestion. */
  readonly auditLog: AuditLogRepository;
  /** The time it is made. */
  readonly clock: Clock;
  /** Sink for an audit write that failed. */
  readonly logger?: Logger;
}

/** A change a person suggests to a passage they selected. */
export interface CreateHumanSuggestionInput {
  /** The person. */
  readonly actorId: UserId;
  /** The project. */
  readonly projectId: ProjectId;
  /** The text file. */
  readonly fileNodeId: FileNodeId;
  /** Where; an insertion has an empty passage. */
  readonly anchor: {
    /** The passage's packed relative positions, which follow it through later edits. */
    readonly relPos: Uint8Array;
    /** The passage with the text around it. */
    readonly quote: AnchorQuote;
    /** Its line, 1-based. */
    readonly lineHint: number | null;
    /** The section it is in. */
    readonly sectionId: string | null;
  };
  /** The new text; empty to delete the passage. */
  readonly text: string;
  /** Why; may be empty. */
  readonly rationale: string;
  /** The request origin. */
  readonly context?: RequestContext;
}

/** Why a person's suggestion was not made. */
export type CreateHumanSuggestionError = PermissionDeniedError | FileNodeNotFoundError | ValidationError | AnchorInvalidError;

/**
 * Stores a change an editor or owner suggests instead of making it. It is reviewed exactly like an
 * agent's suggestion, but belongs to no proposal and no agent. Its text is checked when it is accepted,
 * as every suggestion's is.
 */
export class CreateHumanSuggestionUseCase {
  /**
   * @param dependencies - The stores a suggestion touches.
   */
  constructor(private readonly dependencies: CreateHumanSuggestionDependencies) {}

  /**
   * Stores the suggestion.
   *
   * @param input - The person, the passage and the new text.
   * @returns The stored suggestion, or why it was refused.
   * @throws {Error} Only on a storage failure.
   */
  async execute(input: CreateHumanSuggestionInput): Promise<Result<ReviewComment, CreateHumanSuggestionError>> {
    const { reviews, members, fileNodes, documents, events, auditLog, clock, logger } = this.dependencies;
    const { actorId, projectId, fileNodeId, anchor, context } = input;
    const denied = await requireProjectEditor(members, auditLog, { actorId, projectId, resourceId: 'new', context }, logger);
    if (denied) return { success: false, error: denied };

    const file = await fileNodes.findById(fileNodeId);
    const document = file?.projectId.equals(projectId) === true ? await documents.findByFileNodeId(fileNodeId) : null;
    if (document === null) return { success: false, error: new FileNodeNotFoundError(fileNodeId.value) };

    const exact = withUnixLineEndings(anchor.quote.exact);
    const text = withUnixLineEndings(input.text);
    if (anchor.relPos.length === 0) return { success: false, error: new AnchorInvalidError('a suggestion needs a position in the document') };
    if (exact === text) return { success: false, error: new ValidationError('A suggestion changes the text') };
    const rationale = input.rationale.trim();
    if (rationale.length > REVIEW_BODY_MAX_LEN) {
      return { success: false, error: new ValidationError(`The explanation exceeds ${REVIEW_BODY_MAX_LEN} characters`) };
    }
    if (Math.max(Buffer.byteLength(text, 'utf8'), Buffer.byteLength(exact, 'utf8')) > SUGGESTION_TEXT_MAX_BYTES) {
      return { success: false, error: new ValidationError('A suggestion must not exceed 256 KiB') };
    }

    const now = clock.now();
    const replacementOperation = exact === '' ? 'INSERT' : 'REPLACE';
    const suggestion = new ReviewComment(
      ReviewCommentId.create(randomUUID()),
      projectId,
      document.id,
      null,
      'suggestion',
      rationale,
      actorId,
      null,
      null,
      null,
      null,
      null,
      new ReviewAnchor(anchor.relPos, { ...anchor.quote, exact }, anchor.lineHint, anchor.sectionId),
      new Timestamps(now, now),
      {
        operation: text === '' ? 'DELETE' : replacementOperation,
        text: text === '' ? null : text,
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
      },
    );
    await reviews.create(suggestion);
    await recordAuditSuccess(
      auditLog,
      {
        actorId,
        projectId,
        action: AUDIT_REVIEW_ITEM_CREATED,
        resourceType: REVIEW_RESOURCE_TYPE,
        resourceId: suggestion.id.value,
        metadata: { kind: 'suggestion', documentId: document.id.value },
        context,
      },
      logger,
    );
    announceSuggestions(events, projectId, [suggestion]);
    return { success: true, value: suggestion };
  }
}
