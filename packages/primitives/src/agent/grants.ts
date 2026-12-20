import { isOneOf } from './membership';

/** The lifecycle of a user's delegation to an agent: active and paused swap, revoked is terminal. */
export const AGENT_GRANT_STATES = ['ACTIVE', 'PAUSED', 'REVOKED'] as const;
/** A grant's state, as stored. */
export type AgentGrantState = (typeof AGENT_GRANT_STATES)[number];

/** Why a grant is paused: by its user, or because it used up its daily edit quota. */
export const AGENT_GRANT_PAUSE_REASONS = ['USER', 'QUOTA'] as const;
/** A grant's pause reason, as stored. */
export type AgentGrantPauseReason = (typeof AGENT_GRANT_PAUSE_REASONS)[number];

/** Why a grant was revoked; the leaked-credential reasons are `REFRESH_REUSE`, `CODE_REUSE` and `KEY_MISMATCH`. */
export const AGENT_GRANT_REVOKED_REASONS = [
  'USER',
  'REVOKE_ALL',
  'PASSWORD_CHANGED',
  'PASSWORD_RESET',
  'ACCOUNT_DELETED',
  'REFRESH_REUSE',
  'CODE_REUSE',
  'KEY_MISMATCH',
  'TOKEN_REVOKED',
  'NO_PROJECTS',
  'IDLE',
  'EXPIRED',
  'CLIENT_REMOVED',
] as const;
/** A grant's revocation reason, as stored. */
export type AgentGrantRevokedReason = (typeof AGENT_GRANT_REVOKED_REASONS)[number];

/** Why a project left a grant; the row is kept for the audit trail and is never restored. */
export const AGENT_GRANT_PROJECT_REMOVED_REASONS = ['MEMBER_REMOVED', 'OWNER_DISCONNECTED', 'USER_NARROWED'] as const;
/** A grant-project row's removal reason, as stored. */
export type AgentGrantProjectRemovedReason = (typeof AGENT_GRANT_PROJECT_REMOVED_REASONS)[number];

/**
 * Narrows any value to a grant state.
 *
 * @param value - The candidate state string.
 * @returns True when `value` is exactly one of the published states.
 */
export function isAgentGrantState(value: unknown): value is AgentGrantState {
  return isOneOf(AGENT_GRANT_STATES, value);
}

/**
 * Narrows any value to a grant pause reason.
 *
 * @param value - The candidate reason string.
 * @returns True when `value` is exactly one of the published reasons.
 */
export function isAgentGrantPauseReason(value: unknown): value is AgentGrantPauseReason {
  return isOneOf(AGENT_GRANT_PAUSE_REASONS, value);
}

/**
 * Narrows any value to a grant revocation reason.
 *
 * @param value - The candidate reason string.
 * @returns True when `value` is exactly one of the published reasons.
 */
export function isAgentGrantRevokedReason(value: unknown): value is AgentGrantRevokedReason {
  return isOneOf(AGENT_GRANT_REVOKED_REASONS, value);
}

/**
 * Narrows any value to a grant-project removal reason.
 *
 * @param value - The candidate reason string.
 * @returns True when `value` is exactly one of the published reasons.
 */
export function isAgentGrantProjectRemovedReason(value: unknown): value is AgentGrantProjectRemovedReason {
  return isOneOf(AGENT_GRANT_PROJECT_REMOVED_REASONS, value);
}
