import type { ReviewComment } from '../../entities/review-comment';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { ProjectEventPublisher } from '../../ports/events/project-event-publisher';
import type { Logger } from '../../ports/observability/logger';
import type { ReviewCommentRepository, SuggestionVersion } from '../../ports/review/review-comment.repository';
import type { RequestContext } from '../../types/request-context';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess } from '../audit-recording';
import { REVIEW_RESOURCE_TYPE } from './review-authorization';

/**
 * Why a listed suggestion was left alone: another version or state than the caller saw, gone, or its
 * document could not be reached, so that it is open as before and can be tried again.
 */
export type SkipReason = 'changed' | 'missing' | 'unavailable';

/** A suggestion a decision left alone. */
export interface SkippedSuggestion {
  /** The suggestion. */
  readonly id: ReviewCommentId;
  /** Why. */
  readonly reason: SkipReason;
}

/** What recording a decision about suggestions needs. */
export interface SuggestionAuditDependencies {
  /** Where decisions are recorded; a decided suggestion lives on only there. */
  readonly auditLog: AuditLogRepository;
  /** The grant a suggestion was made under. */
  readonly grants: Pick<AgentGrantRepository, 'findById'>;
  /** The originating agent's name. */
  readonly clients: Pick<AgentClientRepository, 'findById'>;
  /** Tells people and agents what changed. */
  readonly events: ProjectEventPublisher;
  /** Sink for an audit write that failed. */
  readonly logger?: Logger;
}

/** One decision, as it is recorded for each suggestion it is about. */
export interface SuggestionDecision {
  /** Who decided; null for the server itself. */
  readonly actorId: UserId | null;
  /** Where. */
  readonly projectId: ProjectId;
  /** What was decided. */
  readonly action: string;
  /** Facts about the decision beyond the suggestion's origin. */
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** The request origin. */
  readonly context?: RequestContext;
}

/**
 * Records one decision for each suggestion it is about, with the proposal and the agent each came from.
 *
 * @param dependencies - The audit log and the agents' names.
 * @param decision - Who decided what.
 * @param suggestions - The suggestions concerned.
 * @throws {Error} Only on a storage failure while naming the agents; a failed audit write is logged.
 */
export async function auditSuggestions(
  dependencies: SuggestionAuditDependencies,
  decision: SuggestionDecision,
  suggestions: readonly ReviewComment[],
): Promise<void> {
  const origins = new Map<string, Record<string, string>>();
  for (const item of suggestions) {
    const { operation, proposalId, grantId, requestedById } = item.suggestion ?? {};
    let origin = origins.get(grantId?.value ?? '');
    if (origin === undefined) {
      const grant = grantId ? await dependencies.grants.findById(grantId) : null;
      const client = grant === null ? null : await dependencies.clients.findById(grant.agentClientId);
      origin = {
        ...(grantId ? { grantId: grantId.value } : {}),
        ...(client === null ? {} : { clientId: client.id.value, agentName: client.name }),
      };
      origins.set(grantId?.value ?? '', origin);
    }
    await recordAuditSuccess(
      dependencies.auditLog,
      {
        actorId: decision.actorId,
        projectId: decision.projectId,
        action: decision.action,
        resourceType: REVIEW_RESOURCE_TYPE,
        resourceId: item.id.value,
        metadata: {
          operation,
          documentId: item.documentId?.value ?? null,
          ...origin,
          ...(proposalId ? { proposalId: proposalId.value } : {}),
          ...(requestedById ? { requestedById: requestedById.value } : {}),
          ...decision.metadata,
        },
        context: decision.context,
      },
      dependencies.logger,
    );
  }
}

/** Most text one request to the live side carries, in UTF-8 bytes; quoting it for the wire at most doubles it in practice. */
const LIVE_REQUEST_MAX_BYTES = 1_500_000;

/**
 * Splits work for one document into requests the live side takes. One item is always sent, however
 * large it is.
 *
 * @param items - The work, in order.
 * @param textsOf - The texts an item carries.
 * @returns The batches, in order.
 */
export function inLiveBatches<T>(items: readonly T[], textsOf: (item: T) => readonly string[]): T[][] {
  const batches: T[][] = [];
  let room = 0;
  for (const item of items) {
    const size = textsOf(item).reduce((sum, text) => sum + Buffer.byteLength(text, 'utf8'), 0);
    const batch = batches.at(-1);
    if (batch === undefined || size > room) {
      batches.push([item]);
      room = LIVE_REQUEST_MAX_BYTES - size;
    } else {
      batch.push(item);
      room -= size;
    }
  }
  return batches;
}

/**
 * Says why listed suggestions were not acted on.
 *
 * @param reviews - Where the suggestions are.
 * @param projectId - The project they were looked for in.
 * @param listed - What the caller listed.
 * @param acted - The ids acted on.
 * @param unreached - The ids left open because their document could not be reached.
 * @returns The others, in the order listed.
 * @throws {Error} Only on a storage failure.
 */
export async function skippedSuggestions(
  reviews: Pick<ReviewCommentRepository, 'findSuggestions'>,
  projectId: ProjectId,
  listed: readonly Pick<SuggestionVersion, 'id'>[],
  acted: ReadonlySet<string>,
  unreached: ReadonlySet<string> = new Set(),
): Promise<SkippedSuggestion[]> {
  const left = listed.filter(({ id }) => !acted.has(id.value));
  if (left.length === 0) return [];
  const present = await reviews.findSuggestions(projectId, left.map(({ id }) => id));
  const known = new Set(present.map((item) => item.id.value));
  return left.map(({ id }) => {
    if (!known.has(id.value)) return { id, reason: 'missing' };
    return { id, reason: unreached.has(id.value) ? 'unavailable' : 'changed' };
  });
}
