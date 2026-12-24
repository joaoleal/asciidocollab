import type { ReviewComment } from '../../entities/review-comment';
import type { ProjectEventPublisher } from '../../ports/events/project-event-publisher';
import type { ProjectId } from '../../value-objects/ids/project-id';

/**
 * Tells everyone who watches a project that suggestions appeared, changed or are gone: the readers of
 * each document they are in, and for an agent's proposal the agent that sent it. Browsers get ids only;
 * a rejection's reason is for the agent.
 *
 * @param events - The project's event stream.
 * @param projectId - Where the suggestions are.
 * @param suggestions - The suggestions concerned.
 * @param reason - The reviewer's reason on a rejection, or null.
 */
export function announceSuggestions(
  events: ProjectEventPublisher,
  projectId: ProjectId,
  suggestions: readonly ReviewComment[],
  reason: string | null = null,
): void {
  const documents = new Set(suggestions.map((item) => item.documentId?.value ?? null));
  for (const documentId of documents) events.publish(projectId, { type: 'review-items-changed', documentId });

  const byProposal = new Map<string, { grantId: string | null; suggestionIds: string[] }>();
  for (const item of suggestions) {
    const proposalId = item.suggestion?.proposalId?.value;
    if (proposalId === undefined) continue;
    const group = byProposal.get(proposalId) ?? { grantId: item.suggestion?.grantId?.value ?? null, suggestionIds: [] };
    group.suggestionIds.push(item.id.value);
    byProposal.set(proposalId, group);
  }
  for (const [proposalId, { grantId, suggestionIds }] of byProposal) {
    events.publish(projectId, { type: 'proposal-changed', proposalId, grantId, suggestionIds, reason });
  }
}
