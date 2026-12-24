import { Result } from '../../types/result';
import { ReviewComment } from '../../entities/review-comment';
import { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { UserId } from '../../value-objects/ids/user-id';
import { ReviewCommentRepository } from '../../ports/review/review-comment.repository';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { Logger } from '../../ports/observability/logger';
import { RequestContext } from '../../types/request-context';
import { DomainError } from '../../errors/domain-error';
import { ValidationError } from '../../errors/common/validation-error';
import { ReviewItemNotFoundError } from '../../errors/review/review-item-not-found';
import { ReviewOperationInvalidError } from '../../errors/review/review-operation-invalid';
import { ReviewItemChangedError } from '../../errors/review/review-item-changed';
import { AUDIT_REVIEW_ASSIGNED } from '../../audit-actions';
import { recordAuditSuccess } from '../audit-recording';
import { changeReviewItem } from './change-review-item';
import { requireProjectEditor } from './review-authorization';
import { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { AddressReviewItem } from './address-review-item';

/** Command to set (or clear) a task's assignee and optional due date. */
export interface AssignTaskCommand {
  /** The assignee's user id, or null to clear the assignment. */
  assigneeId: string | null;
  /** The connected agent to give the task to instead of a person; null or absent for none. */
  assigneeGrantId?: string | null;
  /** ISO due date, null to clear, or omitted to clear. */
  dueDate?: string | null;
  /**
   * The version (`updatedAt`, ISO) of the task the person saw when giving it to an agent: the agent acts on
   * the text, so it must be the text they read. Needed only when an agent newly gets the task.
   */
  seenUpdatedAt?: string | null;
}

/** Result of {@link AssignTaskUseCase.execute}. */
export interface AssignTaskResult {
  /** The updated task. */
  item: ReviewComment;
}

/**
 * Assigns a task to a user or a connected agent (or clears the assignment) and sets an optional due
 * date. Only a task-kind item may be assigned — a non-task is rejected via the
 * entity guard. Enforces editor/owner RBAC (audited denial) and records a success
 * audit entry.
 */
export class AssignTaskUseCase {
  /** Injects the repositories, whom an item addresses, and an optional logger. */
  constructor(
    private readonly reviewCommentRepo: ReviewCommentRepository,
    private readonly projectMemberRepo: ProjectMemberRepository,
    private readonly auditLogRepo: AuditLogRepository,
    private readonly addressees: AddressReviewItem,
    private readonly logger?: Logger,
  ) {}

  /**
   * @param actorId - The acting user.
   * @param projectId - The tenant scope.
   * @param reviewItemId - The task to assign.
   * @param command - The assignee and optional due date.
   * @param context - Optional request origin for audit metadata.
   */
  async execute(
    actorId: UserId,
    projectId: ProjectId,
    reviewItemId: ReviewCommentId,
    command: AssignTaskCommand,
    context?: RequestContext,
  ): Promise<Result<AssignTaskResult, DomainError>> {
    const denial = await requireProjectEditor(
      this.projectMemberRepo,
      this.auditLogRepo,
      { actorId, projectId, resourceId: reviewItemId.value, context },
      this.logger,
    );
    if (denial) return { success: false, error: denial };

    const found = await this.reviewCommentRepo.findById(projectId, reviewItemId);
    if (found === null) {
      return { success: false, error: new ReviewItemNotFoundError(reviewItemId.value) };
    }
    // The kind mismatch is the most fundamental error — a comment cannot be assigned
    // at all — so it takes precedence over assignee/due-date validation below.
    if (!found.isTask()) {
      return { success: false, error: new ReviewOperationInvalidError('only a task can be assigned') };
    }

    const assigneeId = command.assigneeId === null ? null : UserId.create(command.assigneeId);
    const dueDate = command.dueDate === null || command.dueDate === undefined ? null : new Date(command.dueDate);

    // Reject a due date that did not parse (e.g. "2026-02-30") so it never reaches the
    // DB as an Invalid Date and later blows up DTO serialization as an opaque 500.
    if (dueDate !== null && Number.isNaN(dueDate.getTime())) {
      return { success: false, error: new ValidationError('due date is not a valid date') };
    }

    // A task may only be assigned to a member of its project (FR-007). Reject a
    // non-member/nonexistent assignee rather than persisting a dangling assignment.
    if (assigneeId !== null) {
      const assigneeMembership = await this.projectMemberRepo.findByCompositeKey(projectId, assigneeId);
      if (assigneeMembership === null) {
        return { success: false, error: new ValidationError('assignee is not a member of this project') };
      }
    }

    const assigneeGrantId =
      command.assigneeGrantId === null || command.assigneeGrantId === undefined ? null : AgentGrantId.create(command.assigneeGrantId);
    if (assigneeGrantId !== null) {
      const problem = await this.addressees.agentProblem(projectId, assigneeGrantId);
      if (problem !== null) return { success: false, error: problem };
    }
    const seen = command.seenUpdatedAt === null || command.seenUpdatedAt === undefined ? null : new Date(command.seenUpdatedAt);
    if (assigneeGrantId !== null && !assigneeGrantId.equals(found.assigneeGrantId) && (seen === null || Number.isNaN(seen.getTime()))) {
      return { success: false, error: new ValidationError('the version of the task that was read is required to give it to an agent') };
    }
    let alreadyAssigned = false;
    const changed = await changeReviewItem(this.reviewCommentRepo, found, (item) => {
      alreadyAssigned = assigneeGrantId !== null && assigneeGrantId.equals(item.assigneeGrantId);
      // An agent newly asked acts on the text the person read, so a task changed since is refused, not given.
      if (assigneeGrantId !== null && !alreadyAssigned && item.updatedAt.getTime() !== seen?.getTime()) {
        return new ReviewItemChangedError(item.id.value);
      }
      item.assign(assigneeId, dueDate, assigneeGrantId);
      return null;
    });
    if (!changed.success) return changed;
    const item = changed.value;
    await recordAuditSuccess(
      this.auditLogRepo,
      {
        actorId,
        projectId,
        action: AUDIT_REVIEW_ASSIGNED,
        resourceType: 'ReviewComment',
        resourceId: item.id.value,
        metadata: { assigneeId: assigneeId?.value ?? null, assigneeGrantId: assigneeGrantId?.value ?? null },
        context,
      },
      this.logger,
    );
    // The agent was told when it got the task; a new due date is not a new request.
    if (assigneeGrantId !== null && !alreadyAssigned) {
      await this.addressees.askAssignee(item, assigneeGrantId, actorId, context);
    }
    return { success: true, value: { item } };
  }
}
