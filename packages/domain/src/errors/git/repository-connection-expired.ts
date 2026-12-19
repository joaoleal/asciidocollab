import { AuthenticationFailedError } from './authentication-failed';

/**
 * Raised when the access a guided connection was given has run out and the provider no longer renews
 * it: the user withdrew it there, or it lay unused for too long. Nothing but connecting again, or
 * entering an access token, helps.
 */
export class RepositoryConnectionExpiredError extends AuthenticationFailedError {
  readonly name = 'RepositoryConnectionExpiredError';

  /** Creates the error with its fixed, user-readable message. */
  constructor() {
    super('The connection to the remote repository has expired and has to be made again');
  }
}
