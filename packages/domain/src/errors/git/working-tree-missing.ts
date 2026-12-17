import { DomainError } from '../domain-error';

/**
 * Raised when a project has a `GitRepository` link but no git working tree on the worker — a
 * connection made before connecting attached the project's files to the remote, or a worker whose
 * storage was lost. Nothing is wrong with the remote or the credential: re-attaching the working
 * tree to the connected remote (`ReattachRepositoryUseCase`) restores it, and the route boundary
 * maps this to a `409` the client recognizes and offers that one-click repair for.
 */
export class WorkingTreeMissingError extends DomainError {
  readonly name = 'WorkingTreeMissingError';

  /** Builds the refusal with the fixed message the caller is shown. */
  constructor() {
    super('The repository needs to be re-attached');
  }
}
