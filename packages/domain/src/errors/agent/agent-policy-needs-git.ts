import { DomainError } from '../domain-error';

/**
 * Raised when an owner turns on a project agent choice that lets changes apply without review (direct
 * edits, or deletes and moves without approval) while the project has no git repository connected: git
 * is the only way to undo such a change, so the choice is unavailable until one is.
 */
export class AgentPolicyNeedsGitError extends DomainError {
  readonly name = 'AgentPolicyNeedsGitError';

  /** Builds the refusal with the reason the owner is shown. */
  constructor() {
    super('Connect a git repository first: it is the only way to undo changes applied without review');
  }
}
