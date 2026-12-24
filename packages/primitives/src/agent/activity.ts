import { isOneOf } from './membership';

/** What an agent's edit session says it is doing, shown to people beside its presence. */
export const AGENT_ACTIVITIES = ['READING', 'EDITING', 'PROPOSING', 'WAITING_APPROVAL'] as const;
/** An edit session's activity, as stored. */
export type AgentActivity = (typeof AGENT_ACTIVITIES)[number];

/** Everything the notification centre can tell a person about agents, reviews and mentions. */
export const NOTIFICATION_KINDS = [
  'AGENT_PAUSED_QUOTA',
  'AGENT_DISCONNECTED_BY_OWNER',
  'AGENT_REVOKED',
  'AGENT_IDLE_REVOKED',
  'PROPOSAL_WAITING',
  'PENDING_ACTION_WAITING',
  'PROJECT_AGENT_POLICY_CHANGED',
  'MENTIONED',
  'AGENT_FALLBACK_NO_GIT',
] as const;
/** A notification's kind, as stored. */
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/**
 * Why a member's mention or task assignment does not count as a request to the agent it named. `TEXT_CHANGED`
 * is the one that ends a request the agent did get: somebody else rewrote what the member asked for.
 */
export const AGENT_REQUEST_NOT_DELIVERED_REASONS = ['NOT_ALLOWED', 'FROM_AGENT', 'GRANT_INACTIVE', 'TEXT_CHANGED'] as const;
/** An agent request's not-delivered reason, as stored. */
export type AgentRequestNotDeliveredReason = (typeof AGENT_REQUEST_NOT_DELIVERED_REASONS)[number];

/**
 * Narrows any value to an agent activity.
 *
 * @param value - The candidate activity string.
 * @returns True when `value` is exactly one of the published activities.
 */
export function isAgentActivity(value: unknown): value is AgentActivity {
  return isOneOf(AGENT_ACTIVITIES, value);
}

/**
 * Narrows any value to a notification kind.
 *
 * @param value - The candidate kind string.
 * @returns True when `value` is exactly one of the published kinds.
 */
export function isNotificationKind(value: unknown): value is NotificationKind {
  return isOneOf(NOTIFICATION_KINDS, value);
}

/**
 * Narrows any value to an agent request's not-delivered reason.
 *
 * @param value - The candidate reason string.
 * @returns True when `value` is exactly one of the published reasons.
 */
export function isAgentRequestNotDeliveredReason(value: unknown): value is AgentRequestNotDeliveredReason {
  return isOneOf(AGENT_REQUEST_NOT_DELIVERED_REASONS, value);
}
