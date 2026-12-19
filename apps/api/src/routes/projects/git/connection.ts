import type { FastifyInstance } from 'fastify';
import { GetGitConnectionUseCase, ProjectId, UserId } from '@asciidocollab/domain';
import type { GitConnectionDto } from '@asciidocollab/shared';
import { isGitProvider } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { requireProjectMembership } from '../../../lib/git-write-lock';
import { sendGitErrorResponse } from '../../../lib/git-error-response';

/**
 * The remote URL with any user name and password taken out: a URL someone pasted with credentials
 * in it must never be echoed back to every project member.
 *
 * @param remoteUrl - The stored remote URL.
 * @returns The URL without user info, or the stored text unchanged when it is not a URL.
 */
export function withoutUserInfo(remoteUrl: string): string {
  try {
    const url = new URL(remoteUrl);
    if (url.username === '' && url.password === '') return remoteUrl;
    url.username = '';
    url.password = '';
    return url.toString();
  } catch {
    return remoteUrl;
  }
}

/**
 * Registers `GET /api/projects/:projectId/git/connection` — whether the project is connected to a
 * remote repository, and to which (provider, remote URL, branch). A project that is not connected
 * answers `200 { connected: false }`, so the web app asks here first and never reads the status,
 * branches or file statuses of a project that has no repository (each of which answers 404, and a
 * browser logs every 404 in its console). Any project member may read it; the route gates
 * membership before reading anything.
 *
 * @param app - The Fastify instance the endpoint is registered on.
 */
export async function gitConnectionRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { projectId: string } }>(
    '/api/projects/:projectId/git/connection',
    {
      schema: {
        params: {
          type: 'object',
          required: ['projectId'],
          properties: { projectId: { type: 'string' } },
        },
      },
    },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);

      const useCase = new GetGitConnectionUseCase(request.server.repos.project, request.server.repos.gitRepository);
      const result = await useCase.execute({ projectId });
      if (!result.success) return sendGitErrorResponse(reply, result.error.name);

      const membershipCheck = await requireProjectMembership(request, actorId, projectId);
      if (!membershipCheck.success) return sendGitErrorResponse(reply, membershipCheck.error.name);

      const repository = result.value;
      if (repository === null) {
        const notConnected: GitConnectionDto = { connected: false };
        return reply.status(200).send(notConnected);
      }
      const provider = repository.provider.value;
      if (!isGitProvider(provider)) {
        // A stored provider the wire contract does not know would be a schema drift, not a user error.
        throw new TypeError('Stored git provider is not a known wire provider');
      }
      const dto: GitConnectionDto = {
        connected: true,
        provider,
        remoteUrl: withoutUserInfo(repository.remoteUrl),
        currentBranch: repository.currentBranch,
        defaultBranch: repository.defaultBranch,
        connectedAt: repository.createdAt.toISOString(),
      };
      return reply.status(200).send(dto);
    },
  );
}
