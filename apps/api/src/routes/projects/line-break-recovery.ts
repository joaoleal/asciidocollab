import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ContentChangedSinceShownError,
  FileNodeId,
  FileNodeNotFoundError,
  GetLineBreakRecoveryUseCase,
  LineBreakRecoveryNotFoundError,
  ListLineBreakRecoveriesUseCase,
  LiveContentUnavailableError,
  MarkLineBreakRecoveryReviewedUseCase,
  PermissionDeniedError,
  ProjectId,
  RestoreLineBreakTextUseCase,
  UserId,
  type DomainError,
  type LineBreakRecovery,
  type LineBreakRecoveryRepositories,
} from '@asciidocollab/domain';
import type { LineBreakRecoveryDto, LineBreakRecoveryListingDto, RestoreLineBreakTextRequestDto } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../plugins/require-auth';
import { requestContextFrom } from '../../lib/request-context';
import { requestLogger } from '../../lib/request-logger';
import { requireProjectMembership, writeProjectFiles } from '../../lib/git-write-lock';

/** The largest text a restore carries, twice over: the text to restore and the one shown. */
const RESTORE_BODY_LIMIT_BYTES = 32 * 1024 * 1024;

type FileParameters = { projectId: string; fileNodeId: string };

const projectParameters = {
  type: 'object',
  required: ['projectId'],
  properties: { projectId: { type: 'string', format: 'uuid' } },
} as const;

const fileParameters = {
  type: 'object',
  required: ['projectId', 'fileNodeId'],
  properties: { projectId: { type: 'string', format: 'uuid' }, fileNodeId: { type: 'string', format: 'uuid' } },
} as const;

function repositoriesOf(request: FastifyRequest): LineBreakRecoveryRepositories {
  const { repos, stores } = request.server;
  return {
    projectMemberRepo: repos.projectMember,
    fileNodeRepo: repos.fileNode,
    documentRepo: repos.document,
    recoveryStore: stores.lineBreakRecoveryStore,
  };
}

function toDto(recovery: LineBreakRecovery): LineBreakRecoveryDto {
  return {
    verdict: recovery.verdict,
    recordedAt: recovery.recordedAt.toISOString(),
    asSaved: recovery.asSaved,
    firstOpened: recovery.firstOpened,
    repaired: recovery.repaired,
    replaced: recovery.replaced,
    reviewedAt: recovery.reviewedAt?.toISOString() ?? null,
  };
}

/** Answers a refused request with the status its error stands for. */
function sendError(reply: FastifyReply, error: DomainError): FastifyReply {
  if (error instanceof PermissionDeniedError) {
    return reply.status(403).send({ error: { code: 'FORBIDDEN', message: error.message } });
  }
  if (error instanceof FileNodeNotFoundError) {
    return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'File not found' } });
  }
  if (error instanceof LineBreakRecoveryNotFoundError) {
    return reply.status(404).send({ error: { code: 'NO_LINE_BREAK_RECOVERY', message: error.message } });
  }
  if (error instanceof ContentChangedSinceShownError) {
    return reply.status(409).send({ error: { code: 'CONTENT_CHANGED', message: error.message } });
  }
  if (error instanceof LiveContentUnavailableError) {
    return reply.status(503).send({ error: { code: 'COLLAB_UNAVAILABLE', message: 'The collaboration server could not be reached; nothing was changed.' } });
  }
  return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } });
}

/**
 * Registers the routes through which a project's members find, compare and restore the files whose text
 * was corrected for misplaced Windows line breaks. Authorization lives in the use cases; a restore and a
 * review write project files, so they go through the git write lock.
 *
 * - `GET /projects/:projectId/line-break-recoveries` lists the files still to look at.
 * - `GET /projects/:projectId/files/:fileNodeId/line-break-recovery` reads one file's kept copy.
 * - `POST /projects/:projectId/files/:fileNodeId/line-break-recovery/restore` puts a chosen text back.
 * - `POST /projects/:projectId/files/:fileNodeId/line-break-recovery/reviewed` says the text is right.
 *
 * @param app - The Fastify instance the routes are registered on.
 */
export async function lineBreakRecoveryRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { projectId: string } }>(
    '/projects/:projectId/line-break-recoveries',
    { schema: { params: projectParameters } },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);
      const result = await new ListLineBreakRecoveriesUseCase(repositoriesOf(request)).execute(actorId, projectId);
      if (!result.success) return sendError(reply, result.error);
      const data: LineBreakRecoveryListingDto[] = result.value.map((listing) => ({
        fileNodeId: listing.fileNodeId,
        path: listing.path,
        verdict: listing.verdict,
        recordedAt: listing.recordedAt.toISOString(),
      }));
      return reply.status(200).send({ data });
    },
  );

  app.get<{ Params: FileParameters }>(
    '/projects/:projectId/files/:fileNodeId/line-break-recovery',
    { schema: { params: fileParameters } },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const result = await new GetLineBreakRecoveryUseCase(repositoriesOf(request)).execute(
        actorId,
        ProjectId.create(request.params.projectId),
        FileNodeId.create(request.params.fileNodeId),
      );
      if (!result.success) return sendError(reply, result.error);
      return reply.status(200).send({ data: toDto(result.value) });
    },
  );

  app.post<{ Params: FileParameters; Body: RestoreLineBreakTextRequestDto }>(
    '/projects/:projectId/files/:fileNodeId/line-break-recovery/restore',
    {
      bodyLimit: RESTORE_BODY_LIMIT_BYTES,
      schema: {
        params: fileParameters,
        body: {
          type: 'object',
          required: ['text', 'shownCurrent'],
          additionalProperties: false,
          properties: { text: { type: 'string' }, shownCurrent: { type: 'string' } },
        },
      },
    },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);
      // A non-member is refused before the write-lock is looked up, or its 409 would tell them about the project.
      const membership = await requireProjectMembership(request, actorId, projectId);
      if (!membership.success) {
        return reply.status(403).send({ error: { code: 'FORBIDDEN', message: membership.error.message } });
      }
      return writeProjectFiles(request, reply, projectId, async () => {
        const { repos, stores } = request.server;
        const result = await new RestoreLineBreakTextUseCase(
          repositoriesOf(request),
          stores.collaborativeContentEditor,
          stores.collaborativeContentEditor,
          repos.auditLog,
          requestLogger(request),
        ).execute(
          actorId,
          projectId,
          FileNodeId.create(request.params.fileNodeId),
          { text: request.body.text, shownCurrent: request.body.shownCurrent },
          requestContextFrom(request),
        );
        if (!result.success) return sendError(reply, result.error);
        return reply.status(200).send({ ok: true });
      });
    },
  );

  app.post<{ Params: FileParameters }>(
    '/projects/:projectId/files/:fileNodeId/line-break-recovery/reviewed',
    { schema: { params: fileParameters } },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const result = await new MarkLineBreakRecoveryReviewedUseCase(
        repositoriesOf(request),
        request.server.repos.auditLog,
        requestLogger(request),
      ).execute(
        actorId,
        ProjectId.create(request.params.projectId),
        FileNodeId.create(request.params.fileNodeId),
        requestContextFrom(request),
      );
      if (!result.success) return sendError(reply, result.error);
      return reply.status(200).send({ ok: true });
    },
  );
}
