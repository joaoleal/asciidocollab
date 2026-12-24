import { DomainError } from '../domain-error';

/** Returned when a change does not say which version of the file it was made against. */
export class BaseVersionRequiredError extends DomainError {
  readonly name = 'BaseVersionRequiredError';

  /** Builds the error with what the caller must send. */
  constructor() {
    super('A change must name the version of the file it was made against');
  }
}
