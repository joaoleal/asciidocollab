import type { FastifyInstance, FastifyReply } from 'fastify';
import { AnchorsChangedError, FileNodeId, ProjectId, ReviewCommentId, ValidationError } from '@asciidocollab/domain';
import type { DomainError, EditAnchor, ProposedChange, ReviewComment } from '@asciidocollab/domain';
import {
  agentProposalSchema,
  agentReviewBodySchemas,
  proposedSuggestionSchema,
  untrustedText,
  withdrawSuggestionsSchema,
} from '@asciidocollab/shared';
import type {
  AgentProposalInput,
  AgentProposalResultDto,
  StoredSuggestionDto,
  TextAnchorInput,
  WithdrawSuggestionsResultDto,
} from '@asciidocollab/shared';
import { PROBLEM_RESPONSES, UNTRUSTED_TEXT_SCHEMA, UUID, agentReadRequest, markUntrusted, problemResponse, sendAgentError } from './agent-http';

/** Most bytes a proposal or a replacement may take; the instance's quotas limit how many suggestions fit. */
const PROPOSAL_BODY_MAX_BYTES = 3 * 1024 * 1024;

/** The operations on a text file; the ones about whole files are not offered yet. */
const TEXT_OPERATIONS = { REPLACE: 'REPLACE', INSERT: 'INSERT', DELETE: 'DELETE' } as const;

/** A UUID v4, the only form an id takes here. */
const UUID_V4 = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

const PROJECT_PARAMS = { type: 'object', required: ['projectId'], properties: { projectId: UUID } } as const;

const STORED_SUGGESTION_SCHEMA = {
  type: 'object',
  required: ['id', 'op', 'line', 'expected', 'updatedAt'],
  properties: {
    id: UUID,
    op: { type: 'string', enum: Object.values(TEXT_OPERATIONS) },
    line: { type: ['integer', 'null'], description: 'The first line it changes, 1-based.' },
    expected: UNTRUSTED_TEXT_SCHEMA,
    updatedAt: { type: 'string', format: 'date-time' },
  },
} as const;

const CONFLICT = problemResponse('`edit_conflict`: `conflicts` names each change whose text is another by now, with that text; nothing was stored.');
const UNAVAILABLE = problemResponse('The live document cannot be read right now; retry shortly.');
const INVALID = problemResponse('The body is not acceptable.');

/** Maps an anchor from the wire. */
function toAnchor(anchor: TextAnchorInput): EditAnchor {
  if ('lines' in anchor) return { kind: 'lines', from: anchor.lines[0], to: anchor.lines[1] };
  if ('section' in anchor) return { kind: 'section', id: anchor.section };
  return { kind: 'occurrence', text: anchor.occurrence.text, n: anchor.occurrence.n };
}

/** Maps one proposed suggestion, or null when it is about a whole or a binary file, or names no valid id. */
function toChange(suggestion: AgentProposalInput['suggestions'][number]): ProposedChange | null {
  const { fileId, anchor, expected, op, text, stagedAssetId, rationale } = suggestion;
  if (op !== 'REPLACE' && op !== 'INSERT' && op !== 'DELETE') return null;
  if (stagedAssetId !== undefined || !UUID_V4.test(fileId)) return null;
  return {
    fileNodeId: FileNodeId.create(fileId),
    anchor: toAnchor(anchor),
    expected,
    operation: TEXT_OPERATIONS[op],
    text: text ?? null,
    rationale: rationale ?? null,
  };
}

/** Maps a stored suggestion to what its agent is told. */
function storedDto(item: ReviewComment): StoredSuggestionDto {
  const operation = item.suggestion?.operation;
  if (operation === undefined) throw new Error(`Review item ${item.id.value} is not a suggestion`);
  return {
    id: item.id.value,
    op: operation,
    line: item.anchor?.lineHint ?? null,
    expected: untrustedText(item.anchor?.quote?.exact ?? ''),
    updatedAt: item.updatedAt.toISOString(),
  };
}

/** Sends an error; an answer with the text now in a file says that text is data. */
function sendReviewFailure(reply: FastifyReply, error: DomainError): FastifyReply {
  if (error instanceof AnchorsChangedError) markUntrusted(reply);
  return sendAgentError(reply, error);
}

/**
 * An agent's proposals: sending one, correcting an outdated suggestion and taking its own back. There is
 * no way for an agent to accept or reject anything.
 *
 * @param app - The agent scope the routes join.
 */
export async function agentReviewRoutes(app: FastifyInstance): Promise<void> {
  const bodies = agentReviewBodySchemas();

  app.post<{ Params: { projectId: string }; Body: unknown }>(
    '/projects/:projectId/proposals',
    {
      bodyLimit: PROPOSAL_BODY_MAX_BYTES,
      config: { agentFamily: 'write', agentBody: bodies.proposal },
      schema: {
        summary: 'Propose changes for people to accept or reject',
        description:
          'Every anchor and expected text is checked against the live documents first, and nothing is stored unless all fit. ' +
          'A change that touches separate regions becomes one suggestion for each. An insertion names existing text, given ' +
          'as `expected`, and goes right behind it. Only `REPLACE`, `INSERT` and `DELETE` are accepted.',
        params: PROJECT_PARAMS,
        body: { type: 'object' },
        response: {
          201: {
            type: 'object',
            required: ['proposalId', 'suggestions'],
            properties: { proposalId: UUID, suggestions: { type: 'array', items: STORED_SUGGESTION_SCHEMA } },
          },
          ...PROBLEM_RESPONSES,
          400: INVALID,
          409: CONFLICT,
          503: UNAVAILABLE,
        },
      },
    },
    async (request, reply): Promise<AgentProposalResultDto | FastifyReply> => {
      const parsed = agentProposalSchema.safeParse(request.body);
      const thread = parsed.success ? parsed.data.answersThreadId : undefined;
      const changes = parsed.success ? parsed.data.suggestions.map((suggestion) => toChange(suggestion)) : [];
      const valid = changes.filter((change) => change !== null);
      if (!parsed.success || valid.length < changes.length || (thread !== undefined && !UUID_V4.test(thread))) {
        return sendAgentError(reply, new ValidationError('The proposal is not valid'));
      }
      const result = await request.server.agent.createProposal.execute(agentReadRequest(request), {
        projectId: ProjectId.create(request.params.projectId),
        title: parsed.data.title,
        rationale: parsed.data.rationale,
        answersThreadId: thread === undefined ? null : ReviewCommentId.create(thread),
        changes: valid,
      });
      if (!result.success) return sendReviewFailure(reply, result.error);
      markUntrusted(reply).status(201);
      return { proposalId: result.value.proposal.id.value, suggestions: result.value.suggestions.map((item) => storedDto(item)) };
    },
  );

  app.post<{ Params: { projectId: string; suggestionId: string }; Body: unknown }>(
    '/projects/:projectId/suggestions/:suggestionId/replace',
    {
      bodyLimit: PROPOSAL_BODY_MAX_BYTES,
      config: { agentFamily: 'write', agentBody: bodies.replacement },
      schema: {
        summary: 'Put a corrected change in place of one of your outdated suggestions',
        description: 'The corrected suggestions join the same proposal. Without a rationale they keep the old one.',
        params: { type: 'object', required: ['projectId', 'suggestionId'], properties: { projectId: UUID, suggestionId: UUID } },
        body: { type: 'object' },
        response: {
          201: {
            type: 'object',
            required: ['suggestions'],
            properties: { suggestions: { type: 'array', items: STORED_SUGGESTION_SCHEMA } },
          },
          ...PROBLEM_RESPONSES,
          400: INVALID,
          409: problemResponse('`edit_conflict` when the text is another by now, or `state_conflict` when the suggestion is not outdated.'),
          503: UNAVAILABLE,
        },
      },
    },
    async (request, reply): Promise<{ suggestions: StoredSuggestionDto[] } | FastifyReply> => {
      const parsed = proposedSuggestionSchema.safeParse(request.body);
      const change = parsed.success ? toChange(parsed.data) : null;
      if (change === null) return sendAgentError(reply, new ValidationError('The replacement is not valid'));
      const result = await request.server.agent.replaceSuggestion.execute(agentReadRequest(request), {
        projectId: ProjectId.create(request.params.projectId),
        suggestionId: ReviewCommentId.create(request.params.suggestionId),
        change,
      });
      if (!result.success) return sendReviewFailure(reply, result.error);
      markUntrusted(reply).status(201);
      return { suggestions: result.value.map((item) => storedDto(item)) };
    },
  );

  app.post<{ Params: { projectId: string }; Body: unknown }>(
    '/projects/:projectId/suggestions/withdraw',
    {
      config: { agentFamily: 'write', agentBody: bodies.withdrawal },
      schema: {
        summary: 'Take back undecided suggestions you made',
        params: PROJECT_PARAMS,
        body: { type: 'object' },
        response: {
          200: {
            type: 'object',
            required: ['withdrawn', 'skipped'],
            properties: {
              withdrawn: { type: 'array', items: UUID },
              skipped: { type: 'array', items: UUID, description: 'Decided, being accepted, or not yours.' },
            },
          },
          ...PROBLEM_RESPONSES,
          400: INVALID,
        },
      },
    },
    async (request, reply): Promise<WithdrawSuggestionsResultDto | FastifyReply> => {
      const parsed = withdrawSuggestionsSchema.safeParse(request.body);
      if (!parsed.success || !parsed.data.ids.every((id) => UUID_V4.test(id))) {
        return sendAgentError(reply, new ValidationError('The withdrawal is not valid'));
      }
      const result = await request.server.agent.withdrawSuggestions.execute(agentReadRequest(request), {
        projectId: ProjectId.create(request.params.projectId),
        ids: parsed.data.ids.map((id) => ReviewCommentId.create(id)),
      });
      if (!result.success) return sendAgentError(reply, result.error);
      return { withdrawn: result.value.withdrawn.map(({ value }) => value), skipped: result.value.skipped.map(({ value }) => value) };
    },
  );
}
