import { DomainError } from '../domain-error';

/**
 * Raised when a new branch is given the name of a branch the remote already has. The two would share
 * nothing but their name, so the first push would be rejected; switching to the remote's branch is what
 * the name asks for.
 */
export class BranchExistsOnRemoteError extends DomainError {
  readonly name = 'BranchExistsOnRemoteError';

  /** Builds the refusal with the fixed message the caller is shown. */
  constructor() {
    super('The remote repository already has a branch with that name');
  }
}
