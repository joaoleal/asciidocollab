import type { PendingAction } from '../../entities/agent/pending-action';
import { PermissionDeniedError } from '../../errors/common/permission-denied';
import { ProjectNotFoundError } from '../../errors/project/project-not-found';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { PendingActionRepository } from '../../ports/agent/pending-action.repository';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { ProjectRepository } from '../../ports/project/project.repository';
import type { UserRepository } from '../../ports/user/user.repository';
import type { Result } from '../../types/result';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { REVIEW_RESOURCE_TYPE } from './review-authorization';

/** The largest page of the review queue. */
export const REVIEW_QUEUE_PAGE_MAX = 100;

/** The stores the review queue reads. Suggestions join the queue when agents can propose them. */
export interface ReviewQueueDependencies {
  /** Projects, to tell a missing one apart. */
  readonly projects: Pick<ProjectRepository, 'findById'>;
  /** Memberships: every member sees the queue. */
  readonly members: Pick<ProjectMemberRepository, 'findByCompositeKey'>;
  /** Agent actions waiting for a decision. */
  readonly pendingActions: Pick<PendingActionRepository, 'listOpenForProject'>;
  /** The grant behind each action, for the member it acts for. */
  readonly grants: Pick<AgentGrantRepository, 'findById'>;
  /** Agent names. */
  readonly clients: Pick<AgentClientRepository, 'findById'>;
  /** Member names. */
  readonly users: Pick<UserRepository, 'findById'>;
}

/** One item waiting for a decision: today a pending action. */
export interface ReviewQueueItem {
  /** What the item is. */
  readonly kind: 'pending-action';
  /** The action. */
  readonly action: PendingAction;
  /** The name of the agent that asked: untrusted plain text. */
  readonly agentName: string;
  /** The display name of the member the agent acts for. */
  readonly userName: string;
}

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
  /** The last item id of the previous page, or null. */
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
  /** The id after which the next page starts, or null on the last page. */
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
 * Tells whether a pending action names a file, through the file ids its request carries.
 *
 * @param action - What waits for approval.
 * @param fileNodeId - The one looked for in its request.
 * @returns True when the request's `fileNodeId` or one of its `fileNodeIds` is the file.
 */
function namesFile(action: PendingAction, fileNodeId: FileNodeId): boolean {
  const { fileNodeId: single, fileNodeIds: many } = action.payload;
  if (single === fileNodeId.value) return true;
  return Array.isArray(many) && many.includes(fileNodeId.value);
}

/**
 * Lists the project's open pending actions that pass the filters, oldest first.
 *
 * @param dependencies - Where the pending actions are stored.
 * @param input - The project and the filters.
 * @returns The matching actions.
 */
export async function openPendingActions(
  dependencies: Pick<ReviewQueueDependencies, 'pendingActions'>,
  input: Pick<GetReviewQueueInput, 'projectId' | 'grantId' | 'fileNodeId'>,
): Promise<PendingAction[]> {
  const actions = await dependencies.pendingActions.listOpenForProject(input.projectId);
  return actions.filter(
    (action) =>
      (input.grantId === null || action.grantId.equals(input.grantId)) &&
      (input.fileNodeId === null || namesFile(action, input.fileNodeId)),
  );
}

/**
 * Lists what waits for a person's decision in a project: the agents' pending actions now, their
 * suggestions once agents can propose them. Every member sees the queue; deciding is checked where an
 * item is approved or rejected.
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
    const actions = await openPendingActions(this.dependencies, input);
    const size = Math.max(1, Math.min(input.limit, REVIEW_QUEUE_PAGE_MAX));
    const start = input.after === null ? 0 : actions.findIndex((action) => action.id.value === input.after) + 1;
    const page = actions.slice(start, start + size);
    const items: ReviewQueueItem[] = [];
    for (const action of page) items.push(await this.itemOf(action));
    const last = page.at(-1);
    const next = start + size < actions.length && last !== undefined ? last.id.value : null;
    return { success: true, value: { items, total: actions.length, next } };
  }

  /**
   * Joins an action with the names a person reads it by.
   *
   * @param action - What waits for approval.
   * @returns The action with the names of its agent and member.
   */
  private async itemOf(action: PendingAction): Promise<ReviewQueueItem> {
    const grant = await this.dependencies.grants.findById(action.grantId);
    const client = grant === null ? null : await this.dependencies.clients.findById(grant.agentClientId);
    const user = grant === null ? null : await this.dependencies.users.findById(grant.userId);
    return { kind: 'pending-action', action, agentName: client?.name ?? '', userName: user?.displayName ?? '' };
  }
}
