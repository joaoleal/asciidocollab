import { RemoteHostNotAllowedError } from './remote-host-not-allowed';

/**
 * Raised when a user-supplied Bitbucket Data Center server resolves to an address the server never
 * contacts on a user's behalf — loopback, link-local (cloud metadata), unspecified, multicast, or a
 * network the administrator fenced off. Carries no host or address detail.
 */
export class RemoteAddressNotPermittedError extends RemoteHostNotAllowedError {
  readonly name: string = 'RemoteAddressNotPermittedError';
}
