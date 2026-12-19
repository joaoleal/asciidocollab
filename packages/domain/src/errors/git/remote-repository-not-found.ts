import { RepositoryUnreachableError } from './repository-unreachable';

/**
 * Raised when a remote Git host was reached and answered, but reported that no repository exists at
 * the given URL. Hosts answer this way both for a mistyped URL and for a private repository the
 * token cannot see (GitHub hides those behind a "not found" rather than a permission error), so the
 * message names both causes. A narrower {@link RepositoryUnreachableError}: callers that only know
 * "could not be reached" keep working, while those that can say something more useful check for it
 * first.
 *
 * Carries no host, path, or response detail (Security Constitution) — a client that wants to name
 * the repository derives it from the URL it submitted itself.
 */
export class RemoteRepositoryNotFoundError extends RepositoryUnreachableError {
  readonly name: string = 'RemoteRepositoryNotFoundError';

  /** Builds the refusal with the fixed message the caller is shown. */
  constructor() {
    super('No repository was found at the remote URL, or the access token cannot see it');
  }
}
