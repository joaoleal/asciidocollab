import { RemoteHostNotAllowedError } from './remote-host-not-allowed';

/**
 * Raised when a host on the git egress allowlist resolves to a private network address and the
 * administrator has not listed it as an internal server. Told apart from a host missing from the
 * allowlist because the fix differs: the host is already allowed, it only needs the internal
 * listing. Carries no host or address detail.
 */
export class RemoteHostPrivateAddressError extends RemoteHostNotAllowedError {
  readonly name: string = 'RemoteHostPrivateAddressError';
}
