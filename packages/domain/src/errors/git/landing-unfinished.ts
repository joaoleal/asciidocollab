import { GitCommandFailedError } from './git-command-failed';

/**
 * Raised when git has changed a project's files and the file tree and documents could not be brought up
 * to date with them. The operation is not over: it stays running, so nothing else can touch the project,
 * until the git worker picks it up again and finishes it.
 */
export class LandingUnfinishedError extends GitCommandFailedError {
  readonly name = 'LandingUnfinishedError';

  /** Creates the error with its fixed, user-readable message. */
  constructor() {
    super('The changes have not reached every file of the project yet. This is finished automatically.');
  }
}
