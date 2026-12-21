import { DomainError } from '../domain-error';

/** Returned to an agent that works on a file which has been deleted. */
export class FileGoneError extends DomainError {
  readonly name = 'FileGoneError';

  /** Names no file: the agent did. */
  constructor() {
    super('The file was deleted');
  }
}
