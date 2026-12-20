import { isOneOf } from './membership';

/** An agent client's lifecycle: pending until approved, approved and suspended swap, removed is terminal. */
export const AGENT_CLIENT_STATES = ['PENDING', 'APPROVED', 'SUSPENDED', 'REMOVED'] as const;
/** A client's state, as stored. */
export type AgentClientState = (typeof AGENT_CLIENT_STATES)[number];

/** How a client came to exist: an administrator added it, or it registered itself. */
export const AGENT_CLIENT_CREATION_ROUTES = ['ADMIN', 'DYNAMIC_REGISTRATION'] as const;
/** A client's creation route, as stored. */
export type AgentClientCreationRoute = (typeof AGENT_CLIENT_CREATION_ROUTES)[number];

/** The OAuth grant types a client may use; implicit and password grants do not exist. */
export const AGENT_CLIENT_GRANT_TYPES = ['authorization_code', 'device_code', 'refresh_token', 'token_exchange'] as const;
/** One OAuth grant type a client is registered for. */
export type AgentClientGrantType = (typeof AGENT_CLIENT_GRANT_TYPES)[number];

/**
 * Narrows any value to a client state.
 *
 * @param value - The candidate state string.
 * @returns True when `value` is exactly one of the published states.
 */
export function isAgentClientState(value: unknown): value is AgentClientState {
  return isOneOf(AGENT_CLIENT_STATES, value);
}

/**
 * Narrows any value to a client creation route.
 *
 * @param value - The candidate route string.
 * @returns True when `value` is exactly one of the published routes.
 */
export function isAgentClientCreationRoute(value: unknown): value is AgentClientCreationRoute {
  return isOneOf(AGENT_CLIENT_CREATION_ROUTES, value);
}

/**
 * Narrows any value to a client grant type.
 *
 * @param value - The candidate grant type string.
 * @returns True when `value` is exactly one of the published grant types.
 */
export function isAgentClientGrantType(value: unknown): value is AgentClientGrantType {
  return isOneOf(AGENT_CLIENT_GRANT_TYPES, value);
}
