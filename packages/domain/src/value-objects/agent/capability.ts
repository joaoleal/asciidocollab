import { isAgentCapability } from '@asciidocollab/primitives';
import type { AgentCapability, AgentScope, AgentScopeMinimumRole } from '@asciidocollab/primitives';
import { ValidationError } from '../../errors/common/validation-error';
import { roleMeets, type Scope } from './scope';

/**
 * What each scope lets an agent do. The three read scopes all carry `read`; `git:commit` also carries
 * push requests, which always need a person's approval.
 */
export const SCOPE_CAPABILITIES: Readonly<Record<AgentScope, readonly AgentCapability[]>> = {
  'projects:read': ['read'],
  'files:read': ['read'],
  'review:read': ['read'],
  'review:write': ['review.write'],
  'files:write': ['edit'],
  'files:create': ['create'],
  'files:delete': ['delete_move'],
  'git:read': ['git.read'],
  'git:commit': ['git.commit', 'git.push_request'],
};

/** One thing an agent asks to do in a project; the domain authorizes capabilities, never scopes. */
export class Capability {
  private constructor(
    /** The capability as named in the closed set. */
    public readonly value: AgentCapability,
  ) {}

  /**
   * Validates a capability string.
   *
   * @param value - The candidate capability, such as `edit`.
   * @returns The validated capability with its minimum role.
   * @throws {ValidationError} If `value` is not a capability.
   */
  static create(value: string): Capability {
    if (!isAgentCapability(value)) {
      throw new ValidationError(`Invalid agent capability: ${value}`);
    }
    return new Capability(value);
  }

  /** @returns `viewer` for reading, `editor` for everything else. */
  get minimumRole(): AgentScopeMinimumRole {
    return this.value === 'read' ? 'viewer' : 'editor';
  }

  /**
   * Tells whether a project role is enough for this capability.
   *
   * @param role - The user's current project role.
   * @returns True when the role ranks at or above {@link Capability.minimumRole}.
   */
  allowsRole(role: string): boolean {
    return roleMeets(role, this.minimumRole);
  }

  /**
   * Compares by value.
   *
   * @param other - Any value; only a Capability can be equal.
   * @returns True for a Capability with the same value.
   */
  equals(other: unknown): boolean {
    return other instanceof Capability && other.value === this.value;
  }
}

/**
 * Lists the capabilities a set of scopes carries, each once, in the closed set's order.
 *
 * @param scopes - The grant's scopes.
 * @returns The capabilities any of them carries.
 */
export function capabilitiesGrantedBy(scopes: readonly Scope[]): Capability[] {
  const granted = new Set<AgentCapability>();
  for (const scope of scopes) {
    for (const capability of SCOPE_CAPABILITIES[scope.value]) granted.add(capability);
  }
  return [...granted].map((value) => Capability.create(value));
}
