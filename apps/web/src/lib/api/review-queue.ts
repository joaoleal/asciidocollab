/** Review queue API client: what waits for a person's decision in a project, and its count. */
import type { ReviewQueueCountDto, ReviewQueuePageDto } from '@asciidocollab/shared';
import { apiRequest } from '@/lib/api/transport';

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
   * Lists the first page of what waits for a decision, oldest first.
   *
   * @param projectId - Whose waiting items are listed.
   * @returns The entries, the total and the next cursor.
   */
  async queue(projectId: string): Promise<ReviewQueuePageDto> {
    return apiRequest(`/projects/${encodeURIComponent(projectId)}/review-queue`);
  },
};
