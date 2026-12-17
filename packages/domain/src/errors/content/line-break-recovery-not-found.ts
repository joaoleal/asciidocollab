import { DomainError } from '../domain-error';

/** Raised when a file's text was never corrected for misplaced line breaks, so there is no copy to compare or restore. */
export class LineBreakRecoveryNotFoundError extends DomainError {
  readonly name = 'LineBreakRecoveryNotFoundError';

  /** @param fileNodeId - The file asked about. */
  constructor(readonly fileNodeId: string) {
    super('This file has no kept copy from a line break correction');
  }
}
