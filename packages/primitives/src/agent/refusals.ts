import { isOneOf } from './membership';

/**
 * Every reason an agent may be told it was refused. A resource outside the grant is never one of them:
 * it is answered exactly as a missing resource is.
 */
export const AGENT_REFUSAL_REASONS = [
  'role',
  'scope',
  'project_policy',
  'project_switch',
  'client_not_allowed',
  'instance_setting',
  'grant_state',
  'claimed',
  'quota',
  'limit',
] as const;
/** A refusal reason as it appears in `refusal.reason` on the wire. */
export type AgentRefusalReason = (typeof AGENT_REFUSAL_REASONS)[number];

/**
 * Narrows any value to a refusal reason an agent may be told.
 *
 * @param value - The candidate reason string.
 * @returns True when `value` is exactly one of the published reasons.
 */
export function isAgentRefusalReason(value: unknown): value is AgentRefusalReason {
  return isOneOf(AGENT_REFUSAL_REASONS, value);
}
