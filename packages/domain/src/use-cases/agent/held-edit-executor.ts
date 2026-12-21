import { ApplyOutcomeUnknownError } from '../../errors/content/apply-outcome-unknown';
import { DeadlineExceededError } from '../../errors/content/deadline-exceeded';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { DocumentRepository } from '../../ports/file-tree/document.repository';
import type { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { ApplyAnchoredEditsResult, CollaborativeDocumentService } from '../../ports/storage/collaborative-document-service';
import type { AgentAuthorizer } from '../../services/agent-authorizer';
import { agentNameOf, appliedRanges, settleAgentEdit, type AgentEditSettlement } from './agent-edit-support';
import { agentPath, projectFile } from './agent-read-support';
import type { ApprovedAction, ExecutionFailure, PendingActionExecutor } from './decide-pending-action';
import { readHeldEdit } from './held-edit-payload';

/** What making an approved change to a file touches. */
export interface HeldEditExecutorDependencies extends AgentEditSettlement {
  /** Decides whether the agent could still make the change itself. */
  readonly authorizer: AgentAuthorizer;
  /** Whose agent it is. */
  readonly grants: Pick<AgentGrantRepository, 'findById'>;
  /** The agent's name. */
  readonly clients: Pick<AgentClientRepository, 'findById'>;
  /** The file tree. */
  readonly fileNodes: Pick<FileNodeRepository, 'findById'>;
  /** The file's live document. */
  readonly documents: Pick<DocumentRepository, 'findByFileNodeId'>;
  /** Makes the change where its text still is. */
  readonly collaboration: Pick<CollaborativeDocumentService, 'applyAnchoredEdits'>;
  /** How long the live side may take, in milliseconds. */
  readonly collabDeadlineMs: number;
}

/** Says why nothing changed, or null when the change was made. */
function failureOf(result: ApplyAnchoredEditsResult): ExecutionFailure {
  if (result.kind !== 'evaluated') return 'The change does not fit the file any more. Nothing was changed.';
  const missed = result.outcomes.filter(({ status }) => status !== 'applied');
  if (missed.some(({ status }) => status === 'claimed')) return 'Another agent is working on this part of the file. Nothing was changed.';
  return missed.length === 0 ? null : 'The text was changed after the agent asked. Nothing was changed.';
}

/**
 * Makes a change to a file that a person approved: all of it or nothing, and only where the text the
 * agent wanted to replace still is. The agent must still be allowed to edit the file.
 */
export class HeldEditExecutor implements PendingActionExecutor {
  /**
   * @param dependencies - The stores and services the change touches.
   */
  constructor(private readonly dependencies: HeldEditExecutorDependencies) {}

  /** @inheritdoc */
  async run({ action, approvedById, context }: ApprovedAction): Promise<ExecutionFailure> {
    const { authorizer, clients, documents, collaboration, clock, collabDeadlineMs } = this.dependencies;
    const { projectId, grantId, payload } = action;
    const held = readHeldEdit(payload);
    if (held === null) return 'The request cannot be read any more.';
    const file = await projectFile(this.dependencies, projectId, held.fileNodeId);
    const document = file === null ? null : await documents.findByFileNodeId(file.id);
    if (file === null || document === null) return 'The file does not exist any more.';
    const grant = await this.dependencies.grants.findById(grantId);
    const agentName = grant === null ? '' : await agentNameOf(clients, grant);
    const decision = await authorizer.evaluate({ grantId }, projectId, 'edit', [agentPath(file)], {
      scope: 'files:write',
      ...(context === undefined ? {} : { context }),
    });
    if (!decision.allowed) {
      return decision.refusal.isNotInGrant() ? 'The agent has no access to this file any more.' : decision.refusal.detail;
    }
    const answer = await collaboration.applyAnchoredEdits({
      document: { projectId, yjsStateId: document.yjsStateId },
      baseVersion: null,
      mode: 'atomic',
      // The person approved exactly this removal.
      deletionThreshold: null,
      hold: false,
      attribution: { userId: decision.grant.userId, grantId, agentName },
      edits: held.edits.map(({ anchor, expected, replacement }) => ({ anchor: { kind: 'followed', anchor }, expected, replacement })),
      deadline: new Date(clock.now().getTime() + collabDeadlineMs),
    });
    const approval = { actionId: action.id, approvedById, requestedById: action.requestedById };
    const change = { grant: decision.grant, agentName, file, document, approval, ...(context === undefined ? {} : { context }) };
    if (!answer.success) {
      if (answer.error instanceof ApplyOutcomeUnknownError) {
        await settleAgentEdit(this.dependencies, { ...change, landed: null });
        return 'The answer was lost, so the change may have been made. Check the file.';
      }
      return answer.error instanceof DeadlineExceededError
        ? 'The document did not answer in time. Nothing was changed.'
        : 'The document could not be reached. Nothing was changed.';
    }
    const failure = failureOf(answer.value);
    if (failure === null && answer.value.kind === 'evaluated') {
      const { outcomes, removedChars } = answer.value;
      await settleAgentEdit(this.dependencies, { ...change, landed: { ranges: appliedRanges(outcomes), removedChars } });
    }
    return failure;
  }
}
