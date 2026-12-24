import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  AgentRequestRefusedError,
  ProjectId,
  utcDay,
} from '@asciidocollab/domain';
import type { AuthenticatedAgent } from '@asciidocollab/domain';
import type { AgentTokenAudience } from '@asciidocollab/primitives';
import { agentProblemType } from '@asciidocollab/shared';
import type { ProblemDetailsDto } from '@asciidocollab/shared';
import { sendAgentProblem } from './agent-problem-details';
import type { AgentAllowance, AgentRequestIdentity, AgentSizeLimits } from './agent-rate-limit';

declare module 'fastify' {
  interface FastifyRequest {
    /** The authenticated agent, set by the agent authentication hook; absent on every other route. */
    agentAuth?: AuthenticatedAgent;
    /** Set when the credentials were good but the grant, client or instance does not allow the request. */
    agentRefusal?: AgentRequestRefusedError;
  }
}

/** The name of the browser session cookie; an agent request carrying it is refused. */
const SESSION_COOKIE = 'sessionId';

/** `Authorization: Bearer <token>`; the token is base64url, as issued, and the scheme's case does not matter. */
const BEARER_AUTHORIZATION = /^Bearer ([\w-]+)$/i;

/**
 * Builds a Problem Details body for an authentication answer.
 *
 * @param code - The problem code, the last segment of `type`.
 * @param status - 401 or 403.
 * @param detail - What the agent's developer should change.
 * @returns The body.
 */
function problem(code: string, status: number, detail: string): ProblemDetailsDto {
  return { type: agentProblemType(code), title: status === 401 ? 'Unauthorized' : 'Forbidden', status, detail };
}

/**
 * Sends a 401 with the Bearer challenge, naming the error when there is one (RFC 6750 §3).
 *
 * @param reply - Fastify reply the challenge and problem go out on.
 * @param error - `invalid_token`, or null for a missing credential.
 * @param detail - What the agent's developer should change.
 * @returns The sent reply.
 */
function unauthorized(reply: FastifyReply, error: 'invalid_token' | null, detail: string): FastifyReply {
  reply.header('www-authenticate', error === null ? 'Bearer' : `Bearer error="${error}"`);
  return sendAgentProblem(reply, problem(error ?? 'unauthorized', 401, detail));
}

/**
 * Tells whether a request carries the browser session cookie.
 *
 * @param request - Incoming agent request whose `Cookie` header is inspected.
 * @returns True when a `sessionId` cookie is present.
 */
function carriesSessionCookie(request: FastifyRequest): boolean {
  const cookie = request.headers.cookie;
  if (cookie === undefined) return false;
  return cookie.split(';').some((part) => part.trim().startsWith(`${SESSION_COOKIE}=`));
}

/** Which interface a scope serves. */
export interface AgentAuthenticationOptions {
  /** `AGENT_API` for `/agent/v1`, `MCP` for the MCP server. */
  readonly audience: AgentTokenAudience;
}

/**
 * Authenticates every request of an agent scope in an `onRequest` hook, before any body is read: a
 * request carrying the browser session cookie is refused (401 `agent_credentials_required`, so a browser
 * session can never act as an agent) and so is any request with an `Origin` header (403, so no web page
 * can drive the agent interface); then the Bearer token is checked. The scope is closed to everyone but the
 * MCP server before this runs, so these are second barriers.
 *
 * A request that authenticated but is refused (paused grant, unapproved client, agents off) is answered
 * from a `preParsing` hook, still before its body is read. Install the rate limit on the scope first:
 * its hook then runs before that one and counts the refused request too.
 *
 * @param scope - The encapsulated agent scope.
 * @param options - The interface the scope serves.
 */
export function installAgentAuthentication(scope: FastifyInstance, options: AgentAuthenticationOptions): void {
  scope.addHook('onRequest', async (request, reply) => {
    if (carriesSessionCookie(request)) {
      return sendAgentProblem(
        reply,
        problem('agent_credentials_required', 401, 'Agent requests carry an access token, never a browser session.'),
      );
    }
    if (request.headers.origin !== undefined) {
      return sendAgentProblem(reply, problem('browser_origin_refused', 403, 'The agent interface does not serve web pages.'));
    }
    const accessToken = BEARER_AUTHORIZATION.exec(request.headers.authorization ?? '')?.[1];
    if (accessToken === undefined) return unauthorized(reply, null, 'Send Authorization: Bearer with an access token.');
    const result = await request.server.agent.authenticate.execute({ accessToken, audience: options.audience });
    if (result.success) {
      request.agentAuth = result.value;
      return;
    }
    if (!(result.error instanceof AgentRequestRefusedError)) return unauthorized(reply, 'invalid_token', 'The access token is not valid.');
    request.agentRefusal = result.error;
  });
  scope.addHook('preParsing', async (request, _reply, payload) => {
    if (request.agentRefusal !== undefined) throw request.agentRefusal;
    return payload;
  });
}

/**
 * Reads the grant and client of an agent request whose credentials were good, for the rate limiter;
 * a request refused for its grant, client or instance counts like any other.
 *
 * @param request - Agent request after the authentication hook ran.
 * @returns Its identity, or null before or without authentication.
 */
export function agentIdentity(request: FastifyRequest): AgentRequestIdentity | null {
  const { agentAuth: auth, agentRefusal: refused } = request;
  if (auth !== undefined) return { grantId: auth.grant.id.value, clientId: auth.client.id.value };
  return refused === undefined ? null : { grantId: refused.grantId.value, clientId: refused.clientId.value };
}

/**
 * Reads the size limits in force, as `Agent-Limits` announces them.
 *
 * @param request - Agent request whose server holds the instance settings and upload limit.
 * @returns The instance's current limits and the upload limit.
 */
export async function agentSizeLimits(request: FastifyRequest): Promise<AgentSizeLimits> {
  const defaults = await request.server.agent.settings.defaults();
  return {
    readMaxBytes: defaults.readMaxBytes,
    batchMaxChanges: defaults.batchMaxChanges,
    batchMaxBytes: defaults.batchMaxBytes,
    uploadMaxBytes: request.server.config.storage.maxUploadSizeBytes,
  };
}

/** A UUID v4, the only form a project id takes. */
const PROJECT_ID = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

/** Reads the project a route's path names, or null for another path. */
function projectOf(parameters: unknown): ProjectId | null {
  if (typeof parameters !== 'object' || parameters === null || !('projectId' in parameters)) return null;
  const { projectId } = parameters;
  return typeof projectId === 'string' && PROJECT_ID.test(projectId) ? ProjectId.create(projectId) : null;
}

/**
 * Reads what the request's grant may still do, as `Agent-Quota` announces it: applied changes today and,
 * on a request about one project, open suggestions there.
 *
 * @param request - Agent request whose grant's daily usage is read.
 * @returns The allowance, or null for an unauthenticated request.
 */
export async function agentAllowance(request: FastifyRequest): Promise<AgentAllowance | null> {
  const auth = request.agentAuth;
  if (auth === undefined) return null;
  const { agent } = request.server;
  const used = await agent.usage.usedOn(auth.grant.id, utcDay(agent.clock.now()));
  const { editsPerDay, openSuggestionsPerProject } = auth.grant.quotas;
  const projectId = projectOf(request.params);
  const open = projectId === null ? null : await agent.countOpenSuggestions(projectId, auth.grant.id);
  return {
    editsLeft: Math.max(0, editsPerDay - used),
    openSuggestionsLeft: open === null ? null : Math.max(0, openSuggestionsPerProject - open),
  };
}
