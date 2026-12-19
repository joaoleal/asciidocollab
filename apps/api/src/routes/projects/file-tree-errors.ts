import type { FastifyReply } from 'fastify';
import {
  PermissionDeniedError,
  InsufficientRoleError,
  FileConflictError,
  FileNodeNotFoundError,
  CannotDeleteRootFolderError,
  UnsupportedFileNameError,
} from '@asciidocollab/domain';

/** Maps a string value to the `'file'` or `'folder'` node type union. */
export function toNodeType(value: string): 'file' | 'folder' {
  return value === 'folder' ? 'folder' : 'file';
}

/** Sends the standard 400 response for a file operation that targets reserved internal metadata. */
export function sendHiddenMetadataError(reply: FastifyReply) {
  return reply.status(400).send({
    error: {
      code: 'RESERVED_PATH',
      message: 'This name is reserved for internal metadata and cannot be used',
    },
  });
}

/**
 * Translates a domain error into the appropriate HTTP error response.
 *
 * The `authz.denied` audit event for a {@link PermissionDeniedError} is now
 * recorded inside the file-tree use cases (in the domain), so this boundary
 * helper only maps the error to its HTTP status.
 */
export function sendFileTreeError(reply: FastifyReply, error: Error) {
  if (error instanceof PermissionDeniedError || error instanceof InsufficientRoleError) {
    return reply.status(403).send({ error: { code: 'FORBIDDEN', message: error.message } });
  }
  if (error instanceof FileConflictError) {
    const body: Record<string, unknown> = { error: { code: 'CONFLICT', message: error.message } };
    if (error.existingId) body['existingFileNodeId'] = error.existingId;
    return reply.status(409).send(body);
  }
  if (error instanceof FileNodeNotFoundError) {
    return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'File not found' } });
  }
  if (error instanceof UnsupportedFileNameError) {
    return reply.status(400).send({ error: { code: 'UNSUPPORTED_NAME', message: error.message } });
  }
  if (error instanceof CannotDeleteRootFolderError) {
    return reply.status(400).send({ error: { code: 'CANNOT_DELETE_ROOT', message: error.message } });
  }
  return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } });
}
