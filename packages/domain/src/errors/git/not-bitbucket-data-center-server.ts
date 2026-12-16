import { RepositoryUnreachableError } from './repository-unreachable';

/**
 * Raised when the server a Bitbucket Data Center connection names did not identify itself as
 * Bitbucket on its unauthenticated application-properties endpoint, so no git operation is sent to
 * it. Never carries anything the server answered.
 */
export class NotBitbucketDataCenterServerError extends RepositoryUnreachableError {
  readonly name: string = 'NotBitbucketDataCenterServerError';

  /** Builds the refusal with the fixed message the caller is shown. */
  constructor() {
    super('The server is not a Bitbucket Data Center server');
  }
}
