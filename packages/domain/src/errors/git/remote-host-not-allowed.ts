import { RepositoryUnreachableError } from './repository-unreachable';

/**
 * Raised when the server refuses to contact a remote at all because its network egress policy
 * forbids the remote's host — the host is not on the git egress allowlist, or it resolves to a
 * private/loopback/link-local address. A narrower {@link RepositoryUnreachableError}: the remote is
 * unreachable *from this server* by policy, which is something an administrator can change and the
 * user cannot fix by retyping the URL or token. It stays a subclass so every caller that already
 * handles an unreachable remote keeps handling this one, while those that can say something more
 * useful check for it first.
 *
 * Carries no host or address detail (Security Constitution): the resolved address in particular
 * must never reach the caller. A client that wants to name the host derives it from the URL it
 * submitted itself.
 */
export class RemoteHostNotAllowedError extends RepositoryUnreachableError {
  readonly name: string = 'RemoteHostNotAllowedError';

  /** Builds the refusal with the fixed message the caller is shown. */
  constructor() {
    super('The remote repository host is not allowed by the server');
  }
}
