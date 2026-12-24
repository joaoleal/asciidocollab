import { isOneOf } from './membership';

/** Whether agents may act in a project at all, and how far: disabled until an owner opts in. */
export const PROJECT_AGENT_POLICY_MODES = ['DISABLED', 'SUGGEST_ONLY', 'ALLOWED'] as const;
/** A project's agent policy mode, as stored. */
export type ProjectAgentPolicyMode = (typeof PROJECT_AGENT_POLICY_MODES)[number];

/** How a project lets agents delete and move files. */
export const PROJECT_AGENT_DELETE_MOVE_CHOICES = ['NEVER', 'WITH_APPROVAL', 'WITHOUT_APPROVAL'] as const;
/** A project's delete-and-move choice, as stored. */
export type ProjectAgentDeleteMoveChoice = (typeof PROJECT_AGENT_DELETE_MOVE_CHOICES)[number];

/**
 * The instance-wide agent setting: off refuses every agent, approval required turns every write and
 * creation into a request a person approves, on leaves the decision to the projects.
 */
export const AGENT_INSTANCE_MODES = ['off', 'approval_required', 'on'] as const;
/** The instance-wide agent setting, as stored. */
export type AgentInstanceMode = (typeof AGENT_INSTANCE_MODES)[number];

/**
 * The instance-wide limits an administrator may change, in a fixed order: read and batch sizes,
 * search results, the default quotas, grant lifetimes and the deletion thresholds.
 */
export const AGENT_INSTANCE_DEFAULT_KEYS = [
  'readMaxBytes',
  'batchMaxChanges',
  'batchMaxBytes',
  'searchMaxResults',
  'editsPerDay',
  'openSuggestionsPerProject',
  'suggestionsPerProposal',
  'maxGrantLifetimeDays',
  'idleRevokeDays',
  'deletionThresholdPercent',
  'deletionThresholdChars',
] as const;
/** The largest value of any agent limit: the database keeps them in 32 bits. */
export const AGENT_LIMIT_MAX = 2_147_483_647;

/** The largest agent limit counted in days: ten years. */
export const AGENT_LIMIT_MAX_DAYS = 3650;

/** The name of one instance-wide agent limit. */
export type AgentInstanceDefaultKey = (typeof AGENT_INSTANCE_DEFAULT_KEYS)[number];

/**
 * Narrows any value to a project agent policy mode.
 *
 * @param value - The candidate mode string.
 * @returns True when `value` is exactly one of the published modes.
 */
export function isProjectAgentPolicyMode(value: unknown): value is ProjectAgentPolicyMode {
  return isOneOf(PROJECT_AGENT_POLICY_MODES, value);
}

/**
 * Narrows any value to a delete-and-move choice.
 *
 * @param value - The candidate choice string.
 * @returns True when `value` is exactly one of the published choices.
 */
export function isProjectAgentDeleteMoveChoice(value: unknown): value is ProjectAgentDeleteMoveChoice {
  return isOneOf(PROJECT_AGENT_DELETE_MOVE_CHOICES, value);
}

/**
 * Narrows any value to an instance agent mode.
 *
 * @param value - The candidate mode string.
 * @returns True when `value` is exactly one of the published modes.
 */
export function isAgentInstanceMode(value: unknown): value is AgentInstanceMode {
  return isOneOf(AGENT_INSTANCE_MODES, value);
}
