import { GitCommandFailedError } from './git-command-failed';

/**
 * Raised when a repository holds a file or folder whose name the platform keeps for itself (`.git`,
 * `.collab`, in any spelling a file system may treat as the same). Bringing it into a project would write
 * into the platform's own metadata, so an import, pull, branch switch or connect refuses it before
 * anything is written.
 */
export class RepositoryHasReservedNamesError extends GitCommandFailedError {
  readonly name: string = 'RepositoryHasReservedNamesError';

  /** @param paths - The offending paths, as git names them; up to three are named in the message. */
  constructor(readonly paths: readonly string[]) {
    super(
      `The repository holds ${paths.slice(0, 3).map((entry) => `"${entry}"`).join(', ')}${paths.length > 3 ? ' and more' : ''}, inside a folder name this platform keeps for itself.`,
    );
  }
}
