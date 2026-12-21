import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  AgentRequestRefusedError,
  DpopNonceRequiredError,
  InvalidDpopProofError,
  ProjectId,
  utcDay,
} from '@asciidocollab/domain';
import type { AuthenticatedAgent } from '@asciidocollab/domain';
import type { AgentTokenAudience } from '@asciidocollab/primitives';
import { agentProblemType } from '@asciidocollab/shared';
import type { ProblemDetailsDto } from '@asciidocollab/shared';
import { DPOP_ALGORITHMS } from '@asciidocollab/infrastructure';
import { sendAgentProblem } from './agent-problem-details';
import type { AgentAllowance, AgentRequestIdentity, AgentSizeLimits } from './agent-rate-limit';

declare module 'fastify' {
  interface FastifyRequest {
    /** The authenticated agent, set by the agent authentication hook; absent on every other route. */
    agentAuth?: AuthenticatedAgent;
    /** Set when the credentials were good but the grant, client or instance does not allow the request. */
    agentRefusal?: AgentRequestRefusedError;
    /** Set when the only thing missing was the server nonce, which is no failed authentication. */
    agentNonceChallenged?: boolean;
  }
}

/** The name of the browser session cookie; an agent request carrying it is refused. */
const SESSION_COOKIE = 'sessionId';

/** `Authorization: DPoP <token>`; the token is base64url, as issued. */
const DPOP_AUTHORIZATION = /^DPoP ([\w-]+)$/;

/** The `WWW-Authenticate` challenge every agent 401 carries. */
const CHALLENGE = `DPoP algs="${DPOP_ALGORITHMS.join(' ')}"`;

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
 * Sends a 401 with the DPoP challenge, naming the error when there is one (RFC 9449 §7.1).
 *
 * @param reply - Fastify reply the challenge and problem go out on.
 * @param error - `invalid_token`, `invalid_dpop_proof` or `use_dpop_nonce`, or null for a missing credential.
 * @param detail - What the agent's developer should change.
 * @returns The sent reply.
 */
function unauthorized(reply: FastifyReply, error: string | null, detail: string): FastifyReply {
  reply.header('www-authenticate', error === null ? CHALLENGE : `${CHALLENGE}, error="${error}"`);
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

/**
 * Builds the URL a DPoP proof must name: the configured public address plus the request path, without
 * query or fragment. Request headers (`Host`, `X-Forwarded-*`) never play a part.
 *
 * @param issuer - The public base URL.
 * @param requestUrl - `request.url`: path and query as received.
 * @returns The URL the proof's `htu` claim must equal.
 */
export function expectedHtu(issuer: string, requestUrl: string): string {
  const path = requestUrl.split(/[?#]/, 1)[0] ?? '/';
  return `${issuer}${path}`;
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
 * can drive the agent interface); then the `DPoP` token and proof are checked against the configured
 * public URL. A stale or missing nonce answers 401 `use_dpop_nonce` with a fresh `DPoP-Nonce`, and every
 * answer to a request that authenticated carries the nonce for the next one.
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
        problem('agent_credentials_required', 401, 'Agent requests carry a DPoP-bound access token, never a browser session.'),
      );
    }
    if (request.headers.origin !== undefined) {
      return sendAgentProblem(reply, problem('browser_origin_refused', 403, 'The agent interface does not serve web pages.'));
    }
    const match = DPOP_AUTHORIZATION.exec(request.headers.authorization ?? '');
    const proof = request.headers.dpop;
    if (match?.[1] === undefined) return unauthorized(reply, null, 'Send Authorization: DPoP with an access token.');
    if (Array.isArray(proof)) return unauthorized(reply, 'invalid_dpop_proof', 'Send exactly one DPoP proof.');
    const { agent } = request.server;
    const result = await agent.authenticate.execute({
      accessToken: match[1],
      proof: proof ?? null,
      method: request.method,
      url: expectedHtu(agent.addresses.issuer, request.url),
      audience: options.audience,
    });
    const error = result.success ? null : result.error;
    if (result.success) request.agentAuth = result.value;
    if (error instanceof AgentRequestRefusedError) request.agentRefusal = error;
    if (error === null || error instanceof AgentRequestRefusedError) {
      reply.header('dpop-nonce', await agent.dpop.currentNonce());
      return;
    }
    if (error instanceof DpopNonceRequiredError) {
      request.agentNonceChallenged = true;
      reply.header('dpop-nonce', error.nonce);
      return unauthorized(reply, 'use_dpop_nonce', 'Retry with the nonce in the DPoP-Nonce header.');
    }
    if (error instanceof InvalidDpopProofError) return unauthorized(reply, 'invalid_dpop_proof', 'The DPoP proof is not valid for this request.');
    return unauthorized(reply, 'invalid_token', 'The access token is not valid.');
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
