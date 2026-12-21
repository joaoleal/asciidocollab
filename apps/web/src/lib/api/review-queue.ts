/** Review queue API client: what waits for a person's decision in a project, and its count. */
import type { ReviewQueueCountDto, ReviewQueuePageDto } from '@asciidocollab/shared';
import { apiRequest } from '@/lib/api/transport';

/** What of the review queue to list. */
export interface ReviewQueueQuery {
  /** Only items of this agent grant. */
  agent?: string;
  /** Only items about this file. */
  file?: string;
  /** Where the page starts, from the page before. */
  cursor?: string | null;
}

/** Calls behind the review count in the project header and the review panel. */
export const reviewQueueApi = {
  /**
   * Counts the open suggestions and pending actions.
   *
   * @param projectId - Whose waiting items are counted.
   * @returns The counts by kind and together.
   */
  async count(projectId: string): Promise<ReviewQueueCountDto> {
    return apiRequest(`/projects/${encodeURIComponent(projectId)}/review-queue/count`);
  },

  /**
   * Lists a page of what waits for a decision, oldest first.
   *
   * @param projectId - Whose waiting items are listed.
   * @param query - Which agent's grant and which file to keep to, and where the page starts.
   * @returns The entries, the total and the next cursor.
   */
  async queue(projectId: string, query: ReviewQueueQuery = {}): Promise<ReviewQueuePageDto> {
    const search = new URLSearchParams();
    for (const [name, value] of Object.entries(query)) if (typeof value === 'string' && value !== '') search.set(name, value);
    const suffix = search.size > 0 ? `?${search}` : '';
    return apiRequest(`/projects/${encodeURIComponent(projectId)}/review-queue${suffix}`);
  },
};
