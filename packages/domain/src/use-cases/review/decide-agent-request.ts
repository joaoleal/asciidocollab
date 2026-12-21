import { randomUUID } from 'node:crypto';
import type { AgentRequestNotDeliveredReason } from '@asciidocollab/primitives';
import { AUDIT_AGENT_REQUESTED } from '../../audit-actions';
import { AgentRequest } from '../../entities/agent/agent-request';
import type { ReviewComment } from '../../entities/review-comment';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { AgentRequestRepository } from '../../ports/agent/agent-request.repository';
import type { ProjectEventPublisher } from '../../ports/events/project-event-publisher';
import type { DocumentRepository } from '../../ports/file-tree/document.repository';
import type { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import type { Logger } from '../../ports/observability/logger';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { Clock } from '../../ports/time/clock';
import type { AgentAuthorizer } from '../../services/agent-authorizer';
import type { RequestContext } from '../../types/request-context';
import { roleMeets } from '../../value-objects/agent/scope';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import { AgentRequestId } from '../../value-objects/ids/agent-request-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { agentPath, projectFile } from '../agent/agent-read-support';
import { recordAuditSuccess } from '../audit-recording';

/** Who wrote the comment that addresses an agent. */
export interface AgentRequestAuthor {
  /** The person, or the user whose agent wrote it. */
  readonly userId: UserId;
  /** The name the addressed agent is told: the person's, or the writing agent's. */
  readonly displayName: string;
  /** Whether a person or an agent wrote it. */
  readonly kind: 'person' | 'agent';
}

/** One agent addressed in one comment. */
export interface DecideAgentRequestInput {
  /** The grant of the agent addressed. */
  readonly grantId: AgentGrantId;
  /** The stored comment, task or reply that addresses it. */
  readonly comment: ReviewComment;
  /** Who wrote it. */
  readonly author: AgentRequestAuthor;
  /** Request origin for the audit. */
  readonly context?: RequestContext;
}

/** What deciding reads, and where the decision goes. */
export interface DecideAgentRequestDependencies {
  /** Tells whether the agent can read the thread now. */
  readonly authorizer: Pick<AgentAuthorizer, 'canReadReview'>;
  /** The addressed agent's grant. */
  readonly grants: Pick<AgentGrantRepository, 'findById'>;
  /** The author's role. */
  readonly members: Pick<ProjectMemberRepository, 'findByCompositeKey'>;
  /** The thread's document. */
  readonly documents: Pick<DocumentRepository, 'findById'>;
  /** The thread's file. */
  readonly fileNodes: Pick<FileNodeRepository, 'findById'>;
  /** Where the request is kept, for the thread to show. */
  readonly requests: Pick<AgentRequestRepository, 'save'>;
  /** Carries the request to the agent. */
  readonly events: ProjectEventPublisher;
  /** Where the request is recorded. */
  readonly auditLog: AuditLogRepository;
  /** The time of the request. */
  readonly clock: Clock;
  /** Sink for a failed audit write. */
  readonly logger?: Logger;
}

/**
 * Decides whether a comment that addresses an agent reaches it. Comment text is untrusted, so only the
 * agent's own user may direct it, and other editors when that user allowed it in the grant. What an
 * agent writes never directs an agent, which keeps two of them from calling each other in a loop. Every
 * request is kept, sent or not, so that the thread can say what happened and later work can name who asked.
 */
export class DecideAgentRequest {
  /**
   * @param dependencies - The stores and services the decision needs.
   */
  constructor(private readonly dependencies: DecideAgentRequestDependencies) {}

  /**
   * Decides, records and, when allowed, sends one request.
   *
   * @param input - The agent, the comment and its author.
   * @returns The recorded request, with the reason when the agent was not told.
   * @throws {Error} Only on a storage failure.
   */
  async execute(input: DecideAgentRequestInput): Promise<AgentRequest> {
    const { grantId, comment, author, context } = input;
    const { requests, events, auditLog, clock, logger } = this.dependencies;
    const reason = await this.reasonNotToAsk(input);
    const request = AgentRequest.create({
      id: AgentRequestId.create(randomUUID()),
      commentId: comment.id,
      grantId,
      requestedById: author.userId,
      delivered: reason === null,
      notDeliveredReason: reason,
      createdAt: clock.now(),
    });
    await requests.save(request);
    const threadId = (comment.parentId ?? comment.id).value;
    await recordAuditSuccess(
      auditLog,
      {
        actorId: author.userId,
        projectId: comment.projectId,
        action: AUDIT_AGENT_REQUESTED,
        resourceType: 'AgentRequest',
        resourceId: request.id.value,
        metadata: { grantId: grantId.value, threadId, delivered: request.delivered, reason },
        context,
      },
      logger,
    );
    if (request.delivered) {
      events.publish(comment.projectId, {
        type: 'agent-request',
        requestId: request.id.value,
        grantId: grantId.value,
        threadId,
        from: { displayName: author.displayName, kind: author.kind },
        text: comment.body,
      });
    }
    return request;
  }

  /** Finds why the agent must not be told, checking who asks before what the agent can reach. */
  private async reasonNotToAsk({ grantId, comment, author }: DecideAgentRequestInput): Promise<AgentRequestNotDeliveredReason | null> {
    const { authorizer, grants, members } = this.dependencies;
    if (author.kind === 'agent') return 'FROM_AGENT';
    const grant = await grants.findById(grantId);
    if (grant === null) return 'GRANT_INACTIVE';
    if (!grant.userId.equals(author.userId)) {
      const member = await members.findByCompositeKey(comment.projectId, author.userId);
      const mayEdit = member !== null && roleMeets(member.role.value, 'editor');
      if (!mayEdit || !grant.allowRequestsFromEditors) return 'NOT_ALLOWED';
    }
    const path = await this.pathOf(comment);
    const reachable = path !== null && (await authorizer.canReadReview(grantId, comment.projectId, [path]));
    return reachable ? null : 'GRANT_INACTIVE';
  }

  /** Finds the file the comment is on, or null when it is gone. */
  private async pathOf(comment: ReviewComment): Promise<string | null> {
    if (comment.documentId === null) return null;
    const document = await this.dependencies.documents.findById(comment.documentId);
    const file = document === null ? null : await projectFile(this.dependencies, comment.projectId, document.fileNodeId);
    return file === null ? null : agentPath(file);
  }
}
