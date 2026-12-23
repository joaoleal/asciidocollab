import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  AgentClientId,
  AgentPolicyNeedsGitError,
  PermissionDeniedError,
  ProjectId,
  ProjectNotFoundError,
  UserId,
  ValidationError,
} from '@asciidocollab/domain';
import type { DomainError, ProjectAgentPolicyChange, ProjectAgentPolicyView } from '@asciidocollab/domain';
import { updateProjectAgentPolicySchema } from '@asciidocollab/shared';
import type { ConnectableAgentDto, ProjectAgentPolicyDto, UpdateProjectAgentPolicyInput } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../plugins/require-auth';
import { requestContextFrom } from '../../lib/request-context';
import { UUID_V4 } from '../../lib/uuid-v4';
import { routeRateLimit } from '../oauth/oauth-http';

const projectParameters = {
  type: 'object',
  required: ['projectId'],
  properties: { projectId: { type: 'string', format: 'uuid' } },
} as const;

/**
 * Maps a policy view to the shape the section and the header read.
 *
 * @param view - The stored or default policy with the git link.
 * @returns The wire shape, client ids as strings.
 */
export function policyDto(view: ProjectAgentPolicyView): ProjectAgentPolicyDto {
  const { policy } = view;
  return {
    mode: policy.mode,
    allowDirectEdits: policy.allowDirectEdits,
    allowNewFiles: policy.allowNewFiles,
    allowGitCommits: policy.allowGitCommits,
    allowPushRequests: policy.allowPushRequests,
    deleteMove: policy.deleteMove,
    deletionThresholdPercent: policy.deletionThresholdPercent,
    deletionThresholdChars: policy.deletionThresholdChars,
    allowedClientIds: policy.allowedClientIds === null ? null : policy.allowedClientIds.map((id) => id.value),
    gitConnected: view.gitConnected,
    updatedAt: policy.updatedAt === null ? null : policy.updatedAt.toISOString(),
  };
}

/**
 * Sends a policy failure in the browser error shape.
 *
 * @param reply - Fastify reply the refusal is sent on.
 * @param error - What the use case returned.
 * @returns The sent reply.
 */
export function sendPolicyFailure(reply: FastifyReply, error: DomainError): FastifyReply {
  if (error instanceof ProjectNotFoundError) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Project not found' } });
  if (error instanceof PermissionDeniedError) return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Permission denied' } });
  if (error instanceof AgentPolicyNeedsGitError) {
    return reply.status(409).send({ error: { code: 'git_repository_required', message: error.message } });
  }
  return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'The agent policy could not be changed' } });
}

/**
 * Turns the parsed body into the domain's change, or null when an allowed client id is not one.
 *
 * @param input - The owner's choices as the schema accepted them.
 * @returns The change, or null for a malformed client id.
 */
function toChange(input: UpdateProjectAgentPolicyInput): ProjectAgentPolicyChange | null {
  const { allowedClientIds, ...switches } = input;
  if (allowedClientIds === undefined) return switches;
  if (allowedClientIds === null) return { ...switches, allowedClientIds: null };
  if (!allowedClientIds.every((id) => UUID_V4.test(id))) return null;
  return { ...switches, allowedClientIds: allowedClientIds.map((id) => AgentClientId.create(id)) };
}

/**
 * Registers a project's agent policy routes: every member reads it (the header shows it to all), and
 * an owner changes it and lists the agents to choose from, from this browser session. Authorization is the use cases'.
 *
 * @param app - The verified-session scope the routes join.
 */
export async function projectAgentPolicyRoutes(app: FastifyInstance): Promise<void> {
  const limits = app.config.agent.browser;

  app.get<{ Params: { projectId: string } }>(
    '/projects/:projectId/agent-policy',
    { schema: { params: projectParameters } },
    async (request, reply) => {
      const result = await request.server.agent.getAgentPolicy.execute(
        UserId.create(getAuthenticatedUserId(request)),
        ProjectId.create(request.params.projectId),
      );
      if (!result.success) return sendPolicyFailure(reply, result.error);
      return reply.header('cache-control', 'no-store').send(policyDto(result.value));
    },
  );

  app.get<{ Params: { projectId: string } }>(
    '/projects/:projectId/agent-policy/clients',
    { schema: { params: projectParameters } },
    async (request, reply) => {
      const result = await request.server.agent.listConnectableAgents.execute(
        UserId.create(getAuthenticatedUserId(request)),
        ProjectId.create(request.params.projectId),
      );
      if (!result.success) return sendPolicyFailure(reply, result.error);
      const clients: ConnectableAgentDto[] = result.value.map(({ id, name }) => ({ id: id.value, name }));
      return reply.header('cache-control', 'no-store').send({ clients });
    },
  );

  app.put<{ Params: { projectId: string }; Body: unknown }>(
    '/projects/:projectId/agent-policy',
    {
      schema: { params: projectParameters, body: { type: 'object' } },
      config: { rateLimit: routeRateLimit(limits.policyUpdate) },
    },
    async (request, reply) => {
      const parsed = updateProjectAgentPolicySchema.safeParse(request.body);
      const change = parsed.success ? toChange(parsed.data) : null;
      if (change === null) {
        return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: 'The policy change is not valid' } });
      }
      try {
        const result = await request.server.agent.updateAgentPolicy.execute({
          actorId: UserId.create(getAuthenticatedUserId(request)),
          projectId: ProjectId.create(request.params.projectId),
          change,
          context: requestContextFrom(request),
        });
        if (!result.success) return sendPolicyFailure(reply, result.error);
        return policyDto(result.value);
      } catch (error) {
        if (error instanceof ValidationError) {
          return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: error.message } });
        }
        throw error;
      }
    },
  );
}
