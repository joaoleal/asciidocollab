import type { FastifyInstance, FastifyReply } from 'fastify';
import { ProjectId, UserId, isCommitHash, toRepositoryRelativePath } from '@asciidocollab/domain';
import {
  GitWorkerTransportError,
  type GitWorkerChangedFile,
  type GitWorkerFileDiffData,
} from '@asciidocollab/infrastructure';
import { isPendingChangeType, type ChangedFileDto, type FileDiffDto, type PendingChangeType } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { requireProjectMembership } from '../../../lib/git-write-lock';
import { sendGitErrorResponse, sendGitWorkerUnavailableResponse } from '../../../lib/git-error-response';

/** Narrows the worker's change-kind string to the contract's; anything unknown reads as modified. */
function toStatus(status: string): PendingChangeType {
  return isPendingChangeType(status) ? status : 'modified';
}

/**
 * Maps one changed file from the sync-RPC payload to the wire `ChangedFileDto`.
 *
 * @param file - The worker's changed-file entry.
 * @returns The wire DTO.
 */
export function toChangedFileDto(file: GitWorkerChangedFile): ChangedFileDto {
  return {
    path: file.path,
    ...(file.oldPath === undefined ? {} : { oldPath: file.oldPath }),
    status: toStatus(file.status),
  };
}

/**
 * Maps the sync-RPC's file-diff payload to the wire `FileDiffDto`.
 *
 * @param data - The worker's file-diff payload.
 * @returns The wire DTO.
 */
export function toFileDiffDto(data: GitWorkerFileDiffData): FileDiffDto {
  return {
    path: data.path,
    ...(data.oldPath === undefined ? {} : { oldPath: data.oldPath }),
    status: toStatus(data.status),
    oldContent: data.oldContent,
    newContent: data.newContent,
    isBinary: data.isBinary,
    tooLarge: data.tooLarge,
  };
}

/** Replies 400 for a commit that is not a bare hash. */
function sendInvalidCommit(reply: FastifyReply) {
  return reply
    .status(400)
    .send({ error: { code: 'invalid_commit', message: 'The commit must be given as a commit hash' } });
}

/** Replies 400 for a path that leaves the repository. */
function sendInvalidPath(reply: FastifyReply) {
  return reply
    .status(400)
    .send({ error: { code: 'invalid_path', message: 'The file path must name a file inside the repository' } });
}

/** The params every route here takes. */
const PARAMS_SCHEMA = {
  type: 'object',
  required: ['projectId'],
  properties: { projectId: { type: 'string' } },
};

/**
 * Registers the two reads behind the whole-change diff viewer:
 *
 * - `GET /projects/:projectId/git/changes[?commit=]` — the files one commit changed (against its
 *   first parent; a root commit against nothing), or with no `commit`, the files the uncommitted
 *   working tree changed against HEAD, untracked files included.
 * - `GET /projects/:projectId/git/file-diff?path=[&oldPath=][&commit=]` — both full texts of one of
 *   those files, so the client can align, highlight and collapse them itself. In the working-tree
 *   mode a file open in the editor contributes its live text. A side over the server's size cap, or
 *   that is not text, is flagged (`tooLarge`/`isBinary`) and sent empty.
 *
 * The list and the texts are separate reads so a change touching thousands of files costs one cheap
 * listing plus one read per file actually opened.
 *
 * Paths may arrive in the file tree's leading-slash form and are canonicalised to the
 * repository-relative form; a path that climbs out of the repository is refused with `400
 * invalid_path`, and a `commit` that is not a bare hash with `400 invalid_commit`, before the worker is
 * called. Any project member (viewer tier and up) may read; membership is gated here, since the
 * worker call performs no authorization of its own.
 *
 * @param app - The Fastify instance the endpoints are registered on.
 */
export async function gitFileDiffRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { projectId: string }; Querystring: { commit?: string } }>(
    '/api/projects/:projectId/git/changes',
    {
      schema: {
        params: PARAMS_SCHEMA,
        querystring: { type: 'object', properties: { commit: { type: 'string' } } },
      },
    },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);

      const membershipCheck = await requireProjectMembership(request, actorId, projectId);
      if (!membershipCheck.success) return sendGitErrorResponse(reply, membershipCheck.error.name);

      const { commit } = request.query;
      if (commit !== undefined && !isCommitHash(commit)) return sendInvalidCommit(reply);

      let result;
      try {
        result = await request.server.stores.gitWorkerClient.listChangedFiles({
          projectId: projectId.value,
          actorId: actorId.value,
          ...(commit === undefined ? {} : { commit }),
        });
      } catch (error) {
        if (error instanceof GitWorkerTransportError) return sendGitWorkerUnavailableResponse(reply);
        throw error;
      }
      if (!result.ok) return sendGitErrorResponse(reply, result.error, result.path);

      return reply.status(200).send({ files: result.data.files.map((file) => toChangedFileDto(file)) });
    },
  );

  app.get<{ Params: { projectId: string }; Querystring: { path?: string; oldPath?: string; commit?: string } }>(
    '/api/projects/:projectId/git/file-diff',
    {
      schema: {
        params: PARAMS_SCHEMA,
        querystring: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            oldPath: { type: 'string' },
            commit: { type: 'string' },
          },
        },
      },
    },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);

      const membershipCheck = await requireProjectMembership(request, actorId, projectId);
      if (!membershipCheck.success) return sendGitErrorResponse(reply, membershipCheck.error.name);

      const { path: rawPath, oldPath: rawOldPath, commit } = request.query;
      if (!rawPath) {
        return reply.status(400).send({ error: { code: 'missing_path', message: 'A file path is required' } });
      }
      const path = toRepositoryRelativePath(rawPath);
      const oldPath = rawOldPath === undefined ? undefined : toRepositoryRelativePath(rawOldPath);
      if (path === null || oldPath === null) return sendInvalidPath(reply);
      if (commit !== undefined && !isCommitHash(commit)) return sendInvalidCommit(reply);

      let result;
      try {
        result = await request.server.stores.gitWorkerClient.getFileDiff({
          projectId: projectId.value,
          actorId: actorId.value,
          path,
          ...(oldPath === undefined ? {} : { oldPath }),
          ...(commit === undefined ? {} : { commit }),
        });
      } catch (error) {
        if (error instanceof GitWorkerTransportError) return sendGitWorkerUnavailableResponse(reply);
        throw error;
      }
      if (!result.ok) return sendGitErrorResponse(reply, result.error, result.path);

      return reply.status(200).send(toFileDiffDto(result.data));
    },
  );
}
