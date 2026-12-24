import { randomUUID } from 'node:crypto';
import type { ReviewComment } from '../../entities/review-comment';
import { ReviewMention } from '../../entities/review-mention';
import { ValidationError } from '../../errors/common/validation-error';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { AgentRequestRepository } from '../../ports/agent/agent-request.repository';
import type { Logger } from '../../ports/observability/logger';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { ProjectRepository } from '../../ports/project/project.repository';
import type { ReviewMentionRepository } from '../../ports/review/review-mention.repository';
import type { UserRepository } from '../../ports/user/user.repository';
import type { RequestContext } from '../../types/request-context';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { ReviewMentionId } from '../../value-objects/ids/review-mention-id';
import type { UserId } from '../../value-objects/ids/user-id';
import type { NotifyUsersUseCase } from '../notifications/notify-users';
import type { AgentRequestAuthor, DecideAgentRequest } from './decide-agent-request';

/** Most people and agents one comment may name, so that a comment cannot be used to flood a project with notices. */
export const REVIEW_MENTIONS_MAX = 20;

/** Whom a comment names. */
export interface ReviewMentionTargets {
  /** Members of the project. */
  readonly userIds: readonly UserId[];
  /** Grants of agents connected to the project. */
  readonly grantIds: readonly AgentGrantId[];
}

/** What a comment that names nobody carries. */
export const NO_MENTIONS: ReviewMentionTargets = { userIds: [], grantIds: [] };

/** The author of a comment that names others: a person, or an agent writing for its user. */
export interface ReviewItemAuthor {
  /** The person, or the agent's user. */
  readonly userId: UserId;
  /** The agent's name when one wrote it, or null. */
  readonly agentName: string | null;
}

/** The stores and services naming others in a comment needs. */
export interface AddressReviewItemDependencies {
  /** Who is in the project. */
  readonly members: Pick<ProjectMemberRepository, 'findByCompositeKey'>;
  /** Which agents are connected to it. */
  readonly grants: Pick<AgentGrantRepository, 'findById'>;
  /** The author's name, for the notice and the request. */
  readonly users: Pick<UserRepository, 'findById'>;
  /** The project's name, for the notice. */
  readonly projects: Pick<ProjectRepository, 'findById'>;
  /** Where mentions are kept. */
  readonly mentions: Pick<ReviewMentionRepository, 'saveMany'>;
  /** What agents were asked before. */
  readonly requests: Pick<AgentRequestRepository, 'withdrawAskedByOthers'>;
  /** Decides whether each named agent is told. */
  readonly decideAgentRequest: Pick<DecideAgentRequest, 'execute'>;
  /** Tells named members. */
  readonly notifyUsers: Pick<NotifyUsersUseCase, 'execute'>;
  /** Sink for a notice that could not be stored. */
  readonly logger?: Logger;
}

/**
 * Drops repeated ids.
 *
 * @param ids - The ids as sent.
 * @returns Each id once, in the order sent.
 */
function distinct<Id extends { readonly value: string }>(ids: readonly Id[]): Id[] {
  return [...new Map(ids.map((id) => [id.value, id])).values()];
}

/**
 * Handles whom a comment, task or reply is addressed to: checks the people and agents it names, keeps
 * them beside the text, notifies the people and puts each agent through the request rules.
 */
export class AddressReviewItem {
  /**
   * @param dependencies - The stores and services it needs.
   */
  constructor(private readonly dependencies: AddressReviewItemDependencies) {}

  /**
   * Checks, before anything is stored, that everyone named can see the project.
   *
   * @param projectId - Where the comment is.
   * @param targets - Whom it names.
   * @returns What is wrong, or null when it may be stored.
   * @throws {Error} Only on a storage failure.
   */
  async problem(projectId: ProjectId, targets: ReviewMentionTargets): Promise<ValidationError | null> {
    const userIds = distinct(targets.userIds);
    const grantIds = distinct(targets.grantIds);
    if (userIds.length + grantIds.length > REVIEW_MENTIONS_MAX) {
      return new ValidationError(`a comment names at most ${REVIEW_MENTIONS_MAX} people and agents`);
    }
    for (const userId of userIds) {
      if ((await this.dependencies.members.findByCompositeKey(projectId, userId)) === null) {
        return new ValidationError('a mentioned person is not a member of this project');
      }
    }
    for (const grantId of grantIds) {
      const problem = await this.agentProblem(projectId, grantId);
      if (problem !== null) return problem;
    }
    return null;
  }

  /**
   * Checks that an agent is connected to the project, for naming it or giving it a task.
   *
   * @param projectId - Where the comment or task is.
   * @param grantId - The agent's grant.
   * @returns What is wrong, or null when the agent is connected.
   * @throws {Error} Only on a storage failure.
   */
  async agentProblem(projectId: ProjectId, grantId: AgentGrantId): Promise<ValidationError | null> {
    const grant = await this.dependencies.grants.findById(grantId);
    const connected = grant !== null && grant.state !== 'REVOKED' && grant.coversProject(projectId);
    return connected ? null : new ValidationError('the agent is not connected to this project');
  }

  /**
   * Keeps whom a stored comment names, notifies the people and asks the agents. A person who names
   * themselves is not notified; an agent's own user is, when their agent names them.
   *
   * @param comment - The stored comment, task or reply.
   * @param author - Who wrote it.
   * @param targets - Whom it names, already checked with `problem`.
   * @param context - Request origin for the audit.
   * @throws {Error} Only on a storage failure.
   */
  async mention(comment: ReviewComment, author: ReviewItemAuthor, targets: ReviewMentionTargets, context?: RequestContext): Promise<void> {
    const userIds = distinct(targets.userIds);
    const grantIds = distinct(targets.grantIds);
    if (userIds.length + grantIds.length === 0) return;
    await this.dependencies.mentions.saveMany([
      ...userIds.map((targetUserId) => ReviewMention.create({ id: ReviewMentionId.create(randomUUID()), commentId: comment.id, targetUserId, targetGrantId: null })),
      ...grantIds.map((targetGrantId) => ReviewMention.create({ id: ReviewMentionId.create(randomUUID()), commentId: comment.id, targetUserId: null, targetGrantId })),
    ]);
    const requester = await this.requester(author);
    await this.notify(comment, requester, userIds);
    for (const grantId of grantIds) {
      await this.dependencies.decideAgentRequest.execute({ grantId, comment, author: requester, context });
    }
  }

  /**
   * Puts a task a person gave to an agent through the request rules.
   *
   * @param task - The task as assigned.
   * @param grantId - The agent's grant.
   * @param assignedBy - Who gave it.
   * @param context - Request origin for the audit.
   * @throws {Error} Only on a storage failure.
   */
  async askAssignee(task: ReviewComment, grantId: AgentGrantId, assignedBy: UserId, context?: RequestContext): Promise<void> {
    const author = await this.requester({ userId: assignedBy, agentName: null });
    await this.dependencies.decideAgentRequest.execute({ grantId, comment: task, author, context });
  }

  /**
   * Stores the new text of a comment or task and ends what others asked an agent for in it: they asked for
   * something else than what it says now. What the editor asked for stands.
   *
   * @param item - The comment, task or reply being rewritten.
   * @param editorId - Who rewrites it.
   * @param store - Stores the new text.
   * @returns What `store` answered.
   * @throws {Error} Only on a storage failure.
   */
  async reword<T>(item: Pick<ReviewComment, 'id'>, editorId: UserId, store: () => Promise<T>): Promise<T> {
    const { requests } = this.dependencies;
    // Before, so that nothing asked for the old text stands should this process end in between.
    await requests.withdrawAskedByOthers(item.id, editorId);
    const stored = await store();
    // After, for what was asked while the new text was being stored.
    await requests.withdrawAskedByOthers(item.id, editorId);
    return stored;
  }

  /** Names the author: the agent when one wrote, the person otherwise. */
  private async requester({ userId, agentName }: ReviewItemAuthor): Promise<AgentRequestAuthor> {
    if (agentName !== null) return { userId, displayName: agentName, kind: 'agent' };
    const user = await this.dependencies.users.findById(userId);
    return { userId, displayName: user?.displayName ?? '', kind: 'person' };
  }

  /** Puts the mention in each named person's notification centre. A failure is logged: the comment is stored. */
  private async notify(comment: ReviewComment, author: AgentRequestAuthor, userIds: readonly UserId[]): Promise<void> {
    const { projects, notifyUsers, logger } = this.dependencies;
    const recipientIds = userIds.filter((userId) => author.kind === 'agent' || !userId.equals(author.userId));
    if (recipientIds.length === 0) return;
    const project = await projects.findById(comment.projectId);
    const notified = await notifyUsers.execute({
      recipientIds,
      projectId: comment.projectId,
      subject: { type: 'ReviewComment', id: (comment.parentId ?? comment.id).value },
      content: { kind: 'MENTIONED', authorName: author.displayName, projectName: project?.name.value ?? '', excerpt: comment.body },
    });
    if (!notified.success) logger?.warn('failed to notify about a mention', { error: notified.error });
  }
}
