import { randomUUID } from 'node:crypto';
import { AUDIT_REVIEW_REPLIED } from '../../audit-actions';
import { REVIEW_BODY_MAX_LEN } from '../../constants/review';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import { ReviewComment } from '../../entities/review-comment';
import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import { ValidationError } from '../../errors/common/validation-error';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { UserRepository } from '../../ports/user/user.repository';
import type { Result } from '../../types/result';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess } from '../audit-recording';
import type { AddressReviewItem, ReviewMentionTargets } from '../review/address-review-item';
import { REVIEW_RESOURCE_TYPE } from '../review/review-authorization';
import { reviewNames } from '../review/review-names';
import { agentPath, notFound, reportActivity, type AgentReadRequest } from './agent-read-support';
import { agentAuditOrigin, authorizeReview, reviewItemFile, type AgentReviewDependencies } from './agent-review-support';

/** The stores and services an agent's reply uses. */
export interface ReplyAsAgentDependencies extends AgentReviewDependencies {
  /** Who is in the project, to find the people a reply names. */
  readonly members: Pick<ProjectMemberRepository, 'findByProjectId'>;
  /** Which agents are connected, to find those a reply names. */
  readonly grants: Pick<AgentGrantRepository, 'findById' | 'listLiveForProject'>;
  /** Names of people. */
  readonly users: Pick<UserRepository, 'findById'>;
  /** Keeps whom the reply names and tells the people. */
  readonly addressees: AddressReviewItem;
}

/** Someone an agent names. An agent is only ever told display names, so that is what it answers with. */
export interface AgentNamedMention {
  /** The name as the agent read it. */
  readonly displayName: string;
  /** Whether it is a person or an agent. */
  readonly kind: 'person' | 'agent';
}

/** An agent's reply. */
export interface ReplyAsAgentInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
  /** The first item of the thread. */
  readonly threadId: ReviewCommentId;
  /** The reply. */
  readonly body: string;
  /** Whom it names. */
  readonly mentions: readonly AgentNamedMention[];
}

/**
 * Lets an agent reply in a thread on a file it may see. The people it names are notified like anyone
 * else; the agents it names are not asked for anything.
 */
export class ReplyAsAgentUseCase {
  /**
   * @param dependencies - The stores and services an agent's reply uses.
   */
  constructor(private readonly dependencies: ReplyAsAgentDependencies) {}

  /**
   * Checks and stores the reply, then tells the project and the people it names.
   *
   * @param request - The grant and request origin.
   * @param input - The thread, the reply and whom it names.
   * @returns The stored reply; a refusal, the same for a missing thread and one the grant does not
   *   reach; or a validation error for the text or a name.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, input: ReplyAsAgentInput): Promise<Result<ReviewComment, AgentRefusedError | ValidationError>> {
    const { reviews, addressees, events } = this.dependencies;
    const { projectId, threadId } = input;
    const thread = await reviews.findById(projectId, threadId);
    const file = thread === null || !thread.isRoot() ? null : await reviewItemFile(this.dependencies, projectId, thread);
    if (thread === null || file === null) {
      const refusal = await authorizeReview(this.dependencies, request, projectId, []);
      return refusal.success ? notFound() : refusal;
    }
    const paths = [agentPath(file)];
    const allowed = await authorizeReview(this.dependencies, request, projectId, paths);
    if (!allowed.success) return allowed;
    const { grant } = allowed.value;

    const body = input.body.trim();
    if (body === '') return { success: false, error: new ValidationError('A reply needs a text') };
    if (body.length > REVIEW_BODY_MAX_LEN) {
      return { success: false, error: new ValidationError(`A reply holds at most ${REVIEW_BODY_MAX_LEN} characters`) };
    }
    const targets = await this.targetsOf(projectId, input.mentions);
    if (targets === null) return { success: false, error: new ValidationError('A mention names nobody in this project') };
    const problem = await addressees.problem(projectId, targets);
    if (problem !== null) return { success: false, error: problem };

    // Finding the names took time, in which the agent may have lost its access.
    const still = await authorizeReview(this.dependencies, request, projectId, paths);
    if (!still.success) return still;
    const reply = new ReviewComment(
      ReviewCommentId.create(randomUUID()),
      projectId,
      thread.documentId,
      thread.id,
      'comment',
      body,
      grant.userId,
      null,
      null,
      null,
      null,
      null,
      null,
      undefined,
      null,
      null,
      grant.id,
    );
    await reviews.create(reply);
    const agentName = await this.settle(request, grant, reply, thread);
    await addressees.mention(reply, { userId: grant.userId, agentName }, targets, request.context);
    events.publish(projectId, { type: 'review-items-changed', documentId: thread.documentId?.value ?? null });
    await reportActivity(this.dependencies, grant, projectId, file);
    return { success: true, value: reply };
  }

  /** Finds everyone the names stand for, all of them when several share one, or null when a name is nobody's. */
  private async targetsOf(projectId: ProjectId, mentions: readonly AgentNamedMention[]): Promise<ReviewMentionTargets | null> {
    if (mentions.length === 0) return { userIds: [], grantIds: [] };
    const names = reviewNames(this.dependencies);
    const people: { id: UserId; name: string }[] = [];
    for (const { userId } of await this.dependencies.members.findByProjectId(projectId)) {
      people.push({ id: userId, name: await names.user(userId) });
    }
    const agents: { id: AgentGrantId; name: string }[] = [];
    for (const { id } of await this.dependencies.grants.listLiveForProject(projectId)) {
      const { agentName } = await names.agent(id);
      agents.push({ id, name: agentName });
    }
    const userIds: UserId[] = [];
    const grantIds: AgentGrantId[] = [];
    for (const { displayName, kind } of mentions) {
      const foundPeople = kind === 'person' ? people.filter(({ name }) => name === displayName) : [];
      const foundAgents = kind === 'agent' ? agents.filter(({ name }) => name === displayName) : [];
      if (foundPeople.length + foundAgents.length === 0) return null;
      userIds.push(...foundPeople.map(({ id }) => id));
      grantIds.push(...foundAgents.map(({ id }) => id));
    }
    return { userIds, grantIds };
  }

  /** Audits the reply with the agent's name, which it returns, and who asked for it. */
  private async settle(request: AgentReadRequest, grant: AgentGrant, reply: ReviewComment, thread: ReviewComment): Promise<string> {
    const { auditLog, clients, requests, logger } = this.dependencies;
    const client = await clients.findById(grant.agentClientId);
    const agentName = client?.name ?? 'An agent';
    const asked = await requests.findLastDelivered(thread.id, grant.id);
    await recordAuditSuccess(
      auditLog,
      {
        actorId: grant.userId,
        projectId: reply.projectId,
        action: AUDIT_REVIEW_REPLIED,
        resourceType: REVIEW_RESOURCE_TYPE,
        resourceId: reply.id.value,
        metadata: {
          ...agentAuditOrigin(grant, agentName),
          rootId: thread.id.value,
          documentId: thread.documentId?.value ?? null,
          ...(asked === null ? {} : { requestedById: asked.requestedById.value }),
        },
        context: request.context,
      },
      logger,
    );
    return agentName;
  }
}
