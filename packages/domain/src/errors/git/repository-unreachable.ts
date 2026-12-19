import { DomainError } from '../domain-error';

/**
 * Raised when a remote Git repository cannot be reached at all — the host could not be resolved
 * or connected to, or the remote does not exist. Distinct from {@link AuthenticationFailedError},
 * which means the remote was reached but the supplied credential was rejected. Carries no network
 * or process detail (Security Constitution) — those are for the observability sink, not the caller.
 */
export class RepositoryUnreachableError extends DomainError {
  // Typed `string` rather than the literal so {@link RemoteHostNotAllowedError} — a narrower kind of
  // "could not be reached" — can carry its own stable name onto the wire.
  readonly name: string = 'RepositoryUnreachableError';

  /**
   * Builds the refusal with the fixed message the caller is shown.
   *
   * @param message - Overrides the fixed message; only a narrower subclass supplies one.
   */
  constructor(message = 'The remote repository could not be reached') {
    super(message);
  }
}
