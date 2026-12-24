import { isOneOf } from './membership';

/** An agent client's lifecycle: pending until approved, approved and suspended swap, removed is terminal. */
export const AGENT_CLIENT_STATES = ['PENDING', 'APPROVED', 'SUSPENDED', 'REMOVED'] as const;
/** A client's state, as stored. */
export type AgentClientState = (typeof AGENT_CLIENT_STATES)[number];

/**
 * How a client came to exist: an administrator added it, it registered itself, it came with the installation, or a
 * person tried to connect a program that publishes an ID page.
 */
export const AGENT_CLIENT_CREATION_ROUTES = ['ADMIN', 'DYNAMIC_REGISTRATION', 'PRECONFIGURED', 'METADATA_DOCUMENT'] as const;
/** A client's creation route, as stored. */
export type AgentClientCreationRoute = (typeof AGENT_CLIENT_CREATION_ROUTES)[number];

/** The OAuth grant types a client may use; implicit and password grants do not exist. */
export const AGENT_CLIENT_GRANT_TYPES = ['authorization_code', 'refresh_token'] as const;
/** One OAuth grant type a client is registered for. */
export type AgentClientGrantType = (typeof AGENT_CLIENT_GRANT_TYPES)[number];

/** How far a client's name can be trusted: `verified` by the program's own ID page, or only `claimed`. */
export const AGENT_CLIENT_IDENTITIES = ['verified', 'claimed'] as const;
/** Whether the maker of a client is proven. */
export type AgentClientIdentity = (typeof AGENT_CLIENT_IDENTITIES)[number];

/** Where an approved connection sends its access: a website, or a program on the person's own computer. */
export const AGENT_RETURN_KINDS = ['web', 'this_computer'] as const;
/** The kind of place a return address leads to. */
export type AgentReturnKind = (typeof AGENT_RETURN_KINDS)[number];

/**
 * The public client ids this product ships for programs that publish no ID page. A person types one into the
 * program's settings, so a published value never changes.
 */
export const SHIPPED_AGENT_CLIENT_IDS = {
  cursor: 'asciidocollab-cursor',
  geminiCli: 'asciidocollab-gemini-cli',
  junie: 'asciidocollab-junie',
  copilotCli: 'asciidocollab-copilot-cli',
} as const;
/** One of the shipped public client ids. */
export type ShippedAgentClientId = (typeof SHIPPED_AGENT_CLIENT_IDS)[keyof typeof SHIPPED_AGENT_CLIENT_IDS];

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
