import type { FastifyInstance, FastifyReply } from 'fastify';
import { FileNodeId, ProjectId } from '@asciidocollab/domain';
import type { AgentBinaryFile, AgentTextFile, LineRange } from '@asciidocollab/domain';
import {
  PAGING_QUERY,
  PROBLEM_RESPONSES,
  UUID,
  agentReadRequest,
  decodeCursor,
  linkNextPage,
  markUntrusted,
  notModified,
  problemResponse,
  sendAgentError,
} from './agent-http';

/** Media types a browser would run or render as a page: always downloaded, never shown inline. */
const ACTIVE_MEDIA_TYPES: ReadonlySet<string> = new Set(['image/svg+xml', 'text/html', 'application/xhtml+xml']);

/** Locks an SVG opened anyway into a sandbox without scripts or outside requests. */
const SVG_POLICY = "sandbox; default-src 'none'; style-src 'unsafe-inline'";

const LINES = /^(\d{1,9})-(\d{1,9})$/;

/** JSON schema of a file in a listing. */
const FILE_SCHEMA = {
  type: 'object',
  required: ['id', 'path', 'kind', 'mediaType', 'size', 'version'],
  properties: {
    id: UUID,
    path: { type: 'string' },
    kind: { type: 'string', enum: ['text', 'binary'] },
    mediaType: { type: 'string' },
    size: { type: ['integer', 'null'], description: 'Bytes of a binary; null for text, whose size comes with a read.' },
    version: {
      type: ['string', 'null'],
      description: 'A binary’s `sha256:<hex>`, or null for text (read it for its version) and for a binary not yet read.',
    },
  },
} as const;

/** Path parameters of a file route. */
interface FileRouteParameters {
  projectId: string;
  fileId: string;
}

const FILE_PARAMS = {
  type: 'object',
  required: ['projectId', 'fileId'],
  properties: { projectId: UUID, fileId: UUID },
} as const;

/**
 * Parses `?lines=10-40`.
 *
 * @param lines - The query value, if given.
 * @returns The range, or undefined for the whole file (the schema has already refused a malformed one).
 */
function lineRange(lines: string | undefined): LineRange | undefined {
  const match = lines === undefined ? null : LINES.exec(lines);
  return match === null ? undefined : { from: Number(match[1]), to: Number(match[2]) };
}

/**
 * Sends a text file's lines as the body, with its version as the entity tag.
 *
 * @param reply - The reply to send on.
 * @param file - The text and its version.
 * @param fresh - Whether the agent already holds this version.
 * @returns The sent reply.
 */
function sendText(reply: FastifyReply, file: AgentTextFile, fresh: boolean): FastifyReply {
  markUntrusted(reply)
    .header('etag', `"${file.version}"`)
    .header('cache-control', 'no-store')
    .header('x-content-type-options', 'nosniff')
    .header('agent-lines', `${file.lines.from}-${file.lines.to}/${file.lines.total}`);
  if (fresh) return reply.status(304).send();
  return reply.type('text/plain; charset=utf-8').send(file.text.text);
}

/**
 * Sends a binary's bytes with its stored type, never letting a browser run them.
 *
 * @param reply - The reply to send on.
 * @param file - The bytes and their metadata.
 * @param fresh - Whether the agent already holds this version.
 * @returns The sent reply.
 */
function sendBinary(reply: FastifyReply, file: AgentBinaryFile, fresh: boolean): FastifyReply {
  reply
    .header('etag', `"sha256:${file.sha256}"`)
    .header('cache-control', 'no-store')
    .header('x-content-type-options', 'nosniff');
  const mediaType = file.mediaType.toLowerCase();
  if (ACTIVE_MEDIA_TYPES.has(mediaType)) {
    const name = file.path.split('/').at(-1) ?? 'file';
    reply.header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
  }
  if (mediaType === 'image/svg+xml') reply.header('content-security-policy', SVG_POLICY);
  if (fresh) return reply.status(304).send();
  return reply.type(file.mediaType).send(file.bytes);
}

/**
 * A project's files within the grant's paths, one file's content, and its outline.
 *
 * @param app - The agent scope the routes join.
 */
export async function agentFilesRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { projectId: string }; Querystring: { limit: number; cursor?: string } }>(
    '/projects/:projectId/files',
    {
      schema: {
        summary: 'List the files the grant’s path patterns allow',
        params: { type: 'object', required: ['projectId'], properties: { projectId: UUID } },
        querystring: { type: 'object', properties: PAGING_QUERY },
        response: {
          200: { type: 'object', required: ['items'], properties: { items: { type: 'array', items: FILE_SCHEMA } } },
          ...PROBLEM_RESPONSES,
        },
      },
    },
    async (request, reply) => {
      const result = await request.server.agent.listFiles.execute(
        agentReadRequest(request),
        ProjectId.create(request.params.projectId),
        { after: decodeCursor(request.query.cursor), limit: request.query.limit },
      );
      if (!result.success) return sendAgentError(reply, result.error);
      linkNextPage(request, reply, result.value.next);
      return reply.send({
        items: result.value.items.map((file) => ({
          id: file.id.value,
          path: file.path,
          kind: file.kind,
          mediaType: file.mediaType,
          size: file.size,
          version: file.version,
        })),
      });
    },
  );

  app.get<{ Params: FileRouteParameters; Querystring: { lines?: string } }>(
    '/projects/:projectId/files/:fileId',
    {
      schema: {
        summary: 'Read a file: text as its source lines, a binary as its bytes',
        description:
          'Text answers `text/plain` with `ETag` (the version, which only increases), `Agent-Lines: from-to/total` and ' +
          '`Agent-Content-Trust: untrusted`. A binary answers its stored type with `ETag: "sha256:<hex>"`, `nosniff`, ' +
          'and `attachment` for SVG and HTML. `If-None-Match` with the current tag answers 304.',
        params: FILE_PARAMS,
        querystring: {
          type: 'object',
          properties: { lines: { type: 'string', pattern: String.raw`^\d{1,9}-\d{1,9}$`, description: '1-based inclusive range, as `10-40`.' } },
        },
        response: {
          200: { description: 'The file content.', content: { 'text/plain': { schema: { type: 'string' } }, '*/*': { schema: { type: 'string', format: 'binary' } } } },
          304: { description: 'The agent already holds this version.', type: 'null' },
          ...PROBLEM_RESPONSES,
          400: problemResponse('A malformed line range, or one that starts past the end of the file.'),
          422: problemResponse('The content is larger than the read limit (`Agent-Limits: read=`); ask for fewer lines.'),
          503: problemResponse('The live document cannot be read right now; retry shortly.'),
        },
      },
    },
    async (request, reply) => {
      const lines = lineRange(request.query.lines);
      const result = await request.server.agent.readFile.execute(agentReadRequest(request), {
        projectId: ProjectId.create(request.params.projectId),
        fileNodeId: FileNodeId.create(request.params.fileId),
        ...(lines === undefined ? {} : { lines }),
      });
      if (!result.success) return sendAgentError(reply, result.error);
      const file = result.value;
      if (file.kind === 'text') return sendText(reply, file, notModified(request, `"${file.version}"`));
      return sendBinary(reply, file, notModified(request, `"sha256:${file.sha256}"`));
    },
  );
}
