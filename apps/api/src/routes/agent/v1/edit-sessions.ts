import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  AgentEditSessionId,
  EDIT_SESSION_FILES_MAX,
  EDIT_SESSION_REGIONS_MAX,
  FileNodeId,
  OPEN_EDIT_SESSIONS_MAX,
  ProjectId,
  ValidationError,
} from '@asciidocollab/domain';
import type { RegionToClaim } from '@asciidocollab/domain';
import { AGENT_ACTIVITIES } from '@asciidocollab/primitives';
import { editSessionBodySchemas, openEditSessionSchema, updateEditSessionSchema } from '@asciidocollab/shared';
import type { ClaimedRegionInput, EditSessionDto, OpenedEditSessionDto } from '@asciidocollab/shared';
import { DATE_TIME, PROBLEM_RESPONSES, UUID, agentReadRequest, problemResponse, sendAgentError } from './agent-http';

const BODIES = editSessionBodySchemas();

const SESSION_PARAMS = { type: 'object', required: ['projectId', 'sessionId'], properties: { projectId: UUID, sessionId: UUID } } as const;

const EXPIRES_AT = { ...DATE_TIME, description: 'Ten minutes after your last request; every request starts them again.' } as const;

const CLAIMED = problemResponse(
  'Another agent holds a region you want (`refusal.reason` `claimed`): `index` is its position in `regions`, `holder` works on it and `until` is when its claim lapses. Nothing was claimed.',
);

const UNAVAILABLE = problemResponse('The live document did not answer in time.');

/** Maps a region from the wire. */
function toRegion(region: ClaimedRegionInput): RegionToClaim {
  const fileNodeId = FileNodeId.create(region.fileId);
  if ('lines' in region) return { fileNodeId, place: { kind: 'lines', from: region.lines[0], to: region.lines[1] } };
  return { fileNodeId, place: { kind: 'section', id: region.section } };
}

/** Parameters naming one session. */
interface SessionParameters {
  projectId: string;
  sessionId: string;
}

/**
 * An agent's edit sessions: while one is open, people see the agent in the files it names, other agents
 * stay out of the regions it claims, and every answer tells the agent what others changed there.
 *
 * @param app - The agent scope the routes join.
 */
export async function agentEditSessionsRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Params: { projectId: string }; Body: unknown }>(
    '/projects/:projectId/edit-sessions',
    {
      config: { agentFamily: 'write', agentBody: BODIES.opening },
      schema: {
        summary: 'Say which files you work on, and claim regions of them',
        description:
          `Names 1 to ${EDIT_SESSION_FILES_MAX} text files, the one you are in first, and up to ${EDIT_SESSION_REGIONS_MAX} regions, all claimed or none. ` +
          `You have at most ${OPEN_EDIT_SESSIONS_MAX} sessions open. Claiming needs the right to edit or to suggest. A claim keeps other agents out, never a person, and lapses five minutes after your last ` +
          'request. While a session is open every answer carries `Agent-Changes`, and JSON answers `changes`: what others changed in its files since you last read them.',
        params: { type: 'object', required: ['projectId'], properties: { projectId: UUID } },
        body: { type: 'object' },
        response: {
          201: {
            type: 'object',
            required: ['id', 'expiresAt', 'files'],
            properties: {
              id: UUID,
              expiresAt: EXPIRES_AT,
              files: {
                type: 'array',
                description: 'The version of each file from which on others’ changes are reported.',
                items: { type: 'object', required: ['fileId', 'version'], properties: { fileId: UUID, version: { type: 'integer' } } },
              },
            },
          },
          ...PROBLEM_RESPONSES,
          400: problemResponse('The body is not acceptable, a file is no text, or a region is not in the file.'),
          409: CLAIMED,
          422: problemResponse('You have as many sessions open as you may (`refusal.reason` `limit`).'),
          503: UNAVAILABLE,
        },
      },
    },
    async (request, reply): Promise<OpenedEditSessionDto | FastifyReply> => {
      const body = openEditSessionSchema.safeParse(request.body);
      if (!body.success) return sendAgentError(reply, new ValidationError('The edit session is not valid'));
      const { files, regions, activity } = body.data;
      const result = await request.server.agent.openEditSession.execute(agentReadRequest(request), {
        projectId: ProjectId.create(request.params.projectId),
        fileNodeIds: files.map((id) => FileNodeId.create(id)),
        regions: regions.map((region) => toRegion(region)),
        activity,
      });
      if (!result.success) return sendAgentError(reply, result.error);
      const { id, expiresAt, files: opened } = result.value;
      reply.status(201);
      return {
        id: id.value,
        expiresAt: expiresAt.toISOString(),
        files: opened.map(({ fileNodeId, version }) => ({ fileId: fileNodeId.value, version })),
      };
    },
  );

  app.patch<{ Params: SessionParameters; Body: unknown }>(
    '/projects/:projectId/edit-sessions/:sessionId',
    {
      config: { agentFamily: 'write', agentBody: BODIES.change },
      schema: {
        summary: 'Claim other regions, or say you do something else',
        description: '`regions` replaces those the session has, all claimed or none; an empty list gives them up. What the request does not name stays.',
        params: SESSION_PARAMS,
        body: { type: 'object' },
        response: {
          200: {
            type: 'object',
            required: ['id', 'activity', 'expiresAt'],
            properties: { id: UUID, activity: { type: 'string', enum: AGENT_ACTIVITIES }, expiresAt: EXPIRES_AT },
          },
          ...PROBLEM_RESPONSES,
          400: problemResponse('The body is not acceptable, or a region is not in the session’s files.'),
          409: CLAIMED,
          503: UNAVAILABLE,
        },
      },
    },
    async (request, reply): Promise<EditSessionDto | FastifyReply> => {
      const body = updateEditSessionSchema.safeParse(request.body);
      if (!body.success) return sendAgentError(reply, new ValidationError('The change is not valid'));
      const { regions, activity } = body.data;
      const result = await request.server.agent.updateEditSession.execute(agentReadRequest(request), {
        projectId: ProjectId.create(request.params.projectId),
        sessionId: AgentEditSessionId.create(request.params.sessionId),
        regions: regions === undefined ? null : regions.map((region) => toRegion(region)),
        activity: activity ?? null,
      });
      if (!result.success) return sendAgentError(reply, result.error);
      const session = result.value;
      return { id: session.id.value, activity: session.activity, expiresAt: session.expiresAt.toISOString() };
    },
  );

  app.delete<{ Params: SessionParameters }>(
    '/projects/:projectId/edit-sessions/:sessionId',
    {
      config: { agentFamily: 'write' },
      schema: {
        summary: 'Say you are done, and give up the regions',
        params: SESSION_PARAMS,
        response: { 204: { type: 'null', description: 'Closed.' }, ...PROBLEM_RESPONSES, 503: UNAVAILABLE },
      },
    },
    async (request, reply): Promise<FastifyReply> => {
      const result = await request.server.agent.closeEditSession.execute(agentReadRequest(request), {
        projectId: ProjectId.create(request.params.projectId),
        sessionId: AgentEditSessionId.create(request.params.sessionId),
      });
      return result.success ? reply.status(204).send() : sendAgentError(reply, result.error);
    },
  );
}
