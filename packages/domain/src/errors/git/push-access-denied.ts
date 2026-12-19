import { RemoteAccessDeniedError } from './remote-access-denied';

/**
 * Raised when a token can read a repository but the host refuses it the right to push: connecting
 * or rotating to it would leave a connection whose every push fails, which the user would otherwise
 * learn only at their first push. A narrower {@link RemoteAccessDeniedError}, so callers that only
 * know "the token lacks access" keep handling it.
 *
 * Carries no detail about the credential or the host's response text (Security Constitution).
 */
export class PushAccessDeniedError extends RemoteAccessDeniedError {
  readonly name: string = 'PushAccessDeniedError';

  /** Builds the refusal with the fixed message the caller is shown. */
  constructor() {
    super('The access token may read the remote repository but not push to it');
  }
}
