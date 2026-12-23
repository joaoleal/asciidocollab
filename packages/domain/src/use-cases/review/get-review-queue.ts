import { PermissionDeniedError } from '../../errors/common/permission-denied';
import { ProjectNotFoundError } from '../../errors/project/project-not-found';
import type { PendingActionRepository, PendingActionSummary } from '../../ports/agent/pending-action.repository';
import type { StagedAssetRepository } from '../../ports/agent/staged-asset.repository';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { ProjectRepository } from '../../ports/project/project.repository';
import type { DocumentRepository } from '../../ports/file-tree/document.repository';
import type { ReviewCommentRepository } from '../../ports/review/review-comment.repository';
import type { Result } from '../../types/result';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { PendingActionId } from '../../value-objects/ids/pending-action-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { mediaTypeEssence } from '../content/upload-validation';
import { stagedBytesOf } from '../agent/agent-file-payload';
import { mayApprovePendingAction, mayRejectPendingAction } from '../agent/decide-pending-action';
import { describeSuggestions, type DescribedSuggestion, type DescribeSuggestionsDependencies } from './describe-suggestions';
import { REVIEW_RESOURCE_TYPE } from './review-authorization';

/** The largest page of the review queue. */
export const REVIEW_QUEUE_PAGE_MAX = 100;

/** The stores the review queue reads. */
export interface ReviewQueueDependencies extends DescribeSuggestionsDependencies {
  /** Projects, to tell a missing one apart. */
  readonly projects: Pick<ProjectRepository, 'findById'>;
  /** Memberships: every member sees the queue. */
  readonly members: Pick<ProjectMemberRepository, 'findByCompositeKey'>;
  /** Agent actions waiting for a decision. */
  readonly pendingActions: Pick<PendingActionRepository, 'listOpenKeys' | 'findSummaries' | 'findById'>;
  /** The files agents staged, to tell an image apart. */
  readonly stagedAssets: Pick<StagedAssetRepository, 'findById'>;
  /** Suggestions waiting for a decision. */
  readonly reviews: Pick<ReviewCommentRepository, 'listSuggestionKeys' | 'findSuggestions' | 'countOpenSuggestions'>;
  /** The live document of the file the queue is filtered by. */
  readonly documents: Pick<DocumentRepository, 'findById' | 'findByFileNodeId'>;
}

/** The new image an action would add or put in place of a file. */
export interface PendingActionImage {
  /** What the new image is, such as `image/png`. */
  readonly mediaType: string;
  /** The file whose image it replaces, or null when it adds a file. */
  readonly replacedFileId: FileNodeId | null;
}

/** An agent's request waiting for approval. */
export interface ReviewQueueActionItem {
  /** What the item is. */
  readonly kind: 'pending-action';
  /** The action. */
  readonly action: PendingActionSummary;
  /** The name of the agent that asked: untrusted plain text. */
  readonly agentName: string;
  /** The display name of the member the agent acts for. */
  readonly userName: string;
  /** The display name of the member who asked the agent for it, or null. */
  readonly requestedByName: string | null;
  /** Whether the person reading the queue may approve it. */
  readonly mayApprove: boolean;
  /** Whether the person reading the queue may turn it down. */
  readonly mayReject: boolean;
  /** The image it would add or replace a file with, or null when it brings none. */
  readonly image: PendingActionImage | null;
}

/** A suggestion waiting for a decision, open or outdated. */
export interface ReviewQueueSuggestionItem extends DescribedSuggestion {
  /** What the item is. */
  readonly kind: 'suggestion';
}

/** One item waiting for a decision. */
export type ReviewQueueItem = ReviewQueueActionItem | ReviewQueueSuggestionItem;

/** What the queue asks for. */
export interface GetReviewQueueInput {
  /** The signed-in member. */
  readonly actorId: UserId;
  /** The project. */
  readonly projectId: ProjectId;
  /** Only the items of this agent's grant; null for every agent. */
  readonly grantId: AgentGrantId | null;
  /** Only the items naming this file; null for every file. */
  readonly fileNodeId: FileNodeId | null;
  /** Where the previous page ended, as its `next` said, or null. */
  readonly after: string | null;
  /** Page size, capped at {@link REVIEW_QUEUE_PAGE_MAX}. */
  readonly limit: number;
}

/** One page of the queue. */
export interface ReviewQueuePage {
  /** The items on the page, oldest first. */
  readonly items: readonly ReviewQueueItem[];
  /** How many match across every page. */
  readonly total: number;
  /** Where the next page starts: its value is for this use case alone. Null on the last page. */
  readonly next: string | null;
}

/**
 * Checks that the project exists and the actor is a member of it.
 *
 * @param dependencies - Projects and memberships.
 * @param projectId - Whose queue is asked for.
 * @param actorId - The signed-in user.
 * @returns Null when the actor may read the queue, or the error to answer.
 */
export async function reviewQueueRefusal(
  dependencies: Pick<ReviewQueueDependencies, 'projects' | 'members'>,
  projectId: ProjectId,
  actorId: UserId,
): Promise<ProjectNotFoundError | PermissionDeniedError | null> {
  if ((await dependencies.projects.findById(projectId)) === null) return new ProjectNotFoundError(projectId.value);
  const member = await dependencies.members.findByCompositeKey(projectId, actorId);
  return member === null ? new PermissionDeniedError('Permission denied', REVIEW_RESOURCE_TYPE, projectId.value, 'not_a_member') : null;
}

/**
 * Tells whether a media type is an image a browser shows.
 *
 * @param mediaType - The staged file's type.
 * @returns Whether it is an image.
 */
export function isImage(mediaType: string): boolean {
  return mediaTypeEssence(mediaType).startsWith('image/');
}

/** One item of the queue before it is loaded: what it is ordered and paged by. */
interface QueueEntry {
  /** The order: when it was made, then its id. */
  readonly key: string;
  /** The pending action's id, or null for a suggestion. */
  readonly actionId: PendingActionId | null;
  /** The suggestion's id, or null for a pending action. */
  readonly suggestionId: ReviewCommentId | null;
}

/**
 * Builds the key the queue is ordered and paged by. It stays usable after its item was decided, so the
 * next page starts at the right place even when the last item of this one is gone.
 *
 * @param createdAt - When the item was made.
 * @param id - Its id, which orders items made in the same millisecond.
 * @returns The key, ordered like the items.
 */
export function queueKey(createdAt: Date, id: string): string {
  return `${String(createdAt.getTime()).padStart(15, '0')}_${id}`;
}

/** Orders keys, whose parts are padded and plain ASCII. */
function byKey(a: QueueEntry, b: QueueEntry): number {
  if (a.key === b.key) return 0;
  return a.key < b.key ? -1 : 1;
}

/**
 * Lists what waits for a person's decision in a project: suggestions, open and outdated, and the agents'
 * pending actions, oldest first. Every member sees the queue; deciding is checked where an item is
 * accepted, approved or rejected.
 */
export class GetReviewQueueUseCase {
  /**
   * @param dependencies - The stores the queue reads.
   */
  constructor(private readonly dependencies: ReviewQueueDependencies) {}

  /**
   * Lists one page.
   *
   * @param input - The member, the project, the filters and the page.
   * @returns The page, not found for a missing project, or a refusal for a non-member.
   * @throws {Error} Only on a storage failure.
   */
  async execute(input: GetReviewQueueInput): Promise<Result<ReviewQueuePage, ProjectNotFoundError | PermissionDeniedError>> {
    const refusal = await reviewQueueRefusal(this.dependencies, input.projectId, input.actorId);
    if (refusal !== null) return { success: false, error: refusal };
    const actions = await this.dependencies.pendingActions.listOpenKeys(input.projectId, input);
    const entries: QueueEntry[] = [
      ...actions.map(({ id, createdAt }) => ({ key: queueKey(createdAt, id.value), actionId: id, suggestionId: null })),
      ...(await this.suggestionEntries(input)),
    ].toSorted(byKey);

    const { after } = input;
    const size = Math.max(1, Math.min(input.limit, REVIEW_QUEUE_PAGE_MAX));
    const rest = after === null ? entries : entries.filter(({ key }) => key > after);
    const page = rest.slice(0, size);
    const next = rest.length > size ? (page.at(-1)?.key ?? null) : null;
    return { success: true, value: { items: await this.load(input, page), total: entries.length, next } };
  }

  /** Lists the keys of the suggestions that pass the filters. */
  private async suggestionEntries({ projectId, grantId, fileNodeId }: GetReviewQueueInput): Promise<QueueEntry[]> {
    const { documents, reviews } = this.dependencies;
    const document = fileNodeId === null ? null : await documents.findByFileNodeId(fileNodeId);
    const keys = await reviews.listSuggestionKeys(projectId, {
      ...(grantId === null ? {} : { grantId }),
      ...(document === null ? {} : { documentId: document.id }),
      // A binary file has no document; new content for it is suggested for the file itself.
      ...(fileNodeId === null || document !== null ? {} : { targetFileNodeId: fileNodeId }),
    });
    return keys.map(({ id, createdAt }) => ({ key: queueKey(createdAt, id.value), actionId: null, suggestionId: id }));
  }

  /** Loads a page's items; an item decided since its key was listed is left out. */
  private async load({ projectId, actorId }: GetReviewQueueInput, page: readonly QueueEntry[]): Promise<ReviewQueueItem[]> {
    const ids = page.flatMap(({ suggestionId }) => (suggestionId === null ? [] : [suggestionId]));
    const suggestions = ids.length === 0 ? [] : await this.dependencies.reviews.findSuggestions(projectId, ids);
    const described = await describeSuggestions(this.dependencies, projectId, suggestions);
    const byId = new Map(described.map((item) => [item.suggestion.id.value, item]));
    const actionIds = page.flatMap(({ actionId }) => (actionId === null ? [] : [actionId]));
    const summaries = actionIds.length === 0 ? [] : await this.dependencies.pendingActions.findSummaries(projectId, actionIds);
    const open = new Map(summaries.flatMap((action) => (action.state === 'PENDING' ? [[action.id.value, action]] : [])));
    const items: ReviewQueueItem[] = [];
    for (const { actionId, suggestionId } of page) {
      const action = actionId === null ? undefined : open.get(actionId.value);
      if (action !== undefined) items.push(await this.itemOf(action, actorId));
      const suggestion = suggestionId === null ? undefined : byId.get(suggestionId.value);
      if (suggestion !== undefined) items.push({ kind: 'suggestion', ...suggestion });
    }
    return items;
  }

  /**
   * Joins an action with the names a person reads it by, and whether that person may decide it.
   *
   * @param action - What waits for approval.
   * @param actorId - Who reads the queue.
   * @returns The action with its names.
   */
  private async itemOf(action: PendingActionSummary, actorId: UserId): Promise<ReviewQueueActionItem> {
    const { grants, clients, users, members } = this.dependencies;
    const grant = await grants.findById(action.grantId);
    const client = grant === null ? null : await clients.findById(grant.agentClientId);
    const user = grant === null ? null : await users.findById(grant.userId);
    const asker = action.requestedById === null ? null : await users.findById(action.requestedById);
    const member = await members.findByCompositeKey(action.projectId, actorId);
    return {
      kind: 'pending-action',
      action,
      agentName: client?.name ?? '',
      userName: user?.displayName ?? '',
      requestedByName: asker?.displayName ?? null,
      mayApprove: mayApprovePendingAction(actorId, member, grant),
      mayReject: mayRejectPendingAction(actorId, member, grant),
      image: await this.imageOf(action),
    };
  }

  /**
   * Finds the image an action would write. Only a binary replacement or a new binary file can bring one, so
   * only those load their request; the staged type was checked against the bytes when they arrived.
   *
   * @param action - What waits for approval.
   * @returns The image, or null when the action brings none.
   */
  private async imageOf(action: PendingActionSummary): Promise<PendingActionImage | null> {
    if (action.kind !== 'BINARY_REPLACE' && action.kind !== 'DIRECT_WRITE') return null;
    const stored = await this.dependencies.pendingActions.findById(action.projectId, action.id);
    const source = stored === null ? null : stagedBytesOf(stored.kind, stored.payload);
    if (source === null) return null;
    const asset = await this.dependencies.stagedAssets.findById(action.projectId, source.stagedAssetId);
    if (asset === null || !isImage(asset.mimeType)) return null;
    return { mediaType: asset.mimeType, replacedFileId: source.replacedFileId };
  }
}
