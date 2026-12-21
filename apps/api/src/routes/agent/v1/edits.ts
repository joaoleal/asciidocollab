import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AgentRefusedError, FileNodeId, PendingActionId, ProjectId, TooManyPendingActionsError, ValidationError } from '@asciidocollab/domain';
import type { DomainError } from '@asciidocollab/domain';
import { directEditBatchSchema, directEditBodySchema } from '@asciidocollab/shared';
import type { AgentPendingActionDto, DirectEditResultDto, PendingEditResultDto } from '@asciidocollab/shared';
import { editConflictDtos, refusalProblem, sendAgentProblem } from '../../../plugins/agent-problem-details';
import { CONFLICTS_SCHEMA, PROBLEM_RESPONSES, UUID, agentReadRequest, markUntrusted, problemResponse, sendAgentError } from './agent-http';
import { toEditAnchor } from './edit-anchor';

/** Most bytes a batch may take as JSON; the instance limits the texts in it further. */
const EDIT_BODY_MAX_BYTES = 3 * 1024 * 1024;

/** A file version as a strong entity tag, the form a read sends it in. */
const VERSION_TAG = /^"(\d{1,16})"$/;

const DATE_TIME = { type: 'string', format: 'date-time' } as const;

/** Reads the body with the version it names, there or in `If-Match`. */
function readBatch(request: FastifyRequest) {
  const { body } = request;
  const named = typeof body === 'object' && body !== null && 'baseVersion' in body;
  const tag = VERSION_TAG.exec(request.headers['if-match'] ?? '')?.[1];
  // A missing version is no malformed body: it is answered as a request that must be conditional.
  const parsed = directEditBatchSchema.safeParse(named || typeof body !== 'object' ? body : { ...body, baseVersion: Number(tag ?? 0) });
  if (!parsed.success) return null;
  return { ...parsed.data, baseVersion: named || tag !== undefined ? parsed.data.baseVersion : null };
}

/** Sends why nothing changed; a batch over the limit is a body that is too large, unlike too much that waits. */
function sendEditFailure(reply: FastifyReply, error: DomainError): FastifyReply {
  const tooLarge = error instanceof AgentRefusedError && error.refusal.reason === 'limit' && !(error instanceof TooManyPendingActionsError);
  return tooLarge ? sendAgentProblem(reply, refusalProblem(error.refusal, 413)) : sendAgentError(reply, error);
}

/**
 * An agent's direct edits to text files, and what became of those a person must approve first. An edit is
 * always made against a version the agent read, and never replaces text the agent did not see.
 *
 * @param app - The agent scope the routes join.
 */
export async function agentEditsRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Params: { projectId: string; fileId: string }; Body: unknown }>(
    '/projects/:projectId/files/:fileId/edits',
    {
      bodyLimit: EDIT_BODY_MAX_BYTES,
      config: { agentFamily: 'write', agentBody: directEditBodySchema() },
      schema: {
        summary: 'Change a text file directly',
        description:
          'Each change names a place in the version you read and the exact text you read there; it is made only while that ' +
          'text is still there, whatever people changed around it. `atomic` makes all changes or none; `partial` makes ' +
          'those that still fit. After a lost answer read the file again: its version shows whether the edit landed. The ' +
          'version may also be sent as `If-Match`. A batch that removes much of the file waits for a person’s approval.',
        params: { type: 'object', required: ['projectId', 'fileId'], properties: { projectId: UUID, fileId: UUID } },
        body: { type: 'object' },
        response: {
          200: {
            type: 'object',
            required: ['version', 'applied'],
            properties: {
              version: { type: 'integer', description: 'The file’s version now.' },
              applied: { type: 'array', items: { type: 'integer' }, description: 'Positions of the changes that were made.' },
              conflicts: CONFLICTS_SCHEMA,
            },
          },
          202: {
            type: 'object',
            description: 'Nothing changed yet: a person decides. Follow it at `pending-actions/{id}`.',
            required: ['pendingActionId'],
            properties: { pendingActionId: UUID, conflicts: CONFLICTS_SCHEMA },
          },
          ...PROBLEM_RESPONSES,
          400: problemResponse('The body is not acceptable, or two changes reach into the same text.'),
          409: problemResponse('`edit_conflict`: `conflicts` names each change that does not fit; or `git_operation_in_progress`. Nothing changed.'),
          412: problemResponse('`version_too_old`: `currentVersion` is the version now. Read the file again; nothing changed.'),
          413: problemResponse('More changes or text than `Agent-Limits: batch=` allows.'),
          422: problemResponse('The batch needs approval and as many of your requests wait for one as you may have (`refusal.reason` `limit`). Nothing changed.'),
          428: problemResponse('`base_version_required`: say which version the changes were made against.'),
          503: problemResponse('The live document did not answer in time; nothing changed.'),
          504: problemResponse('`outcome_unknown`: the answer was lost and the edit may have landed. Read the file again.'),
        },
      },
    },
    async (request, reply): Promise<DirectEditResultDto | PendingEditResultDto | FastifyReply> => {
      const batch = readBatch(request);
      if (batch === null) return sendAgentError(reply, new ValidationError('The batch is not valid'));
      const result = await request.server.agent.editFile.execute(agentReadRequest(request), {
        projectId: ProjectId.create(request.params.projectId),
        fileNodeId: FileNodeId.create(request.params.fileId),
        baseVersion: batch.baseVersion,
        mode: batch.mode,
        edits: batch.edits.map(({ anchor, expected, replacement }) => ({ anchor: toEditAnchor(anchor), expected, replacement })),
      });
      if (!result.success) return sendEditFailure(reply, result.error);
      const { value } = result;
      const conflicts = value.conflicts.length === 0 ? {} : { conflicts: editConflictDtos(value.conflicts) };
      if (value.conflicts.length > 0) markUntrusted(reply);
      if (value.kind === 'applied') return { version: value.version, applied: [...value.applied], ...conflicts };
      reply.status(202);
      return { pendingActionId: value.pendingActionId.value, ...conflicts };
    },
  );

  app.get<{ Params: { projectId: string; actionId: string } }>(
    '/projects/:projectId/pending-actions/:actionId',
    {
      schema: {
        summary: 'See whether a change you asked approval for was decided',
        description: 'Only your own requests, whatever your scopes are.',
        params: { type: 'object', required: ['projectId', 'actionId'], properties: { projectId: UUID, actionId: UUID } },
        response: {
          200: {
            type: 'object',
            required: ['id', 'kind', 'state', 'failureReason', 'createdAt', 'expiresAt'],
            properties: {
              id: UUID,
              kind: { type: 'string' },
              state: { type: 'string', enum: ['PENDING', 'APPROVED', 'APPLIED', 'REJECTED', 'EXPIRED', 'CANCELLED', 'FAILED'] },
              failureReason: { type: ['string', 'null'], description: 'Why an approved change was not made.' },
              createdAt: DATE_TIME,
              expiresAt: DATE_TIME,
            },
          },
          ...PROBLEM_RESPONSES,
        },
      },
    },
    async (request, reply): Promise<AgentPendingActionDto | FastifyReply> => {
      const result = await request.server.agent.getPendingAction.execute(agentReadRequest(request), {
        projectId: ProjectId.create(request.params.projectId),
        actionId: PendingActionId.create(request.params.actionId),
      });
      if (!result.success) return sendAgentError(reply, result.error);
      const { id, kind, state, failureReason, createdAt, expiresAt } = result.value;
      return { id: id.value, kind, state, failureReason, createdAt: createdAt.toISOString(), expiresAt: expiresAt.toISOString() };
    },
  );
}
