import type { FastifyInstance } from 'fastify';
import { GitProvider, ProjectId, UserId } from '@asciidocollab/domain';
import { GitWorkerTransportError, type GitWorkerStatusData } from '@asciidocollab/infrastructure';
import { isGitProvider, type GitStatusDto, type PendingChangeDto } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { requireProjectMembership } from '../../../lib/git-write-lock';
import { sendGitErrorResponse, sendGitWorkerUnavailableResponse } from '../../../lib/git-error-response';

/**
 * Buckets the git-worker's flat `changes` list into the four state buckets a `GitStatusDto`
 * exposes, and maps the remaining wire fields straight through (the provider only when it is one
 * the shared contract knows). Pure — no I/O — so the bucketing and field-mapping logic is
 * unit-testable without a running worker.
 *
 * @param data - The worker's status payload.
 * @returns The public `GitStatusDto`.
 */
export function bucketStatus(data: GitWorkerStatusData): GitStatusDto {
  const staged: PendingChangeDto[] = [];
  const unstaged: PendingChangeDto[] = [];
  const untracked: PendingChangeDto[] = [];
  const conflicted: PendingChangeDto[] = [];
  const buckets = { staged, unstaged, untracked, conflicted };

  for (const change of data.changes) {
    buckets[change.state].push({
      path: change.path,
      ...(change.previousPath === undefined ? {} : { previousPath: change.previousPath }),
      changeType: change.changeType,
    });
  }

  return {
    branch: data.currentBranch,
    syncStatus: data.syncStatus,
    // Narrowed rather than cast: a provider name the shared contract does not know is left out,
    // so a client falls back to its provider-agnostic presentation instead of misreading it.
    ...(isGitProvider(data.provider) ? { provider: data.provider } : {}),
    // The worker reports only the qualitative syncStatus today, not a numeric commit count; a
    // dedicated ahead/behind computation is a separate, not-yet-built capability, so these stay a
    // fixed placeholder until it lands.
    ahead: 0,
    behind: 0,
    lastSyncAt: data.lastSyncAt,
    staged,
    unstaged,
    untracked,
    conflicted,
    ...(data.ignored === undefined ? {} : {
          ignored: {
            paths: [...data.ignored.paths],
            truncated: data.ignored.truncated,
            totalCount: data.ignored.totalCount,
          },
        }),
  };
}

/**
 * Reads the server base URL stored with a connection whose provider names its own server (Bitbucket
 * Data Center), so the rotate dialog can show which server the new token will be checked against.
 * Every other provider costs no credential read.
 *
 * @param server - The Fastify instance whose credential store holds the connection's record.
 * @param dto - The status already built from the worker's answer; its provider decides the read.
 * @param projectId - The project whose credential to read.
 * @returns The stored server base URL, or null when the provider takes none or nothing is stored.
 */
async function storedServerUrl(server: FastifyInstance, dto: GitStatusDto, projectId: ProjectId): Promise<string | null> {
  if (dto.provider === undefined || !GitProvider.create(dto.provider).requiresServerUrl) return null;
  const store = server.services.gitCredentialStore;
  if (!store) return null;
  const credential = await store.load(projectId);
  return credential?.serverUrl ?? null;
}

/**
 * Registers `GET /projects/:projectId/git/status` — a project member's read of the connected
 * repository's working-tree status: current branch, sync standing, and every pending change
 * bucketed by where it stands (staged/unstaged/untracked/conflicted). `?includeIgnored=true` also
 * lists the paths git ignores — a second walk of the working tree, so it is opt-in.
 *
 * Any project member (viewer tier and up) may read status; the route gates membership itself
 * BEFORE calling the worker, since the underlying worker call performs no authorization of its own.
 *
 * @param app - The Fastify instance the endpoint is registered on.
 */
export async function gitStatusRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { projectId: string }; Querystring: { includeIgnored?: boolean } }>(
    '/api/projects/:projectId/git/status',
    {
      schema: {
        params: {
          type: 'object',
          required: ['projectId'],
          properties: { projectId: { type: 'string' } },
        },
        querystring: {
          type: 'object',
          properties: { includeIgnored: { type: 'boolean' } },
        },
      },
    },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);

      const membershipCheck = await requireProjectMembership(request, actorId, projectId);
      if (!membershipCheck.success) {
        return sendGitErrorResponse(reply, membershipCheck.error.name);
      }

      let result;
      try {
        result = await request.server.stores.gitWorkerClient.getStatus({
          projectId: projectId.value,
          actorId: actorId.value,
          ...(request.query.includeIgnored === true ? { includeIgnored: true } : {}),
        });
      } catch (error) {
        if (error instanceof GitWorkerTransportError) {
          return sendGitWorkerUnavailableResponse(reply);
        }
        throw error;
      }

      if (!result.ok) {
        return sendGitErrorResponse(reply, result.error, result.path);
      }

      const dto: GitStatusDto = bucketStatus(result.data);
      const serverUrl = await storedServerUrl(request.server, dto, projectId);
      return reply.status(200).send(serverUrl === null ? dto : { ...dto, serverUrl });
    },
  );
}
