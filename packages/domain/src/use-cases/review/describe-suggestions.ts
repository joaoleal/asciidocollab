import type { Proposal } from '../../entities/proposal';
import type { ReviewComment } from '../../entities/review-comment';
import type { DocumentRepository } from '../../ports/file-tree/document.repository';
import type { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import type { ProposalRepository } from '../../ports/review/proposal.repository';
import type { DocumentId } from '../../value-objects/ids/document-id';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { remembered, reviewNames, type ReviewNamesDependencies } from './review-names';

/** The stores a suggestion's names, file and proposal come from. */
export interface DescribeSuggestionsDependencies extends ReviewNamesDependencies {
  /** The document each text suggestion is in. */
  readonly documents: Pick<DocumentRepository, 'findById'>;
  /** The file tree. */
  readonly fileNodes: Pick<FileNodeRepository, 'findById'>;
  /** The proposals suggestions came with. */
  readonly proposals: Pick<ProposalRepository, 'findByIds'>;
}

/** A suggestion with what a reviewer reads it by. */
export interface DescribedSuggestion {
  /** The suggestion. */
  readonly suggestion: ReviewComment;
  /** The file it changes; null once that file is gone. */
  readonly file: { readonly fileNodeId: FileNodeId; readonly path: string } | null;
  /** The proposal it came with; null for a person's own suggestion. */
  readonly proposal: Proposal | null;
  /** The agent's name, untrusted plain text; null for a person's own suggestion. */
  readonly agentName: string | null;
  /** The person who made it or whom the agent acts for; empty once that account is gone. */
  readonly userName: string;
  /** The member who asked the agent for it, or null. */
  readonly requestedByName: string | null;
}

/**
 * Joins suggestions with their file, proposal and the names of who made them.
 *
 * @param dependencies - The stores to join from.
 * @param projectId - The project all of them are in.
 * @param suggestions - What reviewers are about to read.
 * @returns One description per suggestion, in the same order.
 * @throws {Error} Only on a storage failure.
 */
export async function describeSuggestions(
  dependencies: DescribeSuggestionsDependencies,
  projectId: ProjectId,
  suggestions: readonly ReviewComment[],
): Promise<DescribedSuggestion[]> {
  const proposalIds = new Map(suggestions.flatMap(({ suggestion }) => (suggestion?.proposalId ? [[suggestion.proposalId.value, suggestion.proposalId]] : [])));
  const found = proposalIds.size === 0 ? [] : await dependencies.proposals.findByIds(projectId, [...proposalIds.values()]);
  const proposals = new Map(found.map((proposal) => [proposal.id.value, proposal]));

  const fileOf = remembered(async (documentId: DocumentId) => {
    const document = await dependencies.documents.findById(documentId);
    const node = document === null ? null : await dependencies.fileNodes.findById(document.fileNodeId);
    return node === null ? null : { fileNodeId: node.id, path: node.path.value.replace(/^\/+/, '') };
  });
  const names = reviewNames(dependencies);

  const described: DescribedSuggestion[] = [];
  for (const suggestion of suggestions) {
    const { proposalId = null, grantId = null, requestedById = null } = suggestion.suggestion ?? {};
    const fromAgent = proposalId !== null || grantId !== null;
    const agent = grantId === null ? null : await names.agent(grantId);
    described.push({
      suggestion,
      file: suggestion.documentId === null ? null : await fileOf(suggestion.documentId),
      proposal: proposalId === null ? null : (proposals.get(proposalId.value) ?? null),
      agentName: fromAgent ? (agent?.agentName ?? '') : null,
      userName: suggestion.authorId === null ? '' : await names.user(suggestion.authorId),
      requestedByName: requestedById === null ? null : await names.user(requestedById),
    });
  }
  return described;
}
