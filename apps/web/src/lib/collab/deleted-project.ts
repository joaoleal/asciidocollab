import { COLLAB_PROJECT_DELETED } from '@asciidocollab/shared';
import { projectsApi } from '@/lib/api/projects';
import { ApiError } from '@/lib/api/transport';

/**
 * Reads from a provider's `close` event whether the server ended the session because the project was deleted.
 *
 * @param payload - What the event carries.
 * @returns True only for that reason; a lost connection has none.
 */
export function endedByProjectDeletion(payload: unknown): boolean {
  if (typeof payload !== 'object' || payload === null || !('event' in payload)) return false;
  const { event } = payload;
  return typeof event === 'object' && event !== null && 'reason' in event && event.reason === COLLAB_PROJECT_DELETED;
}

/**
 * Asks the API whether a project is gone. A collaboration session that is refused does not say why, and
 * somebody who was offline during the deletion was not told.
 *
 * @param projectId - Which one to ask about.
 * @returns True only when the API itself says so, by its error code: a proxy can answer 404 while the API restarts.
 */
export async function isProjectDeleted(projectId: string): Promise<boolean> {
  try {
    await projectsApi.get(projectId);
    return false;
  } catch (error) {
    return error instanceof ApiError && error.status === 404 && error.code === 'NOT_FOUND';
  }
}
