import type { FastifyInstance } from 'fastify';
import { UserId } from '@asciidocollab/domain';
import type { ConsentableProject } from '@asciidocollab/domain';
import type { AgentConsentDto } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { PAGE_CURSOR } from '../../../lib/page-cursor';
import { sendBrowserOAuthFailure } from '../../oauth/decision';

/** Longest consent request id accepted; the signed id is far shorter. */
const REQUEST_ID_MAX = 65_536;

/** Default and largest picker page. */
const PAGE_DEFAULT = 50;
const PAGE_MAX = 200;

/** Query of the picker. */
interface PickerQuery {
  requestId: string;
  q?: string;
  policy?: 'allowing' | 'all';
  cursor?: string;
  limit?: number;
}

/**
 * Maps a project a person may give an agent to its wire shape.
 *
 * @param item - The project as the picker lists it.
 * @returns Its id, name, the person's role and what its owner allows.
 */
export function pickerProject(item: ConsentableProject) {
  return { id: item.id.value, name: item.name, role: item.role, policyMode: item.policyMode, unavailable: item.unavailable };
}

/**
 * What the consent page reads before the user decides: the agent and whether its name is proven, where
 * access would be sent, the account it would act for, what it asks for, and the projects the user may choose from.
 *
 * @param app - The verified-session scope the routes join.
 */
export async function agentConsentRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { requestId: string } }>(
    '/auth/me/agent-consent',
    {
      schema: {
        querystring: {
          type: 'object',
          required: ['requestId'],
          properties: { requestId: { type: 'string', minLength: 1, maxLength: REQUEST_ID_MAX } },
        },
      },
    },
    async (request, reply) => {
      const userId = UserId.create(getAuthenticatedUserId(request));
      const described = await request.server.agent.decideConsent.describe(request.query.requestId, userId);
      if (!described.success) return sendBrowserOAuthFailure(reply, described.error);
      const user = await request.server.repos.user.findById(userId);
      const details = described.value;
      const { client, returnsTo } = details;
      const data: AgentConsentDto = {
        agent: { name: client.name, state: client.state, identity: client.identity, idPageHost: client.idPage?.host ?? null },
        returnsTo: { kind: returnsTo.kind, address: returnsTo.address },
        account: { displayName: user?.displayName ?? '', email: user?.email.value ?? '' },
        scopes: [...details.scopes],
        projects: details.projectIds.map((projectId) => projectId.value),
        paths: [...details.pathPatterns],
        latestExpiry: details.latestExpiry.toISOString(),
        audience: details.audience,
      };
      return reply.header('cache-control', 'no-store').send({ data });
    },
  );

  app.get<{ Querystring: PickerQuery }>(
    '/auth/me/agent-consent/projects',
    {
      schema: {
        querystring: {
          type: 'object',
          required: ['requestId'],
          properties: {
            requestId: { type: 'string', minLength: 1, maxLength: REQUEST_ID_MAX },
            q: { type: 'string', maxLength: 200 },
            policy: { type: 'string', enum: ['allowing', 'all'] },
            cursor: PAGE_CURSOR,
            limit: { type: 'integer', minimum: 1, maximum: PAGE_MAX },
          },
        },
      },
    },
    async (request, reply) => {
      const { query } = request;
      const result = await request.server.agent.listConsentableProjects.execute({
        requestId: query.requestId,
        userId: UserId.create(getAuthenticatedUserId(request)),
        query: query.q ?? '',
        policy: query.policy ?? 'allowing',
        after: query.cursor ?? null,
        limit: query.limit ?? PAGE_DEFAULT,
      });
      if (!result.success) return sendBrowserOAuthFailure(reply, result.error);
      return reply.header('cache-control', 'no-store').send({
        data: result.value.items.map((item) => pickerProject(item)),
        total: result.value.total,
        nextCursor: result.value.next,
      });
    },
  );
}
