import { RemoteHostNotAllowedError } from './remote-host-not-allowed';

/**
 * Raised when a Bitbucket Data Center server is not on the administrator's egress allowlist and the
 * administrator has turned off user-supplied Data Center servers, so only an administrator can make
 * it reachable.
 */
export class UserDataCenterServersDisabledError extends RemoteHostNotAllowedError {
  readonly name: string = 'UserDataCenterServersDisabledError';
}
