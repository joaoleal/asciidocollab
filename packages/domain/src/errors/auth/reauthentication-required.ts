import { DomainError } from '../domain-error';

/**
 * Returned when a decision needs the person to have entered their password again in the last few minutes,
 * as approving a push does. Nothing was decided; the person re-authenticates and decides again.
 */
export class ReauthenticationRequiredError extends DomainError {
  readonly name = 'ReauthenticationRequiredError';

  /** Builds the error with what the person must do. */
  constructor() {
    super('Enter your password again to approve this');
  }
}
