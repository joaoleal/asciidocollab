import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { FileNodeId, ProjectId } from '@asciidocollab/domain';
import type { WrittenBinary } from '@asciidocollab/domain';
import type { AgentPendingWriteDto, AgentStagedAssetDto, AgentWrittenFileDto } from '@asciidocollab/shared';
import { PENDING_WRITE_SCHEMA, PROBLEM_RESPONSES, UUID, WRITTEN_FILE_SCHEMA, agentReadRequest, pendingWrite, problemResponse, sendAgentError } from './agent-http';

/** A binary version as a strong entity tag, the form a read sends it in; the quotes may be left out. */
const BINARY_VERSION_TAG = /^"?(sha256:[\da-f]{64})"?$/i;

/** How the bytes are documented; the route takes them raw, so this is never used to validate. */
const RAW_BODY_DOC = { type: 'string', format: 'binary', description: 'The whole file, raw, with its type as `Content-Type`.' } as const;

/** The answers every raw upload may get before or because of its bytes. */
const UPLOAD_RESPONSES = {
  ...PROBLEM_RESPONSES,
  411: problemResponse('`length_required`: the request has no `Content-Length`.'),
  413: problemResponse('More than the instance upload limit (`Agent-Limits: upload=`); checked before the body is read.'),
  415: problemResponse('`unsupported_media_type`: the bytes are not what `Content-Type` says, the type is not accepted, or an SVG is outside the safe subset; `reasons` says why. Nothing is ever changed to fit.'),
} as const;

/**
 * Builds the error the scope's error handler answers with the given status.
 *
 * @param statusCode - 411 or 413.
 * @param message - Kept out of the answer, which takes a fixed text per status.
 * @returns The error to throw.
 */
function refusedBody(statusCode: 411 | 413, message: string): Error {
  return Object.assign(new Error(message), { statusCode });
}

/**
 * Refuses an upload by its `Content-Length` before any byte of it is read: a missing one is 411, one over the
 * instance upload limit 413. Runs after authentication and the rate limit.
 *
 * @param request - The upload request.
 * @param _reply - Unused; the error handler answers.
 * @param payload - The unread body, passed on untouched.
 * @returns The same body.
 * @throws {Error} With status 411 or 413.
 */
async function measuredBody<T>(request: FastifyRequest, _reply: FastifyReply, payload: T): Promise<T> {
  const declared = request.headers['content-length'];
  if (declared === undefined) throw refusedBody(411, 'Upload without Content-Length');
  if (Number(declared) > request.server.config.storage.maxUploadSizeBytes) throw refusedBody(413, 'Upload over the instance limit');
  return payload;
}

/** The raw bytes of a request; an empty body arrives as nothing. */
function bytesOf(body: unknown): Buffer {
  return Buffer.isBuffer(body) ? body : Buffer.alloc(0);
}

/** The type the bytes are declared as, as sent. */
function declaredType(request: FastifyRequest): string {
  return request.headers['content-type'] ?? '';
}

/** Answers a binary write that landed, with its version as the entity tag. */
function writtenFile(reply: FastifyReply, written: WrittenBinary): AgentWrittenFileDto {
  const version = `sha256:${written.sha256}`;
  reply.header('etag', `"${version}"`);
  return { id: written.fileNodeId.value, path: written.path, version };
}

/**
 * An agent's uploads: new binary files, new bytes for one, and bytes kept aside for a suggestion. Each takes the
 * raw file as its body, within the instance upload limit, and is checked like a person's upload: its bytes must be
 * what its type says, and an SVG must keep to the safe subset. Nothing is ever changed to fit.
 *
 * @param app - The agent scope the routes join.
 */
export async function agentUploadsRoutes(app: FastifyInstance): Promise<void> {
  const bodyLimit = app.config.storage.maxUploadSizeBytes;
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit }, (_request, body, done) => {
    done(null, body);
  });

  app.post<{ Params: { projectId: string }; Querystring: { path: string } }>(
    '/projects/:projectId/uploads',
    {
      bodyLimit,
      preParsing: measuredBody,
      config: { agentFamily: 'upload', agentBody: RAW_BODY_DOC },
      schema: {
        summary: 'Upload a file',
        description:
          'An AsciiDoc or text path becomes an editable document; anything else is kept as a binary. The folder must exist. On ' +
          'an instance where agents write only with approval, a person decides first.',
        params: { type: 'object', required: ['projectId'], properties: { projectId: UUID } },
        querystring: {
          type: 'object',
          required: ['path'],
          properties: { path: { type: 'string', minLength: 1, maxLength: 4096, description: 'Where it goes, inside the grant’s path patterns.' } },
        },
        response: {
          201: WRITTEN_FILE_SCHEMA,
          202: PENDING_WRITE_SCHEMA,
          ...UPLOAD_RESPONSES,
          400: problemResponse('No path, or one that cannot be a file.'),
          409: problemResponse('`file_conflict`: a file is already there; or `git_operation_in_progress`.'),
        },
      },
    },
    async (request, reply): Promise<AgentWrittenFileDto | AgentPendingWriteDto | FastifyReply> => {
      const result = await request.server.agent.uploadFile.execute(agentReadRequest(request), {
        projectId: ProjectId.create(request.params.projectId),
        path: request.query.path,
        mediaType: declaredType(request),
        bytes: bytesOf(request.body),
      });
      if (!result.success) return sendAgentError(reply, result.error);
      if (result.value.kind === 'pending') return pendingWrite(reply, result.value.pendingActionId);
      reply.status(201);
      return writtenFile(reply, result.value.value);
    },
  );

  app.put<{ Params: { projectId: string; fileId: string } }>(
    '/projects/:projectId/files/:fileId/content',
    {
      bodyLimit,
      preParsing: measuredBody,
      config: { agentFamily: 'upload', agentBody: RAW_BODY_DOC },
      schema: {
        summary: 'Replace a binary file’s bytes',
        description:
          'Send `If-Match` with the version you read (`"sha256:<hex>"`). Replacing loses the old bytes, so it follows the ' +
          'project’s choice for deletes and moves: at once, after a person’s approval, or never. Text files are edited instead.',
        params: { type: 'object', required: ['projectId', 'fileId'], properties: { projectId: UUID, fileId: UUID } },
        response: {
          200: WRITTEN_FILE_SCHEMA,
          202: PENDING_WRITE_SCHEMA,
          ...UPLOAD_RESPONSES,
          400: problemResponse('The file is text; edit it instead.'),
          403: problemResponse('Refused: `refusal.reason` `project_switch` when the project keeps replacements away from agents.'),
          409: problemResponse('`git_operation_in_progress`: git holds the project. Nothing changed.'),
          412: problemResponse('`version_too_old`: `currentVersion` is the version now. Read the file again; nothing changed.'),
          428: problemResponse('`base_version_required`: send `If-Match` with the version you read.'),
        },
      },
    },
    async (request, reply): Promise<AgentWrittenFileDto | AgentPendingWriteDto | FastifyReply> => {
      const ifMatch = request.headers['if-match'];
      const result = await request.server.agent.replaceBinary.execute(agentReadRequest(request), {
        projectId: ProjectId.create(request.params.projectId),
        fileNodeId: FileNodeId.create(request.params.fileId),
        ifMatch: ifMatch === undefined ? null : (BINARY_VERSION_TAG.exec(ifMatch)?.[1]?.toLowerCase() ?? ifMatch),
        mediaType: declaredType(request),
        bytes: bytesOf(request.body),
      });
      if (!result.success) return sendAgentError(reply, result.error);
      if (result.value.kind === 'pending') return pendingWrite(reply, result.value.pendingActionId);
      return writtenFile(reply, result.value.value);
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/projects/:projectId/staged-assets',
    {
      bodyLimit,
      preParsing: measuredBody,
      config: { agentFamily: 'upload', agentBody: RAW_BODY_DOC },
      schema: {
        summary: 'Keep a binary file aside for a suggestion',
        description:
          'Name the answer’s `id` as `stagedAssetId` in a suggestion that adds or replaces a binary file. The bytes are ' +
          'discarded when that suggestion closes, and at `expiresAt` in any case.',
        params: { type: 'object', required: ['projectId'], properties: { projectId: UUID } },
        response: {
          201: {
            type: 'object',
            required: ['id', 'mediaType', 'size', 'version', 'expiresAt'],
            properties: {
              id: UUID,
              mediaType: { type: 'string' },
              size: { type: 'integer' },
              version: { type: 'string', description: '`sha256:<hex>` of the bytes.' },
              expiresAt: { type: 'string', format: 'date-time' },
            },
          },
          ...UPLOAD_RESPONSES,
        },
      },
    },
    async (request, reply): Promise<AgentStagedAssetDto | FastifyReply> => {
      const result = await request.server.agent.stageAsset.execute(agentReadRequest(request), {
        projectId: ProjectId.create(request.params.projectId),
        mediaType: declaredType(request),
        bytes: bytesOf(request.body),
      });
      if (!result.success) return sendAgentError(reply, result.error);
      const staged = result.value;
      reply.status(201);
      return {
        id: staged.id.value,
        mediaType: staged.mimeType,
        size: staged.sizeBytes,
        version: `sha256:${staged.sha256}`,
        expiresAt: staged.expiresAt.toISOString(),
      };
    },
  );
}
