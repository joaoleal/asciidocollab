import type { FastifyInstance } from 'fastify';
import {
  GetFileNodeContentUseCase,
  SaveDocumentContentUseCase,
  GetDocumentCollabInfoUseCase,
  UserId,
  ProjectId,
  FileNodeId,
  PermissionDeniedError,
  FileNodeNotFoundError,
  ContentNotFoundError,
  ActiveCollaborationSessionError,
  ApplyOutcomeUnknownError,
  CollaborativeDocumentUnavailableError,
  TextChangedError,
  isEditableTextContent,
  textVersion,
} from '@asciidocollab/domain';
import type { CollabDocumentInfo } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../plugins/require-auth';
import { logAuthorizationDenial } from '../audit-log-denial';
import { requestLogger } from '../../lib/request-logger';
import { requestContextFrom } from '../../lib/request-context';
import { requireProjectMembership, writeProjectFiles } from '../../lib/git-write-lock';
import { setFileBytesHeaders } from '../../lib/file-bytes-headers';

/** Registers GET and PUT routes for reading/writing file content. */
export async function fileContentRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { projectId: string; fileNodeId: string } }>(
    '/projects/:projectId/files/:fileNodeId/content',
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);
      const fileNodeId = FileNodeId.create(request.params.fileNodeId);

      const useCase = new GetFileNodeContentUseCase(
        request.server.repos.projectMember,
        request.server.repos.fileNode,
        request.server.repos.document,
        request.server.repos.asset,
        request.server.stores.fileStore,
        // Read a document's live collaborative text (Hocuspocus/Yjs source of truth) when a session
        // is open, so cross-document resolution never sees a stale file with unsaved edits.
        request.server.stores.collaborativeContentEditor,
        // Gate the live read on an active session so dormant documents skip the collab round-trip
        // (the file store is already current — the collab server writes back on disconnect).
        request.server.repos.collaborationSession,
        // Surface a live-read failure (collab unreachable ⇒ stale file-store fallback) rather than
        // serving stale content silently.
        requestLogger(request),
      );

      const result = await useCase.execute(actorId, projectId, fileNodeId);

      if (!result.success) {
        if (result.error instanceof PermissionDeniedError) {
          return reply.status(403).send({ error: { code: 'FORBIDDEN', message: result.error.message } });
        }
        if (result.error instanceof FileNodeNotFoundError) {
          return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'File not found' } });
        }
        if (result.error instanceof ContentNotFoundError) {
          return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'The requested content could not be found' } });
        }
        return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } });
      }

      const { content, mimeType, name, contentId } = result.value;
      // A document's text and an asset's bytes go out under the same rules as every other file:
      // never sniffed, downloaded unless the app shows the type inline, an SVG sandboxed.
      setFileBytesHeaders(reply.status(200), { mediaType: mimeType.value, filename: name, disposition: 'inline' });
      if (contentId) {
        reply.header('ETag', `"${contentId}"`);
        // The version a save of this text is made against, so a save never replaces a newer one unseen.
        if (isEditableTextContent(content)) reply.header('Text-Version', textVersion(content.toString('utf8')));
      }
      return content;
    },
  );

  app.get<{ Params: { projectId: string; fileNodeId: string } }>(
    '/projects/:projectId/files/:fileNodeId/collab',
    {
      config: {
        rateLimit: {
          max: app.config.project.fileContent.rateLimitMax,
          timeWindow: app.config.project.fileContent.rateLimitWindow,
        },
      },
      schema: {
        params: {
          type: 'object',
          required: ['projectId', 'fileNodeId'],
          properties: {
            projectId: { type: 'string', format: 'uuid' },
            fileNodeId: { type: 'string', format: 'uuid' },
          },
        },
      },
    },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);
      const fileNodeId = FileNodeId.create(request.params.fileNodeId);

      const useCase = new GetDocumentCollabInfoUseCase(
        request.server.repos.projectMember,
        request.server.repos.fileNode,
        request.server.repos.document,
      );

      const result = await useCase.execute(actorId, projectId, fileNodeId);

      if (!result.success) {
        if (result.error instanceof PermissionDeniedError) {
          // Authorization-denial audit (§Audit): actor, resource, reason — never secrets.
          logAuthorizationDenial(request.log, {
            actor: actorId.value,
            resource: `projects/${projectId.value}/files/${fileNodeId.value}`,
            reason: 'not_a_member',
          });
          return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Not a member of this project' } });
        }
        if (result.error instanceof FileNodeNotFoundError || result.error instanceof ContentNotFoundError) {
          return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'No collaborative document for this file' } });
        }
        return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } });
      }

      const body: CollabDocumentInfo = {
        yjsStateId: result.value.yjsStateId,
        documentId: result.value.documentId,
        role: result.value.role,
      };
      return reply.status(200).send(body);
    },
  );

  app.put<{ Params: { projectId: string; fileNodeId: string } }>(
    '/projects/:projectId/files/:fileNodeId/content',
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);
      const fileNodeId = FileNodeId.create(request.params.fileNodeId);

      const rawBody = request.body;
      const content = Buffer.isBuffer(rawBody)
        ? rawBody
        : Buffer.from(typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody));

      // A non-member is refused before the write-lock is looked up, or its 409 would tell them about the project.
      const membership = await requireProjectMembership(request, actorId, projectId);
      if (!membership.success) {
        return reply.status(403).send({ error: { code: 'FORBIDDEN', message: membership.error.message } });
      }

      return writeProjectFiles(request, reply, projectId, async () => {
        const useCase = new SaveDocumentContentUseCase(
          request.server.repos.projectMember,
          request.server.repos.fileNode,
          request.server.repos.document,
          request.server.stores.fileStore,
          request.server.repos.auditLog,
          request.server.repos.collaborationSession,
          request.server.stores.collaborativeContentEditor,
          requestLogger(request),
        );

        const baseVersion = request.headers['if-text-version'];
        const result = await useCase.execute(
          actorId,
          projectId,
          fileNodeId,
          content,
          requestContextFrom(request),
          typeof baseVersion === 'string' ? baseVersion : undefined,
        );

        if (!result.success) {
          if (result.error instanceof TextChangedError) {
            // Someone, an agent for instance, changed the text since the editor loaded it: nothing was saved.
            return reply
              .status(409)
              .header('Text-Version', result.error.currentVersion)
              .send({
                error: {
                  code: 'TEXT_CHANGED',
                  message: 'The file changed since it was opened; nothing was saved. Open it again to see the changes.',
                  currentVersion: result.error.currentVersion,
                },
              });
          }
          if (result.error instanceof ActiveCollaborationSessionError) {
            return reply.status(409).send({ error: { code: 'CONFLICT', message: 'This file is currently being edited by active collaborators. Please try again later.' } });
          }
          if (result.error instanceof PermissionDeniedError) {
            return reply.status(403).send({ error: { code: 'FORBIDDEN', message: result.error.message } });
          }
          if (result.error instanceof FileNodeNotFoundError) {
            return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'File not found' } });
          }
          if (result.error instanceof CollaborativeDocumentUnavailableError) {
            // Nothing was written: a room may be live that never took the text, and the two must not drift apart.
            return reply
              .status(503)
              .header('Retry-After', '1')
              .send({ error: { code: 'SERVICE_UNAVAILABLE', message: 'The collaboration server could not take the save; nothing was saved. Please try again.' } });
          }
          if (result.error instanceof ApplyOutcomeUnknownError) {
            // The text may have been taken with no answer confirming it, or was written and its new content
            // version could not be stored; saving the same text again is harmless, so the editor keeps its
            // draft and tries again.
            return reply
              .status(503)
              .header('Retry-After', '1')
              .send({ error: { code: 'SAVE_OUTCOME_UNKNOWN', message: 'The save may have been made, but it was not confirmed. It will be tried again.' } });
          }
          return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } });
        }

        // A save changes a file's persisted content — tell any open dependent documents to refresh so a
        // sessionless (or session) save propagates without a reconnect or a structural file event.
        request.server.fileTreeEventBus.emit(projectId.value, {
          type: 'content-changed',
          fileNodeId: fileNodeId.value,
        });

        return reply.status(204).header('ETag', `"${result.value.contentId}"`).header('Text-Version', result.value.version).send();
      });
    },
  );
}
