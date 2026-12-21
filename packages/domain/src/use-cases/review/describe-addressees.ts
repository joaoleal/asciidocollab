import type { AgentRequestNotDeliveredReason } from '@asciidocollab/primitives';
import type { ReviewComment } from '../../entities/review-comment';
import type { AgentRequestRepository } from '../../ports/agent/agent-request.repository';
import type { ReviewMentionRepository } from '../../ports/review/review-mention.repository';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { reviewNames, type AgentNames, type ReviewNamesDependencies } from './review-names';

/** The stores whom an item addresses is read from. */
export interface DescribeAddresseesDependencies extends ReviewNamesDependencies {
  /** Whom each comment names. */
  readonly mentions: Pick<ReviewMentionRepository, 'listForComments'>;
  /** Which agents were asked. */
  readonly requests: Pick<AgentRequestRepository, 'listForComments'>;
}

/** An agent with its grant. */
export interface NamedAgent extends AgentNames {
  /** Its grant. */
  readonly grantId: AgentGrantId;
}

/** Someone a comment names. */
export type NamedMention =
  | { readonly kind: 'person'; readonly userId: UserId; readonly displayName: string }
  | { readonly kind: 'agent'; readonly agent: NamedAgent };

/** What became of asking an agent. */
export interface NamedAgentRequest {
  /** The agent. */
  readonly agent: NamedAgent;
  /** Why it was not asked, or null when it was. */
  readonly notDeliveredReason: AgentRequestNotDeliveredReason | null;
  /** The member who asked; empty once that account is gone. */
  readonly requestedByName: string;
}

/** The agents and people in one review item, by name. */
export interface DescribedAddressees {
  /** The agent that wrote it, or null for a person. */
  readonly authorAgent: NamedAgent | null;
  /** The agent the task is assigned to, or null. */
  readonly assigneeAgent: NamedAgent | null;
  /** Whom it names. */
  readonly mentions: readonly NamedMention[];
  /** Each agent it asked, or should not have, with the outcome; the latest per agent. */
  readonly requests: readonly NamedAgentRequest[];
}

/**
 * Joins review items with the names of the agents and people in them.
 *
 * @param dependencies - The stores to join from.
 * @param items - Comments, tasks, replies and suggestions.
 * @returns The description of each item, by item id.
 * @throws {Error} Only on a storage failure.
 */
export async function describeAddressees(
  dependencies: DescribeAddresseesDependencies,
  items: readonly ReviewComment[],
): Promise<Map<string, DescribedAddressees>> {
  const ids = items.map(({ id }) => id);
  const names = reviewNames(dependencies);
  const agentOf = async (grantId: AgentGrantId): Promise<NamedAgent> => {
    const named = await names.agent(grantId);
    return { grantId, ...named };
  };
  const mentions = new Map<string, NamedMention[]>();
  for (const { commentId, targetUserId, targetGrantId } of await dependencies.mentions.listForComments(ids)) {
    const list = mentions.get(commentId.value) ?? [];
    if (targetUserId !== null) list.push({ kind: 'person', userId: targetUserId, displayName: await names.user(targetUserId) });
    if (targetGrantId !== null) list.push({ kind: 'agent', agent: await agentOf(targetGrantId) });
    mentions.set(commentId.value, list);
  }
  const requests = new Map<string, Map<string, NamedAgentRequest>>();
  for (const { commentId, grantId, notDeliveredReason, requestedById } of await dependencies.requests.listForComments(ids)) {
    const byAgent = requests.get(commentId.value) ?? new Map<string, NamedAgentRequest>();
    byAgent.set(grantId.value, { agent: await agentOf(grantId), notDeliveredReason, requestedByName: await names.user(requestedById) });
    requests.set(commentId.value, byAgent);
  }
  const described = new Map<string, DescribedAddressees>();
  for (const item of items) {
    described.set(item.id.value, {
      authorAgent: item.authorGrantId === null ? null : await agentOf(item.authorGrantId),
      assigneeAgent: item.assigneeGrantId === null ? null : await agentOf(item.assigneeGrantId),
      mentions: mentions.get(item.id.value) ?? [],
      requests: [...(requests.get(item.id.value)?.values() ?? [])],
    });
  }
  return described;
}
