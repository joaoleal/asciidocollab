import {
  AUDIT_AGENT_SUGGESTION_ACCEPTED,
  AUDIT_AGENT_SUGGESTION_OUTDATED,
  AUDIT_REVIEW_RESOLVED,
  AUDIT_REVIEW_STATUS_CHANGED,
} from '../../audit-actions';
import type { Document } from '../../entities/document';
import type { ReviewComment } from '../../entities/review-comment';
import { ApplyOutcomeUnknownError } from '../../errors/content/apply-outcome-unknown';
import { ReviewOperationInvalidError } from '../../errors/review/review-operation-invalid';
import type { PermissionDeniedError } from '../../errors/common/permission-denied';
import type { GitOperationInProgressError } from '../../errors/git/git-operation-in-progress';
import type { DocumentRepository } from '../../ports/file-tree/document.repository';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { ReviewCommentRepository, SuggestionVersion } from '../../ports/review/review-comment.repository';
import type { CollaborativeDocumentService, FollowingRange, SuggestionApplication } from '../../ports/storage/collaborative-document-service';
import type { Clock } from '../../ports/time/clock';
import type { GitWriteGuard } from '../../services/git-write-guard';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess } from '../audit-recording';
import { acceptFileSuggestion, isFileSuggestion, type AcceptedFileSuggestion, type FileSuggestionDependencies } from './accept-file-suggestions';
import { changeReviewItem } from './change-review-item';
import { requireProjectEditor, REVIEW_RESOURCE_TYPE } from './review-authorization';
import { auditSuggestions, inLiveBatches, skippedSuggestions, type SkippedSuggestion, type SuggestionAuditDependencies } from './suggestion-decisions';
import { announceSuggestions } from './suggestion-events';

/** The stores and services accepting suggestions touches. */
export interface AcceptSuggestionsDependencies extends SuggestionAuditDependencies, FileSuggestionDependencies {
  /** Memberships: editors and owners accept. */
  readonly members: ProjectMemberRepository;
  /** The suggestions, claimed before anything is applied. */
  readonly reviews: Pick<ReviewCommentRepository, 'findSuggestions' | 'claimForAccept' | 'deleteAccepted' | 'markAcceptOutdated' | 'reopenClaimed' | 'findById' | 'countOpenAnswers' | 'update'>;
  /** The live document of each suggestion. */
  readonly documents: Pick<DocumentRepository, 'findById'>;
  /** Applies the changes to the live text. */
  readonly collaboration: Pick<CollaborativeDocumentService, 'applySuggestions'>;
  /** Keeps accepts and git's own changes to the files apart. */
  readonly gitWriteGuard: GitWriteGuard;
  /** Time of the decision and for deadlines. */
  readonly clock: Clock;
  /** How long the live side may take per document, in milliseconds. */
  readonly collabDeadlineMs: number;
}

/** Suggestions a person accepts. */
export interface AcceptSuggestionsInput {
  /** The person. */
  readonly actorId: UserId;
  /** The project. */
  readonly projectId: ProjectId;
  /** Exactly the suggestions the person saw, in the version they saw. */
  readonly items: readonly SuggestionVersion[];
  /** The request origin. */
  readonly context?: RequestContext;
}

/** A suggestion whose change is in the document, with all that undoing it needs. */
export interface AcceptedSuggestion {
  /** The suggestion, which is gone. */
  readonly id: ReviewCommentId;
  /** The file it changed. */
  readonly fileNodeId: FileNodeId;
  /** Where its text is; the anchor follows it through later edits. */
  readonly range: FollowingRange;
  /** The text it put there. */
  readonly text: string;
  /** The text it replaced. */
  readonly replaced: string;
}

/** A suggestion that no longer fits its document. */
export interface OutdatedSuggestion {
  /** The suggestion, which stays as outdated. */
  readonly id: ReviewCommentId;
  /** The text at its place now, or null when it has no place or the live side did not say. */
  readonly current: string | null;
}

/** How an accept ended for each suggestion listed. */
export interface AcceptSuggestionsResult {
  /** Applied, in the order they were put into each document. */
  readonly accepted: readonly AcceptedSuggestion[];
  /** Files created or replaced, which no undo takes back: git keeps the history. */
  readonly acceptedFiles: readonly AcceptedFileSuggestion[];
  /** Not applied: the text is another, or it is unknown whether the change landed. */
  readonly outdated: readonly OutdatedSuggestion[];
  /** Left alone: changed since the person saw them, being accepted by somebody else, gone, or open as before because their document could not be reached. */
  readonly skipped: readonly SkippedSuggestion[];
}

/** What accepting the suggestions of one document came to. */
interface DocumentAccept {
  readonly accepted: { readonly suggestion: ReviewComment; readonly result: AcceptedSuggestion }[];
  readonly outdated: { readonly suggestion: ReviewComment; readonly result: OutdatedSuggestion }[];
  /** Sent to a live side that is known to have done nothing. */
  readonly unreached: ReviewComment[];
}

/**
 * Accepts suggestions for an editor or owner, who becomes responsible for the change: neither the
 * agent's grant nor the project's agent policy matters any more. Each listed suggestion is claimed in
 * the version the person saw, the live document applies those that still match, and they are deleted.
 * One that does not match, or whose outcome is unknown, becomes outdated and is never tried again; one
 * whose document could not be reached, so that nothing was applied, is open again. The
 * comment or task the applied ones answered is closed once no open suggestion answers it any more.
 */
export class AcceptSuggestionsUseCase {
  /**
   * @param dependencies - The stores and services accepting touches.
   */
  constructor(private readonly dependencies: AcceptSuggestionsDependencies) {}

  /**
   * Accepts exactly the listed suggestions.
   *
   * @param input - The person and the suggestions with their versions.
   * @returns What was applied, became outdated or was left alone; a refusal for a person who may not
   *   edit; or that git is changing the project's files, with nothing done.
   * @throws {Error} Only on a storage failure; claims it leaves behind become outdated by the sweep.
   */
  async execute(input: AcceptSuggestionsInput): Promise<Result<AcceptSuggestionsResult, PermissionDeniedError | GitOperationInProgressError>> {
    const { members, auditLog, logger, reviews, gitWriteGuard } = this.dependencies;
    const { actorId, projectId, items, context } = input;
    const denied = await requireProjectEditor(members, auditLog, { actorId, projectId, resourceId: items[0]?.id.value ?? '', context }, logger);
    if (denied) return { success: false, error: denied };

    return gitWriteGuard.during(projectId, async () => {
      const present = await reviews.findSuggestions(projectId, items.map(({ id }) => id));
      const byId = new Map(present.map((item) => [item.id.value, item]));
      const byDocument = new Map<string, SuggestionVersion[]>();
      for (const item of items) {
        const documentId = byId.get(item.id.value)?.documentId;
        if (documentId) byDocument.set(documentId.value, [...(byDocument.get(documentId.value) ?? []), item]);
      }
      const accepted: AcceptedSuggestion[] = [];
      const outdated: OutdatedSuggestion[] = [];
      const unreached = new Set<string>();
      const textsOf = ({ id }: SuggestionVersion): string[] => {
        const item = byId.get(id.value);
        return [item?.anchor?.quote?.exact ?? '', item?.suggestion?.text ?? ''];
      };
      for (const versions of [...byDocument.values()].flatMap((listed) => inLiveBatches(listed, textsOf))) {
        const done = await this.acceptInDocument(input, versions);
        accepted.push(...done.accepted.map(({ result }) => result));
        outdated.push(...done.outdated.map(({ result }) => result));
        for (const { id } of done.unreached) unreached.add(id.value);
      }
      const files = await this.acceptFiles(input, items.filter(({ id }) => isFileSuggestion(byId.get(id.value) ?? { suggestion: null })));
      outdated.push(...files.outdated);
      const applied = [...accepted, ...files.accepted];
      await this.closeAnswered(input, applied.flatMap(({ id }) => byId.get(id.value)?.suggestion?.answersThreadId ?? []));
      const acted = new Set([...applied, ...outdated].map(({ id }) => id.value));
      return { accepted, acceptedFiles: files.accepted, outdated, skipped: await skippedSuggestions(reviews, projectId, items, acted, unreached) };
    });
  }

  /** Closes the comments and tasks whose last open answer was applied, unless somebody closed them before. */
  private async closeAnswered({ actorId, projectId, context }: AcceptSuggestionsInput, threadIds: readonly ReviewCommentId[]): Promise<void> {
    const { reviews, auditLog, events, logger } = this.dependencies;
    for (const threadId of new Map(threadIds.map((id) => [id.value, id])).values()) {
      // Counted after the applied ones are gone: of two people accepting the last answers at once, the later one finds none left.
      if ((await reviews.countOpenAnswers(projectId, threadId)) > 0) continue;
      const found = await reviews.findById(projectId, threadId);
      if (found === null) continue;
      // Whoever closed or changed it meanwhile decides: a closed one stays as its closer left it.
      const closed = await changeReviewItem(reviews, found, (item) => {
        if (item.isSuggestion() || item.isResolved()) return new ReviewOperationInvalidError('already closed');
        if (item.isTask()) item.setStatus('resolved', actorId);
        else item.resolveAsComment(actorId);
        return null;
      });
      if (!closed.success) continue;
      const thread = closed.value;
      await recordAuditSuccess(
        auditLog,
        {
          actorId,
          projectId,
          action: thread.isTask() ? AUDIT_REVIEW_STATUS_CHANGED : AUDIT_REVIEW_RESOLVED,
          resourceType: REVIEW_RESOURCE_TYPE,
          resourceId: thread.id.value,
          metadata: { ...(thread.isTask() ? { status: 'resolved' } : {}), closedBy: 'accepted_suggestion' },
          context,
        },
        logger,
      );
      events.publish(projectId, { type: 'review-items-changed', documentId: thread.documentId?.value ?? null });
    }
  }

  /** Claims, applies and settles the listed suggestions of one document. */
  private async acceptInDocument(input: AcceptSuggestionsInput, versions: readonly SuggestionVersion[]): Promise<DocumentAccept> {
    const { reviews, documents, clock, events } = this.dependencies;
    const { actorId, projectId, context } = input;
    // Claimed only now, right before the one call it waits for, so a claim never outlives that call's deadline.
    const claimed = await reviews.claimForAccept(projectId, versions, clock.now());
    if (claimed.length === 0) return { accepted: [], outdated: [], unreached: [] };
    const documentId = claimed[0].documentId;
    const document = documentId === null ? null : await documents.findById(documentId);
    const done = await this.apply(input, document, claimed);

    const applied = done.accepted.map(({ suggestion }) => suggestion);
    const missed = done.outdated.map(({ suggestion }) => suggestion);
    if (applied.length > 0) await reviews.deleteAccepted(projectId, applied.map(({ id }) => id));
    if (missed.length > 0) await reviews.markAcceptOutdated(projectId, missed.map(({ id }) => id), clock.now());
    if (done.unreached.length > 0) await reviews.reopenClaimed(projectId, done.unreached.map(({ id }) => id), clock.now());
    const decision = { actorId, projectId, context };
    await auditSuggestions(this.dependencies, { ...decision, action: AUDIT_AGENT_SUGGESTION_ACCEPTED }, applied);
    await auditSuggestions(this.dependencies, { ...decision, action: AUDIT_AGENT_SUGGESTION_OUTDATED }, missed);
    announceSuggestions(events, projectId, claimed);
    return done;
  }

  /**
   * Writes the file of each listed suggestion that still fits, one after the other: each is a whole file, at most as large as an upload may be.
   */
  private async acceptFiles(
    input: AcceptSuggestionsInput,
    versions: readonly SuggestionVersion[],
  ): Promise<{ accepted: AcceptedFileSuggestion[]; outdated: OutdatedSuggestion[] }> {
    const { reviews, clock, events } = this.dependencies;
    const { actorId, projectId, context } = input;
    const decision = { actorId, projectId, ...(context === undefined ? {} : { context }) };
    const accepted: AcceptedFileSuggestion[] = [];
    const outdated: OutdatedSuggestion[] = [];
    // Each one is claimed right before it is written, so a claim never waits for the files before it, and settled
    // right after: what failed later must not leave a file nobody accepted.
    for (const version of versions) {
      const [suggestion] = await reviews.claimForAccept(projectId, [version], clock.now());
      if (suggestion === undefined) continue;
      const written = await this.writeFile(decision, suggestion);
      if (written === null) {
        await reviews.markAcceptOutdated(projectId, [suggestion.id], clock.now());
        outdated.push({ id: suggestion.id, current: null });
      } else {
        await reviews.deleteAccepted(projectId, [suggestion.id]);
        accepted.push(written);
        events.publish(projectId, {
          type: 'agent-file-changed',
          change: suggestion.suggestion?.operation === 'REPLACE_BINARY' ? 'replaced' : 'created',
          fileNodeId: written.fileNodeId.value,
          grantId: suggestion.suggestion?.grantId?.value ?? null,
          approved: true,
        });
      }
      const action = written === null ? AUDIT_AGENT_SUGGESTION_OUTDATED : AUDIT_AGENT_SUGGESTION_ACCEPTED;
      await auditSuggestions(this.dependencies, { ...decision, action }, [suggestion]);
      announceSuggestions(events, projectId, [suggestion]);
    }
    return { accepted, outdated };
  }

  /** Writes one suggested file; after a storage failure nobody knows whether it landed, so it does not fit any more. */
  private async writeFile(
    decision: { readonly actorId: UserId; readonly projectId: ProjectId; readonly context?: RequestContext },
    suggestion: ReviewComment,
  ): Promise<AcceptedFileSuggestion | null> {
    try {
      return await acceptFileSuggestion(this.dependencies, decision, suggestion);
    } catch (error) {
      this.dependencies.logger?.warn('could not write an accepted file', {
        error: error instanceof Error ? error.name : 'unknown',
        suggestionId: suggestion.id.value,
      });
      return null;
    }
  }

  /** Has the live side apply the claimed suggestions and sorts them by what it answered. */
  private async apply(
    { actorId, projectId }: AcceptSuggestionsInput,
    document: Document | null,
    claimed: readonly ReviewComment[],
  ): Promise<DocumentAccept> {
    const { collaboration, clock, collabDeadlineMs, logger } = this.dependencies;
    const done: DocumentAccept = { accepted: [], outdated: [], unreached: [] };
    const items: SuggestionApplication[] = [];
    const sent: ReviewComment[] = [];
    for (const suggestion of claimed) {
      const anchor = suggestion.anchor?.relPos;
      if (document === null || !anchor || suggestion.anchor?.quote == null) {
        done.outdated.push({ suggestion, result: { id: suggestion.id, current: null } });
        continue;
      }
      sent.push(suggestion);
      items.push({
        id: suggestion.id.value,
        anchor,
        expected: suggestion.anchor.quote.exact,
        replacement: suggestion.suggestion?.text ?? '',
      });
    }
    if (document === null || items.length === 0) return done;

    const answer = await collaboration.applySuggestions({
      document: { projectId, yjsStateId: document.yjsStateId },
      attribution: { userId: actorId, grantId: null, agentName: null },
      items,
      deadline: new Date(clock.now().getTime() + collabDeadlineMs),
    });
    if (!answer.success) {
      logger?.warn('could not apply accepted suggestions', { error: answer.error.name, documentId: document.id.value });
      if (!(answer.error instanceof ApplyOutcomeUnknownError)) {
        done.unreached.push(...sent);
        return done;
      }
    }
    for (const [index, suggestion] of sent.entries()) {
      const outcome = answer.success ? answer.value.outcomes[index] : undefined;
      if (outcome?.status === 'applied') {
        const { range, replaced } = outcome;
        done.accepted.push({
          suggestion,
          result: { id: suggestion.id, fileNodeId: document.fileNodeId, range, text: items[index].replacement, replaced },
        });
      } else {
        done.outdated.push({ suggestion, result: { id: suggestion.id, current: outcome?.current ?? null } });
      }
    }
    return done;
  }
}
