import { ProjectId } from '../../value-objects/ids/project-id';
import { DomainError } from '../../errors/domain-error';
import { LandingUnfinishedError } from '../../errors/git/landing-unfinished';
import { Logger } from '../../ports/observability/logger';
import { Result } from '../../types/result';

/**
 * Runs the part of a git action that follows once git has changed the project's files: telling the file
 * tree, the documents and the repository link. It can not simply fail, because that would leave the
 * project half changed for good. Whatever goes wrong is answered as {@link LandingUnfinishedError}, upon
 * which the operation must stay running so that it is picked up again.
 *
 * @param projectId - The project, for the log.
 * @param logger - Where the reason goes, which the caller does not get to see.
 * @param land - The work. Must be safe to run again from the start.
 * @returns What `land` returns when it succeeds.
 */
export async function landCompletely<T>(
  projectId: ProjectId,
  logger: Logger | undefined,
  land: () => Promise<Result<T, DomainError>>,
): Promise<Result<T, LandingUnfinishedError>> {
  let reason: string;
  try {
    const landed = await land();
    if (landed.success) return landed;
    reason = landed.error.message;
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
  }
  logger?.warn('Git changes have not reached the whole project yet', { projectId: projectId.value, error: reason });
  return { success: false, error: new LandingUnfinishedError() };
}
