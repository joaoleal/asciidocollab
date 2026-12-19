import { RemoteHostNotAllowedError } from './remote-host-not-allowed';

/**
 * Raised when a connection's remote has a plain `http://` address, which the server never contacts: the
 * access token would travel unencrypted. Unlike the other refusals of this family the user can fix it, by
 * connecting the repository with its `https://` address.
 */
export class RemoteRequiresHttpsError extends RemoteHostNotAllowedError {
  readonly name: string = 'RemoteRequiresHttpsError';
}
