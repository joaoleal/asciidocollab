/** @file Value objects of delegated agents: scopes, capabilities, path patterns and refusals. */
export { Scope, roleMeets } from './scope';
export { Capability, SCOPE_CAPABILITIES, capabilitiesGrantedBy } from './capability';
export { PathPattern, PATH_PATTERN_MAX_LENGTH, PATH_PATTERN_MAX_SEGMENTS, pathAllowedByPatterns } from './path-pattern';
export { AgentRefusal, AGENT_REFUSAL_DETAIL_MAX_LENGTH } from './agent-refusal';
export type { AgentDenialReason } from './agent-refusal';
export { hasInvisibleCharacters, hasUnsafeCharacters } from './plain-text';
export { ClientIdPage } from './client-id-page';
export { isRegistrableReturnAddress, returnAddressMatches, returnDestination, returnPlaces } from './return-address';
export type { ReturnDestination } from './return-address';
