import type { FastifyInstance } from 'fastify';
import { ProjectId, UserId } from '@asciidocollab/domain';
import { GitWorkerTransportError, type GitWorkerDiscardPreviewData } from '@asciidocollab/infrastructure';
import { isPendingChangeType, type DiscardPreviewDto } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { requireEditorRole } from '../../../lib/git-write-lock';
import { requireSettledWrites } from '../../../lib/settled-writes';
import { sendGitErrorResponse, sendGitWorkerUnavailableResponse } from '../../../lib/git-error-response';
import { answerLostChange, operationsBefore } from '../../../lib/lost-worker-answer';

/**
 * Maps the sync-RPC's discard-preview payload to the wire DTO.
 *
 * @param data - The worker's payload.
 * @returns The complete list of changes at stake, with its fingerprint.
 */
export function toDiscardPreviewDto(data: GitWorkerDiscardPreviewData): DiscardPreviewDto {
  return {
    fingerprint: data.fingerprint,
    changes: data.changes.map((change) => ({
      path: change.path,
      ...(change.previousPath === undefined ? {} : { previousPath: change.previousPath }),
      changeType: isPendingChangeType(change.changeType) ? change.changeType : 'modified',
      untracked: change.untracked,
    })),
  };
}

/**
 * Body accepted by `POST /projects/:projectId/git/discard`. Exactly one of the two shapes is
 * valid: a non-empty `paths` array (a plain discard of those paths back to HEAD), or a non-empty
 * `path`/`commit` pair (restore one file from that commit). See {@link normalizeDiscardBody}.
 */
interface GitDiscardBody {
  /** Project-relative paths of the files to discard back to HEAD. */
  paths?: unknown;
  /** A single project-relative path to restore from `commit`. */
  path?: unknown;
  /** The commit to restore `path` from. */
  commit?: unknown;
  /** The fingerprint of the previewed list the user confirmed. Required with either shape. */
  fingerprint?: unknown;
}

/** The worker-shaped request this route normalizes {@link GitDiscardBody} into. */
interface NormalizedDiscard {
  readonly paths: string[];
  readonly fromCommit: string | undefined;
  readonly fingerprint: string;
}

/**
 * Validates and normalizes the route's dual-shaped body: exactly one of a non-empty `paths` array
 * of strings, XOR a non-empty `path` + `commit` string pair. Any other shape — both present, neither
 * present, an empty `paths` array, a non-array `paths`, or a non-string/empty `path`/`commit` — is
 * rejected (null), which the route answers with a `400`. So is a body without a `fingerprint`: there is
 * no way to discard without naming the list the user reviewed.
 *
 * @param body - The raw, still-unvalidated request body.
 * @returns The normalized `{paths, fromCommit, fingerprint}` worker input, or null if the body matches neither shape.
 */
export function normalizeDiscardBody(body: GitDiscardBody): NormalizedDiscard | null {
  const { fingerprint } = body;
  if (typeof fingerprint !== 'string' || fingerprint.length === 0) return null;
  const hasPaths = Array.isArray(body.paths);
  const hasPathCommit = typeof body.path === 'string' && typeof body.commit === 'string';
  if (hasPaths === hasPathCommit) return null;

  if (hasPaths && Array.isArray(body.paths)) {
    if (body.paths.length === 0) return null;
    const paths: string[] = [];
    for (const entry of body.paths) {
      if (typeof entry !== 'string') return null;
      paths.push(entry);
    }
    return { paths, fromCommit: undefined, fingerprint };
  }

  if (typeof body.path === 'string' && typeof body.commit === 'string') {
    if (body.path.length === 0 || body.commit.length === 0) return null;
    return { paths: [body.path], fromCommit: body.commit, fingerprint };
  }

  return null;
}

/**
 * Registers the two halves of throwing uncommitted work away: what would be lost, and losing it.
 *
 * `GET /projects/:projectId/git/discard-preview[?path=&commit=]` lists every change a discard — or,
 * with `path` and `commit`, restoring that one file — would throw away, with a fingerprint of exactly
 * that list. It first waits for the project's in-flight writes, so the list is complete or the request
 * is refused with `409 changes_not_settled`; it never answers with a partial one.
 *
 * `POST /projects/:projectId/git/discard` — discards a file's uncommitted working-tree
 * changes, or restores it to a chosen commit. Synchronous, via the git-worker's `discardChanges`
 * RPC, which owns the project's single-flight guard the same way commit does.
 *
 * The body is dual-shaped: `{paths}` for a plain discard to HEAD, or `{path, commit}` to restore one
 * file from a specific commit. Both shapes are validated and normalized by
 * {@link normalizeDiscardBody}; a body matching neither answers `400` before the worker is ever called.
 * Both must carry the preview's `fingerprint`; the worker re-reads the changes under the project's
 * guard and, if they are not the previewed ones, discards nothing and answers `409 changes_outdated`.
 * The worker finishes a discard whether or not the API still waits, so when its answer is lost the
 * route reads what became of it (`lost-worker-answer.ts`) instead of calling the worker unavailable.
 *
 * Both require EDITOR tier or above; the gate runs BEFORE the worker call, as defense-in-depth alongside
 * the worker's own editor self-gate.
 *
 * @param app - The Fastify instance the endpoints are registered on.
 */
export async function gitDiscardRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { projectId: string }; Querystring: { path?: string; commit?: string } }>(
    '/api/projects/:projectId/git/discard-preview',
    {
      schema: {
        params: {
          type: 'object',
          required: ['projectId'],
          properties: { projectId: { type: 'string' } },
        },
        querystring: {
          type: 'object',
          properties: { path: { type: 'string', minLength: 1 }, commit: { type: 'string', minLength: 1 } },
          dependencies: { path: ['commit'], commit: ['path'] },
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
      if (!(await requireSettledWrites(request, reply, projectId))) return reply;

      const { path, commit } = request.query;
      let result;
      try {
        result = await request.server.stores.gitWorkerClient.previewDiscard({
          projectId: projectId.value,
          actorId: actorId.value,
          ...(path === undefined || commit === undefined ? {} : { restore: { path, fromCommit: commit } }),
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
      // Never reused: a cached list is exactly the stale one this endpoint exists to rule out.
      return reply.header('cache-control', 'no-store').status(200).send(toDiscardPreviewDto(result.data));
    },
  );

  app.post<{ Params: { projectId: string }; Body: GitDiscardBody }>(
    '/api/projects/:projectId/git/discard',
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
      },
    },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);

      const editorCheck = await requireEditorRole(request, actorId, projectId);
      if (!editorCheck.success) {
        return sendGitErrorResponse(reply, editorCheck.error.name);
      }

      const normalized = normalizeDiscardBody(request.body ?? {});
      if (!normalized) {
        return reply.status(400).send({
          error: {
            code: 'invalid_discard_body',
            message:
              'Provide the reviewed "fingerprint" with either a non-empty "paths" array, or a "path" and "commit" pair',
          },
        });
      }
      if (!(await requireSettledWrites(request, reply, projectId))) return reply;

      const before = await operationsBefore(request, projectId, 'DISCARD');
      let result;
      try {
        result = await request.server.stores.gitWorkerClient.discardChanges({
          projectId: projectId.value,
          actorId: actorId.value,
          paths: normalized.paths,
          fromCommit: normalized.fromCommit,
          fingerprint: normalized.fingerprint,
        });
      } catch (error) {
        if (error instanceof GitWorkerTransportError) {
          // The worker finishes a discard whether or not anybody still waits for it.
          return answerLostChange(request, reply, { projectId, actorId, kind: 'DISCARD', before }, () =>
            reply.status(200).send({ ok: true }),
          );
        }
        throw error;
      }

      if (!result.ok) {
        // The worker goes on by itself, so everybody is told when it is done.
        if (result.error === 'LandingUnfinishedError') await request.server.gitOperationWatcher.watchActive(projectId);
        return sendGitErrorResponse(reply, result.error, result.path);
      }

      request.server.fileTreeEventBus.emit(projectId.value, { type: 'tree-changed' });
      return reply.status(200).send({ ok: true });
    },
  );
}
