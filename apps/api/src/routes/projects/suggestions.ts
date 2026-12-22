import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  AgentGrantId,
  AnchorInvalidError,
  FileNodeId,
  FileNodeNotFoundError,
  GitOperationInProgressError,
  PermissionDeniedError,
  ProjectId,
  ProjectNotFoundError,
  ReviewCommentId,
  UserId,
  ValidationError,
  mediaTypeEssence,
} from '@asciidocollab/domain';
import type { DomainError, ReviewQueueItem, SkippedSuggestion, SuggestionVersion } from '@asciidocollab/domain';
import {
  createSuggestionSchema,
  decideSuggestionsSchema,
  rejectSuggestionsSchema,
  undoAcceptSuggestionsSchema,
} from '@asciidocollab/shared';
import type {
  AcceptSuggestionsResultDto,
  RejectSuggestionsResultDto,
  ReviewQueueCountDto,
  ReviewQueueEntryDto,
  ReviewQueuePageDto,
  SkippedSuggestionDto,
  UndoAcceptSuggestionsResultDto,
} from '@asciidocollab/shared';
import { sendGitOperationInProgressError } from '../../lib/git-write-lock';
import { requestContextFrom } from '../../lib/request-context';
import { UUID_V4 } from '../../lib/uuid-v4';
import { getAuthenticatedUserId } from '../../plugins/require-auth';
import { buildAttachmentDisposition, sanitizeContentDispositionFilename } from '../../lib/sanitize-filename';
import { routeRateLimit } from '../oauth/oauth-http';
import { toSuggestionDto } from '../review/suggestion-dto';
import { SVG_SANDBOX_POLICY } from './assets';
import { sendPolicyFailure } from './agent-policy';

const PAGE_DEFAULT = 50;
const PAGE_MAX = 100;

/** What a page's `nextCursor` looks like. */
const CURSOR = String.raw`^\d{15}_[\da-f-]{36}$`;

/** Most bytes a person's suggestion may take: the passage and its new text, 256 KiB each, as JSON. */
const SUGGESTION_BODY_MAX_BYTES = 2 * 1024 * 1024;

/** Most bytes an undo may take; it carries the texts of every change the accept made. */
const UNDO_BODY_MAX_BYTES = 32 * 1024 * 1024;

const UUID = { type: 'string', format: 'uuid' } as const;
const PROJECT_PARAMETERS = { type: 'object', required: ['projectId'], properties: { projectId: UUID } } as const;
const SUGGESTION_PARAMETERS = {
  type: 'object',
  required: ['projectId', 'suggestionId'],
  properties: { projectId: UUID, suggestionId: UUID },
} as const;

/**
 * Maps a queue item to the entry the review panel renders.
 *
 * @param item - A suggestion or a pending action with the names a person reads it by.
 * @returns The wire entry.
 */
function entryOf(item: ReviewQueueItem): ReviewQueueEntryDto {
  if (item.kind === 'suggestion') return { kind: 'suggestion', suggestion: toSuggestionDto(item) };
  const { action } = item;
  return {
    kind: 'pending-action',
    pendingAction: {
      id: action.id.value,
      projectId: action.projectId.value,
      kind: action.kind,
      state: action.state,
      summary: action.effects[0] ?? '',
      effects: [...action.effects],
      grantId: action.grantId.value,
      agent: { displayName: item.agentName, kind: 'agent' },
      actsFor: item.userName,
      askedBy: item.requestedByName,
      mayApprove: item.mayApprove,
      mayReject: item.mayReject,
      decidedBy: null,
      failureReason: action.failureReason,
      createdAt: action.createdAt.toISOString(),
      expiresAt: action.expiresAt.toISOString(),
      image: item.image === null ? null : { mediaType: item.image.mediaType, replacedFileId: item.image.replacedFileId?.value ?? null },
    },
  };
}

/**
 * Registers the review queue routes: what waits for a person's decision in a project (suggestions and
 * agents' pending actions), paged and filtered by agent and file, and
 * its count for the review panel and the project header. Every member reads them. Each open page asks for
 * the count again on every change, so the count has a rate limit of its own.
 *
 * @param app - The verified-session scope the routes join.
 */
export async function reviewQueueRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { projectId: string }; Querystring: { agent?: string; file?: string; cursor?: string; limit?: number } }>(
    '/projects/:projectId/review-queue',
    {
      schema: {
        params: PROJECT_PARAMETERS,
        querystring: {
          type: 'object',
          properties: { agent: UUID, file: UUID, cursor: { type: 'string', pattern: CURSOR }, limit: { type: 'integer', minimum: 1, maximum: PAGE_MAX } },
        },
      },
    },
    async (request, reply) => {
      const { agent, file, cursor, limit } = request.query;
      const result = await request.server.agent.getReviewQueue.execute({
        actorId: UserId.create(getAuthenticatedUserId(request)),
        projectId: ProjectId.create(request.params.projectId),
        grantId: agent === undefined ? null : AgentGrantId.create(agent),
        fileNodeId: file === undefined ? null : FileNodeId.create(file),
        after: cursor ?? null,
        limit: limit ?? PAGE_DEFAULT,
      });
      if (!result.success) return sendPolicyFailure(reply, result.error);
      const body: ReviewQueuePageDto = {
        entries: result.value.items.map((item) => entryOf(item)),
        total: result.value.total,
        nextCursor: result.value.next,
      };
      return reply.header('cache-control', 'no-store').send(body);
    },
  );

  app.get<{ Params: { projectId: string } }>(
    '/projects/:projectId/review-queue/count',
    { schema: { params: PROJECT_PARAMETERS }, config: { rateLimit: routeRateLimit(app.config.agent.browser.reviewQueueCount) } },
    async (request, reply) => {
      const result = await request.server.agent.countReviewQueue.execute({
        actorId: UserId.create(getAuthenticatedUserId(request)),
        projectId: ProjectId.create(request.params.projectId),
      });
      if (!result.success) return sendPolicyFailure(reply, result.error);
      const body: ReviewQueueCountDto = { ...result.value };
      return reply.header('cache-control', 'no-store').send(body);
    },
  );
}

/** Answers a body that is not acceptable. */
function sendInvalid(reply: FastifyReply, message: string): FastifyReply {
  return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message } });
}

/**
 * Sends why a suggestion could not be made or decided.
 *
 * @param reply - Reply of the browser's request.
 * @param error - What the use case returned.
 * @returns The sent reply.
 */
function sendSuggestionFailure(reply: FastifyReply, error: DomainError): FastifyReply {
  if (error instanceof PermissionDeniedError) return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Permission denied' } });
  if (error instanceof FileNodeNotFoundError) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'File not found' } });
  if (error instanceof GitOperationInProgressError) return sendGitOperationInProgressError(reply);
  if (error instanceof ValidationError || error instanceof AnchorInvalidError) return sendInvalid(reply, 'The suggestion is not valid');
  return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'The suggestion could not be saved' } });
}

/** Reads the listed suggestions, or null when an id is not one of ours. */
function versionsOf(items: readonly { id: string; updatedAt: string }[]): SuggestionVersion[] | null {
  if (!items.every(({ id }) => UUID_V4.test(id))) return null;
  return items.map(({ id, updatedAt }) => ({ id: ReviewCommentId.create(id), updatedAt: new Date(updatedAt) }));
}

/** Maps the suggestions a decision left alone. */
function skippedDto(skipped: readonly SkippedSuggestion[]): SkippedSuggestionDto[] {
  return skipped.map(({ id, reason }) => ({ id: id.value, reason }));
}

function bytesOf(base64: string): Uint8Array {
  return new Uint8Array(Buffer.from(base64, 'base64'));
}

/**
 * Registers what editors and owners do with suggestions: make one, accept, undo a fresh accept, and
 * reject; and, for every member, the new image a binary suggestion brings. Authorization is the use cases'. Accept and undo change files, so both wait for git inside
 * their use case; each route has its own rate limit.
 *
 * @param app - The verified-session scope the routes join.
 */
export async function suggestionRoutes(app: FastifyInstance): Promise<void> {
  const limits = app.config.agent.browser;
  const schema = { params: PROJECT_PARAMETERS, body: { type: 'object' } } as const;

  app.post<{ Params: { projectId: string }; Body: unknown }>(
    '/projects/:projectId/suggestions',
    { schema, bodyLimit: SUGGESTION_BODY_MAX_BYTES, config: { rateLimit: routeRateLimit(limits.suggestionCreate) } },
    async (request, reply): Promise<{ id: string } | FastifyReply> => {
      const parsed = createSuggestionSchema.safeParse(request.body);
      if (!parsed.success || !UUID_V4.test(parsed.data.fileId)) return sendInvalid(reply, 'The suggestion is not valid');
      const { fileId, anchor, text, rationale } = parsed.data;
      const result = await request.server.agent.createSuggestion.execute({
        actorId: UserId.create(getAuthenticatedUserId(request)),
        projectId: ProjectId.create(request.params.projectId),
        fileNodeId: FileNodeId.create(fileId),
        anchor: {
          relPos: bytesOf(anchor.relPos),
          quote: anchor.quote,
          lineHint: anchor.lineHint ?? null,
          sectionId: anchor.sectionId ?? null,
        },
        text,
        rationale: rationale ?? '',
        context: requestContextFrom(request),
      });
      if (!result.success) return sendSuggestionFailure(reply, result.error);
      reply.status(201);
      return { id: result.value.id.value };
    },
  );

  // No limit of its own, as for a waiting action's image: a member's reads of the review list it is on.
  app.get<{ Params: { projectId: string; suggestionId: string } }>(
    '/projects/:projectId/suggestions/:suggestionId/image',
    { schema: { params: SUGGESTION_PARAMETERS } },
    async (request, reply) => {
      const notFound = { error: { code: 'NOT_FOUND', message: 'Image not found' } };
      if (!UUID_V4.test(request.params.suggestionId)) return reply.status(404).send(notFound);
      const result = await request.server.agent.readSuggestionImage.execute({
        actorId: UserId.create(getAuthenticatedUserId(request)),
        projectId: ProjectId.create(request.params.projectId),
        suggestionId: ReviewCommentId.create(request.params.suggestionId),
      });
      if (!result.success) {
        if (result.error instanceof PermissionDeniedError) return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Permission denied' } });
        if (result.error instanceof ProjectNotFoundError) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Project not found' } });
        return reply.status(404).send(notFound);
      }
      const { mediaType, bytes, filename } = result.value;
      reply
        .header('Content-Type', mediaType)
        .header('Content-Disposition', buildAttachmentDisposition(filename, sanitizeContentDispositionFilename(filename) || 'image'))
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'no-store');
      // Never changed or drawn here: an SVG is sandboxed, so opened on its own it runs no script and loads nothing.
      if (mediaTypeEssence(mediaType) === 'image/svg+xml') reply.header('Content-Security-Policy', SVG_SANDBOX_POLICY);
      return reply.send(bytes);
    },
  );

  app.post<{ Params: { projectId: string }; Body: unknown }>(
    '/projects/:projectId/suggestions/accept',
    { schema, config: { rateLimit: routeRateLimit(limits.suggestionAccept) } },
    async (request, reply): Promise<AcceptSuggestionsResultDto | FastifyReply> => {
      const parsed = decideSuggestionsSchema.safeParse(request.body);
      const items = parsed.success ? versionsOf(parsed.data.items) : null;
      if (items === null) return sendInvalid(reply, 'The list of suggestions is not valid');
      const result = await request.server.agent.acceptSuggestions.execute({
        actorId: UserId.create(getAuthenticatedUserId(request)),
        projectId: ProjectId.create(request.params.projectId),
        items,
        context: requestContextFrom(request),
      });
      if (!result.success) return sendSuggestionFailure(reply, result.error);
      const { accepted, acceptedFiles, outdated, skipped } = result.value;
      return {
        accepted: accepted.map(({ id, fileNodeId, range, text, replaced }) => ({
          id: id.value,
          fileId: fileNodeId.value,
          range: Buffer.from(range).toString('base64'),
          text,
          replaced,
        })),
        acceptedFiles: acceptedFiles.map(({ id, fileNodeId, path }) => ({ id: id.value, fileId: fileNodeId.value, path })),
        outdated: outdated.map(({ id, current }) => ({ id: id.value, current })),
        skipped: skippedDto(skipped),
      };
    },
  );

  app.post<{ Params: { projectId: string }; Body: unknown }>(
    '/projects/:projectId/suggestions/undo-accept',
    { schema, bodyLimit: UNDO_BODY_MAX_BYTES, config: { rateLimit: routeRateLimit(limits.suggestionUndoAccept) } },
    async (request, reply): Promise<UndoAcceptSuggestionsResultDto | FastifyReply> => {
      const parsed = undoAcceptSuggestionsSchema.safeParse(request.body);
      if (!parsed.success || !parsed.data.changes.every(({ fileId }) => UUID_V4.test(fileId))) {
        return sendInvalid(reply, 'The changes to take back are not valid');
      }
      const result = await request.server.agent.undoAcceptedChanges.execute({
        actorId: UserId.create(getAuthenticatedUserId(request)),
        projectId: ProjectId.create(request.params.projectId),
        changes: parsed.data.changes.map(({ fileId, range, expected, replacement }) => ({
          fileNodeId: FileNodeId.create(fileId),
          range: bytesOf(range),
          expected,
          replacement,
        })),
        context: requestContextFrom(request),
      });
      if (!result.success) return sendSuggestionFailure(reply, result.error);
      return { undone: result.value.undone, left: result.value.left.map(({ index, reason }) => ({ index, reason })) };
    },
  );

  app.post<{ Params: { projectId: string }; Body: unknown }>(
    '/projects/:projectId/suggestions/reject',
    { schema, config: { rateLimit: routeRateLimit(limits.suggestionReject) } },
    async (request, reply): Promise<RejectSuggestionsResultDto | FastifyReply> => {
      const parsed = rejectSuggestionsSchema.safeParse(request.body);
      const items = parsed.success ? versionsOf(parsed.data.items) : null;
      if (!parsed.success || items === null) return sendInvalid(reply, 'The list of suggestions is not valid');
      const result = await request.server.agent.rejectSuggestions.execute({
        actorId: UserId.create(getAuthenticatedUserId(request)),
        projectId: ProjectId.create(request.params.projectId),
        items,
        reason: parsed.data.reason ?? null,
        context: requestContextFrom(request),
      });
      if (!result.success) return sendSuggestionFailure(reply, result.error);
      return { rejected: result.value.rejected.map(({ value }) => value), skipped: skippedDto(result.value.skipped) };
    },
  );
}
