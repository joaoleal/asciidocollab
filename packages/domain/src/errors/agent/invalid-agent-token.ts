import { DomainError } from '../domain-error';

/**
 * Returned when an agent request carries no access token, or one that is unknown, expired, revoked,
 * issued for the other interface, or presented with another key. The agent interface answers 401 with
 * `WWW-Authenticate: DPoP error="invalid_token"`, the same for every one of those causes.
 */
export class InvalidAgentTokenError extends DomainError {
  readonly name = 'InvalidAgentTokenError';

  /** Builds the error without saying which check failed. */
  constructor() {
    super('The access token is not valid');
  }
}
