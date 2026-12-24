import { isAgentScope } from '@asciidocollab/primitives';
import type { AgentClientGrantType, AgentScope, AgentTokenAudience } from '@asciidocollab/primitives';
import type { AgentClient } from '../../entities/agent/agent-client';
import { AgentOAuthError } from '../../errors/agent/agent-oauth-error';
import { AgentRefusedError } from '../../errors/agent/agent-refused';
import { ValidationError } from '../../errors/common/validation-error';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import { secretMatches } from '../../services/agent-credentials';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { Result } from '../../types/result';
import { AgentRefusal } from '../../value-objects/agent/agent-refusal';
import { grantPathPatterns } from '../../entities/agent/agent-grant';
import { ProjectId } from '../../value-objects/ids/project-id';

/** The `type` of the one RFC 9396 authorization detail the server understands. */
export const AUTHORIZATION_DETAILS_TYPE = 'asciidocollab_project';

/** Most projects or path patterns one authorization detail may list. */
const MAX_DETAIL_ENTRIES = 200;

/** Longest `authorization_details` parameter accepted, in characters. */
const MAX_DETAILS_LENGTH = 32_768;

/** The public addresses the authorization server names; all come from the configured public URL. */
export interface AgentServerAddresses {
  /** The issuer (RFC 8414 / RFC 9207): the public base URL. */
  readonly issuer: string;
  /** The address of the internal agent interface (`…/agent/v1`), as audit entries name it. */
  readonly agentApiResource: string;
  /** The resource indicator of the MCP server (`…/mcp`). */
  readonly mcpResource: string;
}

/** How long the credentials the authorization server issues live; from configuration. */
export interface AgentCredentialLifetimes {
  /** Access tokens, in ms (10 minutes). */
  readonly accessTokenTtlMs: number;
  /** Authorization codes, in ms (60 seconds). */
  readonly authorizationCodeTtlMs: number;
}

/** Projects, paths and lifetime asked for in an RFC 9396 `authorization_details` parameter. */
export interface RequestedAuthorizationDetails {
  /** The projects asked for; empty leaves the choice to the user. */
  readonly projectIds: readonly ProjectId[];
  /** The path patterns asked for; empty for every path. */
  readonly pathPatterns: readonly string[];
  /** The lifetime asked for, in seconds, or null for the instance's maximum. */
  readonly expiresInSeconds: number | null;
}

/** How a client identified itself at the token or revocation endpoint. */
export interface ClientCredentials {
  /** The `client_id` it sent. */
  readonly clientId: string;
  /** The secret it sent (`client_secret_basic` or `client_secret_post`), or null. */
  readonly clientSecret: string | null;
}

/**
 * Builds an OAuth error result.
 *
 * @param code - The OAuth error code.
 * @param description - The safe sentence sent as `error_description`.
 * @returns A failed result carrying the error.
 */
export function oauthFailure<T>(code: AgentOAuthError['code'], description: string): Result<T, AgentOAuthError> {
  return { success: false, error: new AgentOAuthError(code, description) };
}

/**
 * Refuses an OAuth request while the instance's agent mode is off.
 *
 * @param settings - The instance agent settings.
 * @returns An `instance_setting` refusal while agents are off, otherwise null.
 * @throws {Error} Only on a storage failure.
 */
export async function refuseWhileAgentsOff(settings: Pick<InstanceAgentSettings, 'mode'>): Promise<AgentRefusedError | null> {
  return (await settings.mode()) === 'off' ? new AgentRefusedError(AgentRefusal.create('instance_setting')) : null;
}

/**
 * Refuses a token request whose grant is paused: its tokens are good again once it is resumed.
 *
 * @returns A `temporarily_unavailable` error.
 */
export function refuseWhilePaused<T>(): Result<T, AgentOAuthError> {
  return oauthFailure('temporarily_unavailable', 'This access is paused. Keep the tokens and try again later.');
}

/**
 * Parses a space-separated `scope` parameter.
 *
 * @param scope - The parameter, or undefined when absent.
 * @returns The distinct scopes, or an `invalid_scope` error when one is unknown or none is given.
 */
export function parseScopes(scope: string | undefined): Result<AgentScope[], AgentOAuthError> {
  const names = (scope ?? '').split(' ').filter((name) => name.length > 0);
  const scopes: AgentScope[] = [];
  for (const name of names) {
    if (!isAgentScope(name)) return oauthFailure('invalid_scope', 'A requested scope is unknown.');
    if (!scopes.includes(name)) scopes.push(name);
  }
  if (scopes.length === 0) return oauthFailure('invalid_scope', 'At least one scope is required.');
  return { success: true, value: scopes };
}

/**
 * Refuses an RFC 8707 `resource` parameter that names anything but the MCP server, the only place an agent's
 * credentials work.
 *
 * @param resource - The parameter, or undefined when absent, which means the MCP server.
 * @param addresses - The server's public addresses.
 * @returns Null when it may go on, or `invalid_target`.
 */
export function refuseOtherResource(resource: string | undefined, addresses: AgentServerAddresses): AgentOAuthError | null {
  if (resource === undefined || resource === addresses.mcpResource) return null;
  return new AgentOAuthError('invalid_target', 'The resource must be the MCP server of this instance.');
}

/**
 * Names the resource indicator of an audience, as tokens report it.
 *
 * @param audience - The token's audience.
 * @param addresses - The server's public addresses.
 * @returns The resource URL.
 */
export function resourceOf(audience: AgentTokenAudience, addresses: AgentServerAddresses): string {
  return audience === 'AGENT_API' ? addresses.agentApiResource : addresses.mcpResource;
}

/**
 * Reads a list member of an authorization detail.
 *
 * @param detail - One parsed `asciidocollab_project` entry.
 * @param name - The JSON member to read, such as `projects` or `paths`.
 * @returns The strings, an empty list when absent, or null when it is not a short list of strings.
 */
function stringList(detail: object, name: string): string[] | null {
  const value: unknown = Reflect.get(detail, name);
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_DETAIL_ENTRIES) return null;
  const strings = value.filter((entry): entry is string => typeof entry === 'string');
  return strings.length === value.length ? strings : null;
}

/**
 * Parses an RFC 9396 `authorization_details` parameter: one `asciidocollab_project` entry with optional
 * `projects`, `paths` and `expires_in`.
 *
 * @param raw - The JSON text, or undefined when absent.
 * @returns What it asks for, or `invalid_authorization_details` when it is malformed.
 */
export function parseAuthorizationDetails(raw: string | undefined): Result<RequestedAuthorizationDetails, AgentOAuthError> {
  if (raw === undefined) return { success: true, value: { projectIds: [], pathPatterns: [], expiresInSeconds: null } };
  const invalid = oauthFailure<RequestedAuthorizationDetails>(
    'invalid_authorization_details',
    'authorization_details must be one asciidocollab_project entry with projects, paths and expires_in.',
  );
  if (raw.length > MAX_DETAILS_LENGTH) return invalid;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return invalid;
  }
  if (!Array.isArray(parsed) || parsed.length !== 1) return invalid;
  const detail: unknown = parsed[0];
  if (detail === null || typeof detail !== 'object' || Reflect.get(detail, 'type') !== AUTHORIZATION_DETAILS_TYPE) {
    return invalid;
  }
  const projects = stringList(detail, 'projects');
  const paths = stringList(detail, 'paths');
  const expiresIn: unknown = Reflect.get(detail, 'expires_in');
  if (projects === null || paths === null) return invalid;
  if (expiresIn !== undefined && (typeof expiresIn !== 'number' || !Number.isSafeInteger(expiresIn) || expiresIn < 1)) {
    return invalid;
  }
  try {
    const projectIds = projects.map((id) => ProjectId.create(id));
    const pathPatterns = grantPathPatterns(paths).map((pattern) => pattern.value);
    return { success: true, value: { projectIds, pathPatterns, expiresInSeconds: expiresIn ?? null } };
  } catch (error) {
    if (error instanceof ValidationError) return invalid;
    throw error;
  }
}

/**
 * Authenticates a client at a back-channel endpoint: a confidential client by its secret, compared in
 * constant time; a public client by its id alone, and it must not send a secret.
 *
 * @param clients - The client store.
 * @param credentials - What the client sent.
 * @returns The client, or `invalid_client` for an unknown client or a wrong, missing or unexpected secret.
 * @throws {Error} Only on a storage failure.
 */
export async function authenticateClient(
  clients: AgentClientRepository,
  credentials: ClientCredentials,
): Promise<Result<AgentClient, AgentOAuthError>> {
  const client = await clients.findByClientId(credentials.clientId);
  const failure = oauthFailure<AgentClient>('invalid_client', 'Client authentication failed.');
  if (client === null) return failure;
  if (client.secretHash === null) return credentials.clientSecret === null ? { success: true, value: client } : failure;
  if (credentials.clientSecret === null || !secretMatches(credentials.clientSecret, client.secretHash)) return failure;
  return { success: true, value: client };
}

/**
 * Refuses a program an administrator has not decided on yet.
 *
 * @returns An `unauthorized_client` error whose description tells the person what to wait for.
 */
function waitingForApproval(): AgentOAuthError {
  return new AgentOAuthError('unauthorized_client', 'An administrator must approve this program before you can connect it.');
}

/**
 * Checks that a client may use a grant type now: approved, and registered for it.
 *
 * @param client - The authenticated client.
 * @param grantType - The grant type of the request.
 * @returns Null when it may, or `unauthorized_client`.
 */
export function refuseUnauthorizedClient(client: AgentClient, grantType: AgentClientGrantType): AgentOAuthError | null {
  if (client.state === 'PENDING') return waitingForApproval();
  if (!client.isUsable()) return new AgentOAuthError('unauthorized_client', 'The client is not approved on this instance.');
  if (!client.grantTypes.includes(grantType)) {
    return new AgentOAuthError('unauthorized_client', 'The client is not registered for this grant type.');
  }
  return null;
}
