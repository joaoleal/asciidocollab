import type { DescribedSuggestion } from '@asciidocollab/domain';
import { untrustedText } from '@asciidocollab/shared';
import type { SuggestionDto } from '@asciidocollab/shared';

/**
 * Maps a suggestion to what its reviewers see: its change, its file, the new image it brings, its proposal and
 * who made it.
 *
 * @param described - A suggestion with its file, proposal and names.
 * @returns The wire shape.
 * @throws {Error} For an item that is no suggestion.
 */
export function toSuggestionDto({ suggestion: item, file, image, proposal, agentName, userName, requestedByName }: DescribedSuggestion): SuggestionDto {
  const { suggestion, outcome } = item;
  if (suggestion === null || outcome === null) throw new Error(`Review item ${item.id.value} is not a suggestion`);
  return {
    id: item.id.value,
    proposal:
      proposal === null
        ? null
        : { id: proposal.id.value, title: untrustedText(proposal.title), rationale: untrustedText(proposal.rationale) },
    grantId: suggestion.grantId?.value ?? null,
    fileId: file?.fileNodeId?.value ?? null,
    filePath: file?.path ?? null,
    line: item.anchor?.lineHint ?? null,
    op: suggestion.operation,
    outcome,
    expected: untrustedText(item.anchor?.quote?.exact ?? ''),
    text: suggestion.text === null ? null : untrustedText(suggestion.text),
    image: image === null ? null : { mediaType: image.mediaType, replacedFileId: image.replacedFileId?.value ?? null },
    rationale: item.body === '' ? null : untrustedText(item.body),
    author: agentName === null ? { displayName: userName, kind: 'person' } : { displayName: agentName, kind: 'agent' },
    actsFor: agentName === null ? null : userName,
    askedBy: requestedByName,
    answersThreadId: suggestion.answersThreadId?.value ?? null,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}
