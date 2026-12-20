import { AGENT_SCOPE_MINIMUM_ROLE, isAgentScope } from '@asciidocollab/primitives';
import type { AgentScope, AgentScopeMinimumRole } from '@asciidocollab/primitives';
import { ValidationError } from '../../errors/common/validation-error';

/** Project roles from lowest to highest; a role satisfies every requirement at or below its rank. */
const ROLE_RANK: Readonly<Record<string, number>> = { viewer: 1, editor: 2, owner: 3 };

/**
 * Tells whether a project role meets a minimum role.
 *
 * @param role - The user's current project role (`viewer`, `editor` or `owner`); anything else meets nothing.
 * @param minimum - The lowest role allowed.
 * @returns True when `role` ranks at or above `minimum`.
 */
export function roleMeets(role: string, minimum: AgentScopeMinimumRole): boolean {
  const rank = ROLE_RANK[role];
  return rank !== undefined && rank >= ROLE_RANK[minimum];
}

/** One scope a user delegated to an agent, with the lowest current project role under which it has effect. */
export class Scope {
  private constructor(
    /** The scope as granted and stored. */
    public readonly value: AgentScope,
  ) {}

  /**
   * Validates a scope string.
   *
   * @param value - The candidate scope, such as `files:read`.
   * @returns The validated scope with its minimum role.
   * @throws {ValidationError} If `value` is not a delegable scope.
   */
  static create(value: string): Scope {
    if (!isAgentScope(value)) {
      throw new ValidationError(`Invalid agent scope: ${value}`);
    }
    return new Scope(value);
  }

  /** @returns `viewer` for the read scopes, `editor` for every other. */
  get minimumRole(): AgentScopeMinimumRole {
    return AGENT_SCOPE_MINIMUM_ROLE[this.value];
  }

  /**
   * Tells whether a project role is enough for this scope to take effect.
   *
   * @param role - The user's current project role.
   * @returns True when the role ranks at or above {@link Scope.minimumRole}.
   */
  allowsRole(role: string): boolean {
    return roleMeets(role, this.minimumRole);
  }

  /**
   * Compares by value.
   *
   * @param other - Any value; only a Scope can be equal.
   * @returns True for a Scope with the same value.
   */
  equals(other: unknown): boolean {
    return other instanceof Scope && other.value === this.value;
  }
}
