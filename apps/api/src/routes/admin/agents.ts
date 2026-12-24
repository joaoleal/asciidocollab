import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  AgentClientChangedError,
  AgentClientId,
  AgentClientNotFoundError,
  AgentOAuthError,
  AgentStateTransitionError,
  ClientPageRefusedError,
  PermissionDeniedError,
  UserId,
  ValidationError,
} from '@asciidocollab/domain';
import type { AgentClient, AgentClientAction, AgentClientListItem, DomainError, InstanceAgentSettingsView, Result } from '@asciidocollab/domain';
import { AGENT_CLIENT_GRANT_TYPES, AGENT_CLIENT_STATES, isAgentClientState } from '@asciidocollab/primitives';
import { CLIENT_PAGE_REFUSED_CODE, updateInstanceAgentSettingsSchema } from '@asciidocollab/shared';
import type { AgentClientDto, AgentClientPageDto, InstanceAgentSettingsDto } from '@asciidocollab/shared';
import { requireAuth, getAuthenticatedUserId } from '../../plugins/require-auth';
import { requireAdmin } from '../../plugins/require-admin';
import { PAGE_CURSOR } from '../../lib/page-cursor';
import { requestContextFrom } from '../../lib/request-context';
import { routeRateLimit } from '../oauth/oauth-http';
import '../../types/session';

/**
 * Shapes a client for the administration page; the secret hash never leaves the server.
 *
 * @param item - The client with its live grant count and who asked for it.
 * @returns The wire shape.
 */
function clientDto({ client, grantCount, requestedBy }: AgentClientListItem): AgentClientDto {
  return {
    id: client.id.value,
    clientId: client.clientId,
    name: client.name,
    state: client.state,
    createdVia: client.createdVia,
    identity: client.identity,
    idPageHost: client.idPage?.host ?? null,
    redirectUris: [...client.redirectUris],
    reviewedAt: client.reviewedAt?.toISOString() ?? null,
    changedSinceReview: client.changedSinceReview,
    requestedBy: requestedBy === null ? null : { id: requestedBy.id.value, displayName: requestedBy.displayName },
    grantCount,
    createdAt: client.createdAt.toISOString(),
    updatedAt: client.updatedAt.toISOString(),
  };
}

/** The refusal sent to anyone but an instance administrator. */
const NOT_ADMIN = { error: { code: 'FORBIDDEN', message: 'Administrator access required' } } as const;

/**
 * Answers a client administration error.
 *
 * @param reply - Fastify reply the answer is sent on.
 * @param error - The use case's error.
 * @returns The sent reply.
 */
function sendClientError(reply: FastifyReply, error: DomainError): FastifyReply {
  if (error instanceof PermissionDeniedError) return reply.status(403).send(NOT_ADMIN);
  if (error instanceof AgentClientNotFoundError) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: error.message } });
  if (error instanceof AgentClientChangedError) return reply.status(409).send({ error: { code: 'CLIENT_CHANGED', message: error.message } });
  if (error instanceof AgentStateTransitionError) return reply.status(409).send({ error: { code: 'INVALID_STATE', message: error.message } });
  if (error instanceof ClientPageRefusedError) return reply.status(422).send({ error: { code: CLIENT_PAGE_REFUSED_CODE, message: error.message } });
  if (error instanceof AgentOAuthError) return reply.status(400).send({ error: { code: 'INVALID_CLIENT_METADATA', message: error.description } });
  return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: error.message } });
}

/**
 * Reads what the list shows of one client.
 *
 * @param request - The administrator's request.
 * @param client - The client an action stored.
 * @returns The client with its live grant count and requester, or the refusal for anyone but an administrator.
 */
function describeClient(request: FastifyRequest, client: AgentClient): Promise<Result<AgentClientListItem, DomainError>> {
  return request.server.agent.listClients.describe(UserId.create(getAuthenticatedUserId(request)), client, requestContextFrom(request));
}

/**
 * Answers an action on one client with the client as the list now shows it.
 *
 * @param request - The administrator's request.
 * @param reply - Fastify reply the answer is sent on.
 * @param result - What the use case answered.
 * @returns The sent reply.
 */
async function sendChanged(request: FastifyRequest, reply: FastifyReply, result: Result<AgentClient, DomainError>): Promise<FastifyReply> {
  if (!result.success) return sendClientError(reply, result.error);
  const described = await describeClient(request, result.value);
  return described.success ? reply.send({ client: clientDto(described.value) }) : sendClientError(reply, described.error);
}

/**
 * Builds the command of an action on one client from its route.
 *
 * @param request - Administrator request naming the client in its `id` path parameter.
 * @returns The acting administrator, the client and the request's audit context.
 */
function clientAction(request: FastifyRequest<{ Params: { id: string } }>): AgentClientAction {
  return {
    actorId: UserId.create(getAuthenticatedUserId(request)),
    agentClientId: AgentClientId.create(request.params.id),
    context: requestContextFrom(request),
  };
}

const idParameters = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', format: 'uuid' } },
} as const;

/** Body of an action on exactly the version of a client the administrator was shown. */
const shownVersion = {
  type: 'object',
  required: ['updatedAt'],
  additionalProperties: false,
  properties: { updatedAt: { type: 'string', format: 'date-time' } },
} as const;

/**
 * Copies the settings view into the wire shape.
 *
 * @param view - The mode, self-registration switch and limits the use case returned.
 * @returns The body the administration page reads.
 */
function settingsDto(view: InstanceAgentSettingsView): InstanceAgentSettingsDto {
  return { mode: view.mode, clientSelfRegistration: view.clientSelfRegistration, defaults: { ...view.defaults } };
}

/**
 * Registers the instance administrators' agent routes: the instance settings (mode, client
 * self-registration, default limits), and the clients' list, register, review, approve, suspend, reinstate and
 * remove. Approval and reinstatement carry the `updatedAt` the administrator was shown and removal the grant count too, and
 * each is refused when what was shown changed. A review reads the program's ID page.
 *
 * @param app - The Fastify instance.
 */
export async function adminAgentsRoute(app: FastifyInstance): Promise<void> {
  const limits = app.config.agent.browser;
  const preHandler = [requireAuth, requireAdmin];

  app.get('/admin/agents/settings', { preHandler }, async (request, reply) => {
    const result = await request.server.agent.getInstanceSettings.execute(
      UserId.create(getAuthenticatedUserId(request)),
      requestContextFrom(request),
    );
    if (!result.success) return reply.status(403).send(NOT_ADMIN);
    return reply.header('cache-control', 'no-store').send(settingsDto(result.value));
  });

  app.patch<{ Body: unknown }>(
    '/admin/agents/settings',
    { preHandler, schema: { body: { type: 'object' } }, config: { rateLimit: routeRateLimit(limits.adminSettings) } },
    async (request, reply) => {
      const parsed = updateInstanceAgentSettingsSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: 'The settings change is not valid' } });
      }
      try {
        const result = await request.server.agent.updateInstanceSettings.execute(
          UserId.create(getAuthenticatedUserId(request)),
          parsed.data,
          requestContextFrom(request),
        );
        if (!result.success) return reply.status(403).send(NOT_ADMIN);
        return settingsDto(result.value);
      } catch (error) {
        if (error instanceof ValidationError) {
          return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: error.message } });
        }
        throw error;
      }
    },
  );

  app.get<{ Querystring: { q?: string; state?: string; cursor?: string; limit?: number } }>(
    '/admin/agents/clients',
    {
      preHandler,
      schema: {
        querystring: {
          type: 'object',
          properties: {
            q: { type: 'string', maxLength: 200 },
            state: { type: 'string', enum: [...AGENT_CLIENT_STATES] },
            cursor: PAGE_CURSOR,
            limit: { type: 'integer', minimum: 1, maximum: 100 },
          },
        },
      },
    },
    async (request, reply) => {
      const { q, state, cursor, limit } = request.query;
      const wanted = {
        ...(q === undefined ? {} : { q }),
        ...(state !== undefined && isAgentClientState(state) ? { state } : {}),
        ...(cursor === undefined ? {} : { cursor }),
        ...(limit === undefined ? {} : { limit }),
      };
      const listed = await request.server.agent.listClients.execute(UserId.create(getAuthenticatedUserId(request)), wanted, requestContextFrom(request));
      if (!listed.success) return sendClientError(reply, listed.error);
      const page = listed.value;
      const body: AgentClientPageDto = { data: page.items.map((item) => clientDto(item)), total: page.total, nextCursor: page.nextCursor };
      return reply.header('cache-control', 'no-store').send(body);
    },
  );

  app.post<{ Body: { name: string; redirectUris: string[]; confidential: boolean } }>(
    '/admin/agents/clients',
    {
      preHandler,
      schema: {
        body: {
          type: 'object',
          required: ['name', 'redirectUris', 'confidential'],
          additionalProperties: false,
          properties: {
            name: { type: 'string', maxLength: 200 },
            redirectUris: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 2048 } },
            confidential: { type: 'boolean' },
          },
        },
      },
      config: { rateLimit: routeRateLimit(limits.adminClientRegister) },
    },
    async (request, reply) => {
      const result = await request.server.agent.registerClient.execute({
        actorId: UserId.create(getAuthenticatedUserId(request)),
        via: 'ADMIN',
        ...request.body,
        grantTypes: [...AGENT_CLIENT_GRANT_TYPES],
        context: requestContextFrom(request),
      });
      if (!result.success) return sendClientError(reply, result.error);
      const described = await describeClient(request, result.value.client);
      if (!described.success) return sendClientError(reply, described.error);
      return reply
        .status(201)
        .header('cache-control', 'no-store')
        .send({ client: clientDto(described.value), clientSecret: result.value.clientSecret });
    },
  );

  app.post<{ Params: { id: string } }>(
    '/admin/agents/clients/:id/review',
    { preHandler, schema: { params: idParameters }, config: { rateLimit: routeRateLimit(limits.adminClientReview) } },
    async (request, reply) => sendChanged(request, reply, await request.server.agent.reviewClient.execute(clientAction(request))),
  );

  app.post<{ Params: { id: string }; Body: { updatedAt: string } }>(
    '/admin/agents/clients/:id/approve',
    {
      preHandler,
      schema: { params: idParameters, body: shownVersion },
      config: { rateLimit: routeRateLimit(limits.adminClientApprove) },
    },
    async (request, reply) => {
      const command = { ...clientAction(request), updatedAt: new Date(request.body.updatedAt) };
      return sendChanged(request, reply, await request.server.agent.approveClient.execute(command));
    },
  );

  app.post<{ Params: { id: string } }>(
    '/admin/agents/clients/:id/suspend',
    { preHandler, schema: { params: idParameters }, config: { rateLimit: routeRateLimit(limits.adminClientSuspend) } },
    async (request, reply) => sendChanged(request, reply, await request.server.agent.suspendClient.execute(clientAction(request))),
  );

  app.post<{ Params: { id: string }; Body: { updatedAt: string } }>(
    '/admin/agents/clients/:id/reinstate',
    {
      preHandler,
      schema: { params: idParameters, body: shownVersion },
      config: { rateLimit: routeRateLimit(limits.adminClientReinstate) },
    },
    async (request, reply) => {
      const command = { ...clientAction(request), updatedAt: new Date(request.body.updatedAt) };
      return sendChanged(request, reply, await request.server.agent.reinstateClient.execute(command));
    },
  );

  app.post<{ Params: { id: string }; Body: { updatedAt: string; grantCount: number } }>(
    '/admin/agents/clients/:id/remove',
    {
      preHandler,
      schema: {
        params: idParameters,
        body: {
          type: 'object',
          required: ['updatedAt', 'grantCount'],
          additionalProperties: false,
          properties: { updatedAt: { type: 'string', format: 'date-time' }, grantCount: { type: 'integer', minimum: 0 } },
        },
      },
      config: { rateLimit: routeRateLimit(limits.adminClientRemove) },
    },
    async (request, reply) => {
      const result = await request.server.agent.removeClient.execute({
        ...clientAction(request),
        updatedAt: new Date(request.body.updatedAt),
        grantCount: request.body.grantCount,
      });
      return sendChanged(request, reply, result);
    },
  );
}
