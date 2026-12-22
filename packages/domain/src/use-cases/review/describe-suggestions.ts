import type { Proposal } from '../../entities/proposal';
import type { ReviewComment } from '../../entities/review-comment';
import type { DocumentRepository } from '../../ports/file-tree/document.repository';
import type { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import type { ProposalRepository } from '../../ports/review/proposal.repository';
import type { StagedAssetRepository } from '../../ports/agent/staged-asset.repository';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { StagedAssetId } from '../../value-objects/ids/staged-asset-id';
import { mediaTypeEssence } from '../content/upload-validation';
import { reviewNames, type ReviewNamesDependencies } from './review-names';
import { suggestionTargets, type SuggestionTarget } from './suggestion-target';

/** The stores a suggestion's names, file and proposal come from. */
export interface DescribeSuggestionsDependencies extends ReviewNamesDependencies {
  /** The document each text suggestion is in. */
  readonly documents: Pick<DocumentRepository, 'findById'>;
  /** The file tree. */
  readonly fileNodes: Pick<FileNodeRepository, 'findById'>;
  /** The proposals suggestions came with. */
  readonly proposals: Pick<ProposalRepository, 'findByIds'>;
  /** The files agents staged, to tell an image apart. */
  readonly stagedAssets: Pick<StagedAssetRepository, 'findById'>;
}

/** The new image a binary change brings, shown beside the one it replaces. */
export interface SuggestedImage {
  /** What the new image is, such as `image/png`. */
  readonly mediaType: string;
  /** The file whose image it replaces, or null when it adds a file. */
  readonly replacedFileId: FileNodeId | null;
}

/** A suggestion with what a reviewer reads it by. */
export interface DescribedSuggestion {
  /** The suggestion. */
  readonly suggestion: ReviewComment;
  /** The file it changes, or the path of the one it creates; null once that file is gone. */
  readonly file: SuggestionTarget | null;
  /** The new image a binary change brings; null for any other change, and once the staged file is gone. */
  readonly image: SuggestedImage | null;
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

  const targetOf = suggestionTargets(dependencies, projectId);
  const names = reviewNames(dependencies);

  const described: DescribedSuggestion[] = [];
  for (const suggestion of suggestions) {
    const { proposalId = null, grantId = null, requestedById = null } = suggestion.suggestion ?? {};
    const fromAgent = proposalId !== null || grantId !== null;
    const agent = grantId === null ? null : await names.agent(grantId);
    const file = await targetOf(suggestion);
    described.push({
      suggestion,
      file,
      image: await imageOf(dependencies, projectId, suggestion, file),
      proposal: proposalId === null ? null : (proposals.get(proposalId.value) ?? null),
      agentName: fromAgent ? (agent?.agentName ?? '') : null,
      userName: suggestion.authorId === null ? '' : await names.user(suggestion.authorId),
      requestedByName: requestedById === null ? null : await names.user(requestedById),
    });
  }
  return described;
}

/**
 * Finds the new image a binary suggestion brings; the staged type was checked against the bytes when
 * they arrived.
 *
 * @param dependencies - The staged files.
 * @param projectId - The project the suggestion is in.
 * @param item - The suggestion.
 * @param target - The file it is about, or null once a replaced file is gone.
 * @returns The image, or null when it brings none.
 * @throws {Error} Only on a storage failure.
 */
async function imageOf(
  dependencies: Pick<DescribeSuggestionsDependencies, 'stagedAssets'>,
  projectId: ProjectId,
  item: ReviewComment,
  target: SuggestionTarget | null,
): Promise<SuggestedImage | null> {
  const details = item.suggestion;
  if (details === null || details.assetId === null) return null;
  if (details.operation !== 'ADD_BINARY' && details.operation !== 'REPLACE_BINARY') return null;
  const asset = await dependencies.stagedAssets.findById(projectId, StagedAssetId.create(details.assetId));
  if (asset === null || !mediaTypeEssence(asset.mimeType).startsWith('image/')) return null;
  return { mediaType: asset.mimeType, replacedFileId: target?.fileNodeId ?? null };
}
