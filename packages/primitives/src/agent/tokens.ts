import { isOneOf } from './membership';

/** The two credentials an agent holds: a short-lived access token and a rotating refresh token. */
export const AGENT_TOKEN_KINDS = ['ACCESS', 'REFRESH'] as const;
/** A token's kind, as stored. */
export type AgentTokenKind = (typeof AGENT_TOKEN_KINDS)[number];

/** The resource a token is valid for; a token for one is refused by the other. */
export const AGENT_TOKEN_AUDIENCES = ['AGENT_API', 'MCP'] as const;
/** A token's audience, as stored. */
export type AgentTokenAudience = (typeof AGENT_TOKEN_AUDIENCES)[number];

/** The lifecycle of a device-code authorization request. */
export const AGENT_DEVICE_AUTHORIZATION_STATES = ['PENDING', 'APPROVED', 'DENIED', 'EXPIRED'] as const;
/** A device authorization's state, as stored. */
export type AgentDeviceAuthorizationState = (typeof AGENT_DEVICE_AUTHORIZATION_STATES)[number];

/**
 * Narrows any value to a token kind.
 *
 * @param value - The candidate kind string.
 * @returns True when `value` is exactly one of the published kinds.
 */
export function isAgentTokenKind(value: unknown): value is AgentTokenKind {
  return isOneOf(AGENT_TOKEN_KINDS, value);
}

/**
 * Narrows any value to a token audience.
 *
 * @param value - The candidate audience string.
 * @returns True when `value` is exactly one of the published audiences.
 */
export function isAgentTokenAudience(value: unknown): value is AgentTokenAudience {
  return isOneOf(AGENT_TOKEN_AUDIENCES, value);
}

/**
 * Narrows any value to a device authorization state.
 *
 * @param value - The candidate state string.
 * @returns True when `value` is exactly one of the published states.
 */
export function isAgentDeviceAuthorizationState(value: unknown): value is AgentDeviceAuthorizationState {
  return isOneOf(AGENT_DEVICE_AUTHORIZATION_STATES, value);
}
