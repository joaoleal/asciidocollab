import type { FastifyInstance, FastifyReply } from 'fastify';
import { FileNodeId, ProjectId, StaleVersionError } from '@asciidocollab/domain';
import type { AgentBinaryFile, AgentTextFile, LineRange } from '@asciidocollab/domain';
import type { FilePresenceDto, FileRevisionsDto } from '@asciidocollab/shared';
import { AGENT_ACTIVITIES } from '@asciidocollab/primitives';
import { sendAgentProblem, versionGoneProblem } from '../../../plugins/agent-problem-details';
import {
  DATE_TIME,
  LINE_RANGE,
  PAGING_QUERY,
  PROBLEM_RESPONSES,
  UNTRUSTED_TEXT_SCHEMA,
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

/** JSON schema of a person or an agent, by display name. */
const AUTHOR_SCHEMA = {
  type: 'object',
  required: ['displayName', 'kind'],
  properties: { displayName: { type: 'string' }, kind: { type: 'string', enum: ['person', 'agent'] } },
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
 * A project's files within the grant's paths, one file's content, what others changed in it and who is in it.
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

  app.get<{ Params: FileRouteParameters; Querystring: { since: number } }>(
    '/projects/:projectId/files/:fileId/changes',
    {
      schema: {
        summary: 'List what others changed in a text file since a version you read',
        description:
          'Your own changes are left out. Lines are counted in the file as it is now, and `text` is what they say now. You then ' +
          'count as having read the file at `to`.',
        params: FILE_PARAMS,
        querystring: {
          type: 'object',
          required: ['since'],
          properties: { since: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: 'The version you have, as in the `ETag` of your read.' } },
        },
        response: {
          200: {
            type: 'object',
            required: ['from', 'to', 'revisions'],
            properties: {
              from: { type: 'integer' },
              to: { type: 'integer', description: 'The file’s version now.' },
              revisions: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['by', 'at', 'lines', 'text'],
                  properties: { by: AUTHOR_SCHEMA, at: DATE_TIME, lines: LINE_RANGE, text: UNTRUSTED_TEXT_SCHEMA },
                },
              },
            },
          },
          304: { description: 'The file is still at that version.', type: 'null' },
          ...PROBLEM_RESPONSES,
          400: problemResponse('No version, one the file has not reached, or a file that is no text.'),
          410: problemResponse('`version_too_old`: read the file again, `currentVersion` is the version now. `gone`: the file was deleted.'),
          422: problemResponse('The changed lines are larger than the read limit (`Agent-Limits: read=`); read the file by lines.'),
          503: problemResponse('The live document cannot be read right now; retry shortly.'),
        },
      },
    },
    async (request, reply): Promise<FileRevisionsDto | FastifyReply> => {
      const { since } = request.query;
      const result = await request.server.agent.readFileChanges.execute(agentReadRequest(request), {
        projectId: ProjectId.create(request.params.projectId),
        fileNodeId: FileNodeId.create(request.params.fileId),
        since,
      });
      if (!result.success) {
        const { error } = result;
        return error instanceof StaleVersionError ? sendAgentProblem(reply, versionGoneProblem(error)) : sendAgentError(reply, error);
      }
      const { from, to, changes } = result.value;
      markUntrusted(reply).header('etag', `"${to}"`).header('cache-control', 'no-store');
      if (from === to) return reply.status(304).send();
      return {
        from,
        to,
        revisions: changes.map(({ by, at, lines, text }) => ({
          by: { displayName: by.displayName, kind: by.kind },
          at: at.toISOString(),
          lines: [lines.from, lines.to],
          text,
        })),
      };
    },
  );

  app.get<{ Params: FileRouteParameters }>(
    '/projects/:projectId/files/:fileId/presence',
    {
      schema: {
        summary: 'See who is in a file, and where',
        description: 'People by display name with the line their cursor is in, and agents with the regions they claimed.',
        params: FILE_PARAMS,
        response: {
          200: {
            type: 'object',
            required: ['people', 'agents'],
            properties: {
              people: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['displayName', 'kind', 'line'],
                  properties: { ...AUTHOR_SCHEMA.properties, line: { type: ['integer', 'null'] } },
                },
              },
              agents: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['displayName', 'kind', 'onBehalfOf', 'activity', 'claims'],
                  properties: {
                    ...AUTHOR_SCHEMA.properties,
                    onBehalfOf: { type: 'string' },
                    activity: { type: 'string', enum: AGENT_ACTIVITIES },
                    claims: {
                      type: 'array',
                      items: { type: 'object', required: ['lines', 'until'], properties: { lines: LINE_RANGE, until: DATE_TIME } },
                    },
                  },
                },
              },
            },
          },
          ...PROBLEM_RESPONSES,
          410: problemResponse('`gone`: the file was deleted.'),
          503: problemResponse('The live document cannot be read right now; retry shortly.'),
        },
      },
    },
    async (request, reply): Promise<FilePresenceDto | FastifyReply> => {
      const result = await request.server.agent.listFilePresence.execute(agentReadRequest(request), {
        projectId: ProjectId.create(request.params.projectId),
        fileNodeId: FileNodeId.create(request.params.fileId),
      });
      if (!result.success) return sendAgentError(reply, result.error);
      const { people, agents } = result.value;
      reply.header('cache-control', 'no-store');
      return {
        people: people.map(({ displayName, line }) => ({ displayName, kind: 'person', line })),
        agents: agents.map(({ agentName, onBehalfOf, activity, claims }) => ({
          displayName: agentName,
          kind: 'agent',
          onBehalfOf,
          activity,
          claims: claims.map(({ lines, until }) => ({ lines: [lines.from, lines.to], until: until.toISOString() })),
        })),
      };
    },
  );
}
