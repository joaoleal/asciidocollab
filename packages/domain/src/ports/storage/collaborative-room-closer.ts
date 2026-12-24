import { ProjectId } from '../../value-objects/ids/project-id';
import { Result } from '../../types/result';

/**
 * Port for ending the live editing sessions of a project that was deleted.
 *
 * People may have the project open while its owner deletes it. Without this they would go on typing into
 * documents that nothing saves any more. What they typed last is dropped, never written back.
 */
export interface CollaborativeRoomCloser {
  /**
   * Disconnects everyone who has the project open and tells them why.
   *
   * @param projectId - The project, whose records are already gone.
   * @returns Success once they are disconnected; or an error when the request could not be delivered
   *   (for instance, the collaboration server is unreachable or did not answer in time).
   */
  closeProject(projectId: ProjectId): Promise<Result<void, Error>>;
}
