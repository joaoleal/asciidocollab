import { randomUUID } from 'node:crypto';
import { AUDIT_AGENT_EDITED } from '../../audit-actions';
import { AgentChangeMarker } from '../../entities/agent/agent-change-marker';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import type { Document } from '../../entities/document';
import type { FileNode } from '../../entities/file-node';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentChangeMarkerRepository } from '../../ports/agent/agent-change-marker.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { Logger } from '../../ports/observability/logger';
import type { AnchoredEditOutcome, FollowingRange } from '../../ports/storage/collaborative-document-service';
import type { Clock } from '../../ports/time/clock';
import type { RequestContext } from '../../types/request-context';
import { AgentChangeMarkerId } from '../../value-objects/ids/agent-change-marker-id';
import type { PendingActionId } from '../../value-objects/ids/pending-action-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess, type AuditSuccessRecord } from '../audit-recording';
import { agentPath } from './agent-read-support';
import { agentAuditOrigin } from './agent-review-support';

/** What settling an agent's change to a file touches. */
export interface AgentEditSettlement {
  /** The marks on changed text. */
  readonly markers: Pick<AgentChangeMarkerRepository, 'saveAll'>;
  /** Where the change is recorded. */
  readonly auditLog: Pick<AuditLogRepository, 'save'>;
  /** When it landed. */
  readonly clock: Clock;
  /** Sink for a mark or record that failed. */
  readonly logger?: Logger;
}

/** A change to a file that landed, or that may have. */
export interface LandedEdit {
  /** The grant it was made under. */
  readonly grant: AgentGrant;
  /** The name the agent goes by. */
  readonly agentName: string;
  /** The file. */
  readonly file: FileNode;
  /** Its live document. */
  readonly document: Pick<Document, 'id'>;
  /** What is known of it: where it landed, or null when the answer was lost and it may not have. */
  readonly landed: { readonly ranges: readonly FollowingRange[]; readonly removedChars: number } | null;
  /** The approved request it carries out, when a person had to approve it. */
  readonly approval: { readonly actionId: PendingActionId; readonly approvedById: UserId; readonly requestedById: UserId | null } | null;
  /** The request origin. */
  readonly context?: RequestContext;
}

/**
 * Finds the name an agent goes by.
 *
 * @param clients - The registered agents.
 * @param grant - The grant it acts under.
 * @returns Its name, or a general one when it is no longer registered.
 * @throws {Error} Only on a storage failure.
 */
export async function agentNameOf(clients: Pick<AgentClientRepository, 'findById'>, grant: AgentGrant): Promise<string> {
  const client = await clients.findById(grant.agentClientId);
  return client?.name ?? 'An agent';
}

/** Where the changes that landed really changed text; one whose text was there already is nowhere. */
export function appliedRanges(outcomes: readonly AnchoredEditOutcome[]): FollowingRange[] {
  return outcomes.flatMap((outcome) => (outcome.status === 'applied' && outcome.range !== null ? [outcome.range] : []));
}

/** Names how an edit ended, for its record. */
function outcomeOf(landed: LandedEdit['landed']): 'unknown' | 'unchanged' | 'applied' {
  if (landed === null) return 'unknown';
  return landed.ranges.length === 0 ? 'unchanged' : 'applied';
}

/**
 * Says what the audit log keeps of an agent's change to a file.
 *
 * @param edit - What changed, by whom, as far as it is known.
 * @returns The entry to store, naming the file, the agent and how the edit ended.
 */
export function agentEditRecord({ grant, agentName, file, landed, approval, context }: LandedEdit): AuditSuccessRecord {
  return {
    actorId: grant.userId,
    projectId: file.projectId,
    action: AUDIT_AGENT_EDITED,
    resourceType: 'FileNode',
    resourceId: file.id.value,
    metadata: {
      ...agentAuditOrigin(grant, agentName),
      path: agentPath(file),
      outcome: outcomeOf(landed),
      ...(landed === null ? {} : { changes: landed.ranges.length, removedChars: landed.removedChars }),
      ...(approval === null ? {} : { pendingActionId: approval.actionId.value, approvedById: approval.approvedById.value }),
      ...(approval?.requestedById == null ? {} : { requestedById: approval.requestedById.value }),
    },
    context,
  };
}

/**
 * Marks the text an agent changed and records the change. The text is in the document already, so a mark
 * or record that fails is logged and nothing more. A change whose answer was lost is recorded as such.
 *
 * @param dependencies - The marks, the audit log and the clock.
 * @param edit - What changed, by whom.
 */
export async function settleAgentEdit(dependencies: AgentEditSettlement, edit: LandedEdit): Promise<void> {
  const { markers, auditLog, clock, logger } = dependencies;
  const { grant, agentName, file, document, landed } = edit;
  const appliedAt = clock.now();
  try {
    const marks = (landed?.ranges ?? []).map((range) =>
      AgentChangeMarker.create({
        id: AgentChangeMarkerId.create(randomUUID()),
        documentId: document.id,
        anchorRelPos: range,
        grantId: grant.id,
        agentName,
        userId: grant.userId,
        appliedAt,
      }),
    );
    if (marks.length > 0) await markers.saveAll(marks);
  } catch (error) {
    logger?.warn('could not mark the text an agent changed', { error, fileNodeId: file.id.value });
  }
  await recordAuditSuccess(auditLog, agentEditRecord(edit), logger);
}
