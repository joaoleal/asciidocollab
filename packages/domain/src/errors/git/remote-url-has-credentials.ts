import { RemoteHostNotAllowedError } from './remote-host-not-allowed';

/**
 * Raised when a remote URL carries a user name or password (`https://user:token@host/...`). A
 * credential reaches git only through `GIT_ASKPASS`: one in the URL would be stored with the
 * repository link, written to `.git/config` and shown back to every member. Like
 * {@link RemoteRequiresHttpsError} the user can fix it, by giving the address alone and the token in
 * its own field. Its message never repeats the URL.
 */
export class RemoteUrlHasCredentialsError extends RemoteHostNotAllowedError {
  readonly name: string = 'RemoteUrlHasCredentialsError';
}
