import { AuthenticationFailedError } from './authentication-failed';

/**
 * Raised when a remote Git repository accepted the access token as a valid identity but refused it
 * access — the token is genuine and unexpired, yet lacks the scope or repository permission the
 * operation needs (an HTTP 403 from the host). A narrower {@link AuthenticationFailedError}: every
 * caller that already handles a rejected token keeps handling this one, while those that can give
 * better advice ("grant the token access" rather than "re-enter the token") check for it first.
 *
 * Carries no detail about the credential or the host's response text (Security Constitution).
 */
export class RemoteAccessDeniedError extends AuthenticationFailedError {
  readonly name: string = 'RemoteAccessDeniedError';

  /**
   * Builds the refusal with the fixed message the caller is shown.
   *
   * @param message - A narrower kind's own fixed message; never the host's response text.
   */
  constructor(message = 'The access token does not have permission to access the remote repository') {
    super(message);
  }
}
