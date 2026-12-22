import type { FastifyInstance, FastifyReply } from 'fastify';
import multipart from '@fastify/multipart';
import {
  UploadAssetUseCase,
  GetAssetContentUseCase,
  GetAssetContentByPathUseCase,
  UserId,
  ProjectId,
  FileNodeId,
  MimeType,
  PermissionDeniedError,
  FileNodeNotFoundError,
  FileConflictError,
  ValidationError,
  ContentNotFoundError,
  UnsupportedFileNameError,
  UnsupportedMediaTypeError,
  UploadTooLargeError,
  isReservedMetadataName,
  mediaTypeEssence,
} from '@asciidocollab/domain';
import type { FileTreeEventDto } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../plugins/require-auth';
import { requestContextFrom } from '../../lib/request-context';
import { requestLogger } from '../../lib/request-logger';
import { requireProjectMembership, writeProjectFiles } from '../../lib/git-write-lock';
import { buildAttachmentDisposition, sanitizeContentDispositionFilename } from '../../lib/sanitize-filename';
import { sendHiddenMetadataError } from './file-tree-errors';

/** The SVG media type. */
const SVG_MEDIA_TYPE = 'image/svg+xml';

/** Lets an SVG draw with its own inline styles and nothing else: no script, no requests, a unique origin. */
export const SVG_SANDBOX_POLICY = "sandbox; default-src 'none'; style-src 'unsafe-inline'";

interface AssetContent {
  bytes: Buffer;
  mimeType: { value: string };
  filename: string;
}
type AssetContentResult = { success: true; value: AssetContent } | { success: false; error: unknown };

/**
 * Maps a get-asset-content result onto an HTTP reply. Shared by the by-id (download) and by-path
 * (inline image) GET routes, which differ only in Content-Disposition, caching, and 404 wording.
 */
function sendAssetContent(
  reply: FastifyReply,
  result: AssetContentResult,
  options: { disposition: 'inline' | 'attachment'; cacheControl?: string; notFoundMessage: string },
): FastifyReply {
  if (!result.success) {
    if (result.error instanceof PermissionDeniedError) {
      return reply.status(403).send({ error: { code: 'FORBIDDEN', message: result.error.message } });
    }
    if (result.error instanceof FileNodeNotFoundError || result.error instanceof ContentNotFoundError) {
      return reply.status(404).send({ error: { code: 'NOT_FOUND', message: options.notFoundMessage } });
    }
    return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } });
  }

  const disposition = options.disposition === 'attachment'
    ? buildAttachmentDisposition(result.value.filename, sanitizeContentDispositionFilename(result.value.filename) || 'file')
    : 'inline';
  reply.status(200)
    .header('Content-Type', result.value.mimeType.value)
    .header('Content-Disposition', disposition)
    .header('X-Content-Type-Options', 'nosniff');
  // An SVG is a document a browser would run if opened on its own: sandboxed, it runs no script and loads nothing.
  if (mediaTypeEssence(result.value.mimeType.value) === SVG_MEDIA_TYPE) reply.header('Content-Security-Policy', SVG_SANDBOX_POLICY);
  if (options.cacheControl) reply.header('Cache-Control', options.cacheControl);
  return reply.send(result.value.bytes);
}

/** Registers asset upload and retrieval routes under /projects/:projectId/assets. */
export async function assetsRoutes(app: FastifyInstance): Promise<void> {
  await app.register(multipart, { limits: { fileSize: app.config.storage.maxUploadSizeBytes } });

  app.post<{ Params: { projectId: string }; Querystring: { parentId: string } }>(
    '/projects/:projectId/assets',
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);
      if (!request.query.parentId) {
        return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: 'parentId query parameter is required' } });
      }
      const parentId = FileNodeId.create(request.query.parentId);

      const data = await request.file();
      if (!data) {
        return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: 'No file provided' } });
      }

      // Refused here like a created or renamed node: the file store refuses it too, but only by throwing.
      if (isReservedMetadataName(data.filename)) {
        return sendHiddenMetadataError(reply);
      }

      const bytes = await data.toBuffer();
      const mimeType = MimeType.create(data.mimetype || 'application/octet-stream');

      // A non-member is refused before the write-lock is looked up, or its 409 would tell them about the project.
      const membership = await requireProjectMembership(request, actorId, projectId);
      if (!membership.success) {
        return reply.status(403).send({ error: { code: 'FORBIDDEN', message: membership.error.message } });
      }

      return writeProjectFiles(request, reply, projectId, async () => {
        const useCase = new UploadAssetUseCase(
          request.server.repos.projectMember,
          request.server.repos.fileNode,
          request.server.repos.asset,
          request.server.repos.document,
          request.server.stores.fileStore,
          request.server.repos.systemSetting,
          request.server.config.storage.maxUploadSizeBytes,
          request.server.repos.auditLog,
          request.server.services.uploadChecks,
          requestLogger(request),
        );

        const result = await useCase.execute(actorId, projectId, parentId, data.filename, mimeType, bytes, requestContextFrom(request));

        if (!result.success) {
          if (result.error instanceof PermissionDeniedError) {
            return reply.status(403).send({ error: { code: 'FORBIDDEN', message: result.error.message } });
          }
          if (result.error instanceof UnsupportedFileNameError) {
            return reply.status(400).send({ error: { code: 'UNSUPPORTED_NAME', message: result.error.message } });
          }
          if (result.error instanceof UnsupportedMediaTypeError) {
            const { message, reasons } = result.error;
            return reply.status(415).send({ error: { code: 'UNSUPPORTED_MEDIA_TYPE', message, reasons } });
          }
          if (result.error instanceof UploadTooLargeError) {
            return reply.status(413).send({ error: { code: 'FILE_TOO_LARGE', message: 'File exceeds maximum permitted size' } });
          }
          if (result.error instanceof ValidationError) {
            return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: result.error.message } });
          }
          if (result.error instanceof FileConflictError) {
            return reply.status(409).send({ error: { code: 'CONFLICT', message: result.error.message } });
          }
          if (result.error instanceof FileNodeNotFoundError) {
            return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Parent folder not found' } });
          }
          return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } });
        }

        const event: FileTreeEventDto = { type: 'created', fileNodeId: result.value.fileNodeId.value, nodeType: 'file', name: data.filename, path: result.value.storagePath, parentId: request.query.parentId };
        request.server.fileTreeEventBus.emit(projectId.value, event);

        return reply.status(201).send({
          assetId: result.value.fileNodeId.value,
          storagePath: result.value.storagePath,
        });
      });
    },
  );

  app.get<{ Params: { projectId: string; assetId: string } }>(
    '/projects/:projectId/assets/:assetId',
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);
      const fileNodeId = FileNodeId.create(request.params.assetId);

      const useCase = new GetAssetContentUseCase(
        request.server.repos.projectMember,
        request.server.repos.asset,
        request.server.repos.fileNode,
        request.server.stores.fileStore,
      );

      const result = await useCase.execute(actorId, projectId, fileNodeId);
      return sendAssetContent(reply, result, { disposition: 'attachment', notFoundMessage: 'Asset not found' });
    },
  );

  // Serves a project asset addressed by its path (e.g. /projects/:id/images/diagram.png).
  // This is the base path the preview's `imagesdir` points at, so AsciiDoc image macros —
  // which reference files by path, not id — resolve. Disposition is `inline` so browsers
  // render the image in <img> rather than treating it as a download.
  app.get<{ Params: { projectId: string; '*': string } }>(
    '/projects/:projectId/images/*',
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);
      // Fastify has already decoded the wildcard once, as it does every parameter. Decoding it again
      // would turn a file named `a%20b.png` into `a b.png`, and fail on `50%.png` altogether.
      const path = request.params['*'];

      const useCase = new GetAssetContentByPathUseCase(
        request.server.repos.projectMember,
        request.server.repos.asset,
        request.server.repos.fileNode,
        request.server.stores.fileStore,
      );

      const result = await useCase.execute(actorId, projectId, path);
      return sendAssetContent(reply, result, {
        disposition: 'inline',
        cacheControl: 'private, max-age=60',
        notFoundMessage: 'Image not found',
      });
    },
  );
}
