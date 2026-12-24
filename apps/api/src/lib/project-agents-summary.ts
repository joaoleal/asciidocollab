import type { ProjectAgentsSummary } from '@asciidocollab/domain';
import type { ProjectAgentsSummaryDto } from '@asciidocollab/shared';

/**
 * Maps a project's agent summary to what its card receives, on the project list and in every change to it.
 *
 * @param summary - The policy and until when each active agent counts.
 * @returns The wire summary, with ISO times.
 */
export function projectAgentsSummaryDto(summary: ProjectAgentsSummary): ProjectAgentsSummaryDto {
  return { policyMode: summary.policyMode, activeUntil: summary.activeUntil.map((until) => until?.toISOString() ?? null) };
}
