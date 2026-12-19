import type { FastifyRequest } from 'fastify';
import type { GitRepository, ProjectId, UserId } from '@asciidocollab/domain';

/** What became of a connect whose answer from the worker was lost. */
export type LostConnectOutcome =
  | { readonly status: 'connected'; readonly repository: GitRepository }
  | { readonly status: 'under_way' }
  | { readonly status: 'not_begun' };

/**
 * Reads what became of a connect whose answer from the worker was lost: the link the worker saved for
 * `actorId` since; or, with no link yet, a worker holding the project's guard for a connect, which the
 * guard records, so a worker busy with anything else is never taken for it. Anything else, a link
 * somebody else saved included, or state that cannot be read, is a connect that never began as far as
 * the caller can tell.
 *
 * Read only when the project had no link before the worker was called: one that was there already
 * says nothing about this connect.
 *
 * @param request - The request whose call to the worker failed; its server's repositories are read.
 * @param projectId - The project being connected.
 * @param actorId - The user the connect was made for.
 * @returns What became of the connect; never rejects.
 */
export async function whatBecameOfConnect(request: FastifyRequest, projectId: ProjectId, actorId: UserId): Promise<LostConnectOutcome> {
  let outcome: LostConnectOutcome;
  try {
    const repository = await request.server.repos.gitRepository.findByProjectId(projectId);
    if (repository === null) {
      outcome = (await request.server.repos.gitOperation.isGuardedByWorkerFor(projectId, 'CONNECT')) ? { status: 'under_way' } : { status: 'not_begun' };
    } else {
      const isTheCallers = repository.connectedByUserId?.equals(actorId) === true && repository.syncStatus !== 'DISCONNECTED';
      outcome = isTheCallers ? { status: 'connected', repository } : { status: 'not_begun' };
    }
  } catch (error) {
    request.log.warn({ err: error, projectId: projectId.value }, 'could not read whether a connect whose answer was lost went through');
    return { status: 'not_begun' };
  }
  request.log.warn({ projectId: projectId.value, outcome: outcome.status }, 'the git worker did not answer a connect in time');
  return outcome;
}
