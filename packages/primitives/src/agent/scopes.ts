import { isOneOf } from './membership';

/**
 * The scopes a user may delegate to an agent. No scope exists for members, invitations, project
 * settings, git remotes or credentials, cloning, deletion, the account or instance administration.
 */
export const AGENT_SCOPES = [
  'projects:read',
  'files:read',
  'review:read',
  'review:write',
  'files:write',
  'files:create',
  'files:delete',
  'git:read',
  'git:commit',
] as const;
/** One delegable scope, as granted at consent and stored on the grant. */
export type AgentScope = (typeof AGENT_SCOPES)[number];

/** The project roles a scope can require, lowest first. */
export type AgentScopeMinimumRole = 'viewer' | 'editor';

/**
 * The lowest current project role under which a scope has any effect: reading needs a viewer, every
 * other scope needs an editor.
 */
export const AGENT_SCOPE_MINIMUM_ROLE: Readonly<Record<AgentScope, AgentScopeMinimumRole>> = {
  'projects:read': 'viewer',
  'files:read': 'viewer',
  'review:read': 'viewer',
  'review:write': 'editor',
  'files:write': 'editor',
  'files:create': 'editor',
  'files:delete': 'editor',
  'git:read': 'editor',
  'git:commit': 'editor',
};

/**
 * What an agent may do inside one project. The domain authorizes capabilities, never scopes, so a
 * policy switch can turn one off without knowing which scope carried it.
 */
export const AGENT_CAPABILITIES = [
  'read',
  'review.write',
  'edit',
  'create',
  'delete_move',
  'git.read',
  'git.commit',
  'git.push_request',
] as const;
/** One capability an agent operation asks for. */
export type AgentCapability = (typeof AGENT_CAPABILITIES)[number];

/**
 * Narrows any value to a delegable scope.
 *
 * @param value - The candidate scope string.
 * @returns True when `value` is exactly one of the published scopes.
 */
export function isAgentScope(value: unknown): value is AgentScope {
  return isOneOf(AGENT_SCOPES, value);
}

/**
 * Narrows any value to an agent capability.
 *
 * @param value - The candidate capability string.
 * @returns True when `value` is exactly one of the published capabilities.
 */
export function isAgentCapability(value: unknown): value is AgentCapability {
  return isOneOf(AGENT_CAPABILITIES, value);
}
