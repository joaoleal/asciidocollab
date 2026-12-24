import { ProjectId } from '../value-objects/ids/project-id';
import { FilePath } from '../value-objects/files/file-path';
import { ProjectFileStore } from '../ports/storage/project-file-store';
import { Logger } from '../ports/observability/logger';

/**
 * Removes the bytes of a file whose records are deleted, or were never made. What the caller does is
 * decided by then, so bytes that can not be removed are reported to the logger and stay.
 *
 * @param fileStore - Holds the bytes.
 * @param projectId - The project the file was in.
 * @param filePath - Where the bytes are.
 * @param logger - Told of a failure, when there is one to tell.
 * @returns Once they are removed, or the failure is logged.
 * @throws {Error} Never.
 */
export async function removeUnrecordedFile(
  fileStore: Pick<ProjectFileStore, 'remove'>,
  projectId: ProjectId,
  filePath: FilePath,
  logger?: Logger,
): Promise<void> {
  try {
    await fileStore.remove(projectId, filePath);
  } catch (error) {
    logger?.warn('Could not remove the bytes of a file that has no record', {
      projectId: projectId.value,
      path: filePath.value,
      error: error instanceof Error ? error.message : 'unknown',
    });
  }
}
