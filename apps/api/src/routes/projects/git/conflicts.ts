import type { FastifyInstance } from 'fastify';
import { ProjectId, UserId } from '@asciidocollab/domain';
import {
  GitWorkerTransportError,
  type GitWorkerConflictListData,
  type GitWorkerConflictStagesData,
} from '@asciidocollab/infrastructure';
import {
  isConflictResolution,
  type ConflictListDto,
  type ConflictsInProgressDto,
  type ConflictStagesDto,
} from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { requireProjectMembership, requireEditorRole } from '../../../lib/git-write-lock';
import { sendGitErrorResponse, sendGitWorkerUnavailableResponse } from '../../../lib/git-error-response';

/** The worker's refusal when no operation is paused on conflicts: the normal state, not an error. */
const NO_CONFLICT_IN_PROGRESS = 'NoConflictInProgressError';

/**
 * Maps the sync-RPC's conflict-list payload to the wire answer for an operation paused on conflicts.
 *
 * @param data - The worker's conflict list.
 * @returns The same list, marked as in progress.
 */
export function toConflictListDto(data: GitWorkerConflictListData): ConflictsInProgressDto {
  return {
    inProgress: true,
    operationId: data.operationId,
    operationKind: data.operationKind,
    targetBranch: data.targetBranch,
    files: data.files.map((file) => ({ path: file.path, isBinary: file.isBinary, resolved: file.resolved })),
  };
}

/** Maps the sync-RPC's conflict-stages payload straight to the wire `ConflictStagesDto` (same shape). */
export function toConflictStagesDto(data: GitWorkerConflictStagesData): ConflictStagesDto {
  return { base: data.base, ours: data.ours, theirs: data.theirs, isBinary: data.isBinary, version: data.version };
}

/**
 * Validates the project-relative path a conflict route was given. It arrives decoded, from the query
 * string or the body, so it must NOT be decoded again: a second `decodeURIComponent` would throw on (or
 * mis-decode) a name with a literal `%`, such as `50%_done.adoc`. The path must be non-empty, relative
 * (no leading `/` or `\`), and contain no empty, `.` or `..` segment on either `/` or `\` as a separator.
 *
 * @param path - The path exactly as the request named it.
 * @returns The same path, or null when it is invalid and the caller must answer `400`.
 */
export function validateConflictPath(path: string): string | null {
  if (path.length === 0) return null;
  if (path.startsWith('/') || path.startsWith('\\')) return null;
  const segments = path.split(/[/\\]/);
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  return path;
}

/**
 * Registers the conflict-resolution read/write routes for a project's currently conflicted git
 * operation:
 *
 * - `GET /projects/:projectId/git/conflicts` — every conflicting file, for the conflict list panel;
 *   `200 { inProgress: false, files: [] }` when nothing is paused, which is the normal state.
 * - `GET /projects/:projectId/git/conflicts/stages?path=` — one file's three-way (base/ours/theirs)
 *   stages, for the merge view.
 * - `POST /projects/:projectId/git/conflicts/resolve` — records one file's chosen resolution
 *   (`ours`/`theirs`/`merged`); the body names the file.
 *
 * The path is never a route parameter: Fastify's router refuses one over 100 characters with `414`, and a
 * conflict nobody can answer keeps the project write-locked.
 *
 * All three are synchronous, via the git-worker's internal RPC. The two `GET` routes require only
 * VIEWER tier or above (any project member may read); the `POST` route requires EDITOR tier or
 * above, gated BEFORE the worker call as defense-in-depth alongside the worker's own editor
 * self-gate. Neither `GET` route takes the project's single-flight guard (reads are cheap and
 * non-content-changing); `POST` does not either — only completing/undoing the operation lands a
 * change into the working tree.
 *
 * @param app - The Fastify instance the endpoints are registered on.
 */
export async function gitConflictsRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { projectId: string } }>(
    '/api/projects/:projectId/git/conflicts',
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

      const membershipCheck = await requireProjectMembership(request, actorId, projectId);
      if (!membershipCheck.success) {
        return sendGitErrorResponse(reply, membershipCheck.error.name);
      }

      let result;
      try {
        result = await request.server.stores.gitWorkerClient.listConflicts({
          projectId: projectId.value,
          actorId: actorId.value,
        });
      } catch (error) {
        if (error instanceof GitWorkerTransportError) {
          return sendGitWorkerUnavailableResponse(reply);
        }
        throw error;
      }

      if (!result.ok) {
        if (result.error === NO_CONFLICT_IN_PROGRESS) {
          const none: ConflictListDto = { inProgress: false, files: [] };
          return reply.status(200).send(none);
        }
        return sendGitErrorResponse(reply, result.error, result.path);
      }

      const list: ConflictListDto = toConflictListDto(result.data);
      return reply.status(200).send(list);
    },
  );

  app.get<{ Params: { projectId: string }; Querystring: { path: string } }>(
    '/api/projects/:projectId/git/conflicts/stages',
    {
      schema: {
        params: {
          type: 'object',
          required: ['projectId'],
          properties: { projectId: { type: 'string' } },
        },
        querystring: {
          type: 'object',
          required: ['path'],
          properties: { path: { type: 'string' } },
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

      const path = validateConflictPath(request.query.path);
      if (path === null) {
        return reply.status(400).send({ error: { code: 'invalid_path', message: 'The file path is invalid' } });
      }

      let result;
      try {
        result = await request.server.stores.gitWorkerClient.getConflictStages({
          projectId: projectId.value,
          actorId: actorId.value,
          path,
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

      return reply.status(200).send(toConflictStagesDto(result.data));
    },
  );

  app.post<{
    Params: { projectId: string };
    Body: { path: string; resolution: string; mergedContent?: string; stagesVersion?: string };
  }>(
    '/api/projects/:projectId/git/conflicts/resolve',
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
          required: ['path', 'resolution'],
          properties: {
            path: { type: 'string' },
            resolution: { type: 'string' },
            mergedContent: { type: 'string' },
            stagesVersion: { type: 'string', maxLength: 64 },
          },
        },
      },
    },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);

      const editorCheck = await requireEditorRole(request, actorId, projectId);
      if (!editorCheck.success) {
        return sendGitErrorResponse(reply, editorCheck.error.name);
      }

      const path = validateConflictPath(request.body.path);
      if (path === null) {
        return reply.status(400).send({ error: { code: 'invalid_path', message: 'The file path is invalid' } });
      }

      // Reuses the existing shared vocabulary rather than redefining it: an unrecognised
      // resolution string never reaches the worker, and is reported through the same
      // `InvalidResolutionError` wire mapping the domain itself uses for a merged-without-content
      // or merged-on-binary refusal, so every "this resolution is invalid" case looks identical on
      // the wire regardless of which layer caught it.
      if (!isConflictResolution(request.body.resolution)) {
        return sendGitErrorResponse(reply, 'InvalidResolutionError');
      }

      let result;
      try {
        result = await request.server.stores.gitWorkerClient.resolveConflict({
          projectId: projectId.value,
          actorId: actorId.value,
          path,
          resolution: request.body.resolution,
          ...(request.body.mergedContent === undefined ? {} : { mergedContent: request.body.mergedContent }),
          ...(request.body.stagesVersion === undefined ? {} : { stagesVersion: request.body.stagesVersion }),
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

      return reply.status(200).send({ resolved: true });
    },
  );
}
