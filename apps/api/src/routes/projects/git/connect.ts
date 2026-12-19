import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ProjectId, UserId, type GitRepository } from '@asciidocollab/domain';
import { GitWorkerTransportError } from '@asciidocollab/infrastructure';
import { GIT_ACCOUNT_USERNAME_MAX_LENGTH, isGitProvider, type GitRepositoryDto } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { requireOwnerRole } from '../../../lib/git-write-lock';
import { sendConnectUnfinishedResponse, sendGitErrorResponse, sendGitWorkerUnavailableResponse } from '../../../lib/git-error-response';

/** What became of a connect whose answer from the worker was lost. */
type LostConnectOutcome =
  | { readonly status: 'connected'; readonly repository: GitRepository }
  | { readonly status: 'under_way' }
  | { readonly status: 'not_begun' };

/**
 * Reads what became of a connect whose answer from the worker was lost: the link the worker saved for
 * `actorId` since; or, with no link yet, a worker still holding the project, which on a project that is
 * not connected can only be that connect at work. Anything else, a link somebody else saved included,
 * or state that cannot be read, is a connect that never began as far as the caller can tell.
 */
async function whatBecameOfConnect(request: FastifyRequest, projectId: ProjectId, actorId: UserId): Promise<LostConnectOutcome> {
  let outcome: LostConnectOutcome;
  try {
    const repository = await request.server.repos.gitRepository.findByProjectId(projectId);
    if (repository === null) {
      outcome = (await request.server.repos.gitOperation.isGuardedByWorker(projectId)) ? { status: 'under_way' } : { status: 'not_begun' };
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

/** The wire shape of a repository link the worker saved, read back from the database. */
function toGitRepositoryDto(repository: GitRepository): GitRepositoryDto {
  const provider = repository.provider.value;
  if (!isGitProvider(provider)) throw new Error(`Unexpected git provider "${provider}" stored for a repository`);
  return {
    id: repository.id.value,
    projectId: repository.projectId.value,
    provider,
    remoteUrl: repository.remoteUrl,
    currentBranch: repository.currentBranch,
    defaultBranch: repository.defaultBranch,
    syncStatus: repository.syncStatus,
    lastSyncAt: repository.lastSyncAt === null ? null : repository.lastSyncAt.toISOString(),
    connectedByUserId: repository.connectedByUserId === null ? null : repository.connectedByUserId.value,
    createdAt: repository.createdAt.toISOString(),
  };
}

/** Body accepted by `POST /projects/:projectId/git/connect`. */
interface GitConnectBody {
  /** The git hosting provider: `'github'`, `'gitlab'`, `'bitbucket'` (Cloud), or `'bitbucket-datacenter'`. */
  provider: string;
  /** The URL of the already-existing remote repository to attach this project to. */
  remoteUrl: string;
  /** The plaintext access token to authenticate with. Never echoed back or logged. */
  token: string;
  /** The account username a Bitbucket Data Center personal token belongs to. Never echoed back or logged. */
  accountUsername?: string;
  /** The branch to track. Defaults to the remote's own default branch (`main` for an empty remote). */
  branch?: string;
}

/**
 * Registers `POST /projects/:projectId/git/connect` — attaches the project's current files to an
 * EXISTING remote the caller already has (no clone, no push): a `git ls-remote`
 * connectivity/authentication preflight, then the encrypted credential and the project's
 * `GitRepository` link are saved.
 *
 * Unlike `POST /projects/:projectId/git/initialize` (which stages an ASYNC init/commit/push against
 * an expected-empty remote), this route is SYNCHRONOUS: the preflight must run against the real
 * `GitCommandRunner`, which lives only in the git-worker, so this route calls the worker's own
 * internal `connect` RPC rather than a domain use case directly — mirroring how `commit`/`status`
 * reach the worker. `ConnectRepositoryUseCase` (constructed worker-side) self-gates OWNER and saves
 * the credential itself; the `requireOwnerRole` check here is defense-in-depth, run BEFORE the
 * worker call.
 *
 * The worker finishes connecting whether or not the API still waits, so when its answer is lost (a
 * timeout, a dropped connection) the route reads the repository link back and answers 201 when the
 * worker saved one for this caller. With no link yet but a worker still holding the project, the
 * connect is under way: it is watched, so the project's clients hear when it is done, and answered
 * 409 `connect_unfinished`. Only otherwise is the worker unavailable.
 *
 * @param app - The Fastify instance the endpoint is registered on.
 */
export async function gitConnectRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Params: { projectId: string }; Body: GitConnectBody }>(
    '/api/projects/:projectId/git/connect',
    {
      config: {
        rateLimit: {
          max: app.config.git.rateLimitMax,
          timeWindow: app.config.git.rateLimitWindow,
        },
      },
      schema: {
        params: {
          type: 'object',
          required: ['projectId'],
          properties: { projectId: { type: 'string' } },
        },
        body: {
          type: 'object',
          required: ['provider', 'remoteUrl', 'token'],
          properties: {
            provider: { type: 'string', minLength: 1 },
            remoteUrl: { type: 'string', minLength: 1 },
            token: { type: 'string', minLength: 1 },
            accountUsername: { type: 'string', maxLength: GIT_ACCOUNT_USERNAME_MAX_LENGTH },
            branch: { type: 'string', minLength: 1 },
          },
        },
      },
    },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);

      const ownerCheck = await requireOwnerRole(request, actorId, projectId);
      if (!ownerCheck.success) {
        return sendGitErrorResponse(reply, ownerCheck.error.name);
      }

      const { provider, remoteUrl, token, accountUsername, branch } = request.body;

      const connectedBefore = await request.server.repos.gitRepository.findByProjectId(projectId);
      let result;
      try {
        result = await request.server.stores.gitWorkerClient.connect({
          projectId: projectId.value,
          actorId: actorId.value,
          provider,
          remoteUrl,
          token,
          ...(accountUsername === undefined ? {} : { accountUsername }),
          ...(branch === undefined ? {} : { branch }),
        });
      } catch (error) {
        if (error instanceof GitWorkerTransportError) {
          // The worker finishes connecting whether or not anybody still waits for it: a link it saved
          // for this caller since is this request's.
          const outcome: LostConnectOutcome =
            connectedBefore === null ? await whatBecameOfConnect(request, projectId, actorId) : { status: 'not_begun' };
          if (outcome.status === 'connected') return reply.status(201).send({ repository: toGitRepositoryDto(outcome.repository) });
          if (outcome.status === 'under_way') {
            // Still at it: everybody on the project is told once the worker lets go of it.
            request.server.gitOperationWatcher.watchConnect(projectId);
            return sendConnectUnfinishedResponse(reply);
          }
          return sendGitWorkerUnavailableResponse(reply);
        }
        throw error;
      }

      if (!result.ok) {
        return sendGitErrorResponse(reply, result.error);
      }

      const { repository } = result.data;
      if (!isGitProvider(repository.provider)) {
        // The worker already validated this against GitProvider.create before ever saving the
        // row, so it is one of the DTO's own provider literals by construction.
        throw new Error(`Unexpected git provider "${repository.provider}" persisted by the worker`);
      }
      const dto: GitRepositoryDto = {
        id: repository.id,
        projectId: repository.projectId,
        provider: repository.provider,
        remoteUrl: repository.remoteUrl,
        currentBranch: repository.currentBranch,
        defaultBranch: repository.defaultBranch,
        syncStatus: repository.syncStatus,
        lastSyncAt: repository.lastSyncAt,
        connectedByUserId: repository.connectedByUserId,
        createdAt: repository.createdAt,
      };
      return reply.status(201).send({ repository: dto });
    },
  );
}
