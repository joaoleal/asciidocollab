import { DomainError } from '../domain-error';

/**
 * A file or folder name a user picked cannot be used. The message says why, in words that can be shown
 * to that user as they are.
 */
export class UnsupportedFileNameError extends DomainError {
  readonly name = 'UnsupportedFileNameError';
}
