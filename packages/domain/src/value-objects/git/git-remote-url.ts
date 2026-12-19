/**
 * An `https://` URL or a scp-style `git@host:path` reference, with no whitespace and none of the shell
 * metacharacters (`;`, `|`, `&`, backticks, `$`) an argument-injection attempt would need. Plain
 * `http://` is accepted for this machine's own loopback only, where nothing crosses a network.
 */
const GIT_REMOTE_URL = /^(?:https:\/\/|http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/|git@)[^\s;|&`$]+$/;

/**
 * The authority of a URL with a scheme (everything between `://` and the path), when it holds an `@`:
 * what comes before that is a user name, a password, or both.
 */
const USERINFO = /^[a-z][a-z\d+.-]*:\/\/[^/?#]*@/i;

/**
 * Whether a remote URL carries a user name or password (`https://user:token@host/...`). A credential
 * reaches git only through `GIT_ASKPASS`; in the URL it would be stored with the repository link,
 * written to `.git/config` and shown to every member. The scp-style `git@host:path` names no secret
 * (SSH's fixed account) and is not counted.
 *
 * @param remoteUrl - The remote URL as the caller supplied it.
 * @returns True when the URL names a user or a password.
 */
export function gitRemoteUrlCarriesCredentials(remoteUrl: string): boolean {
  return USERINFO.test(remoteUrl);
}

/**
 * Whether a remote URL is one the application will hand to git. Every remote operation sends the
 * connection's token, so a remote reached over plain HTTP would give it to anybody on the way.
 *
 * A URL carrying a user name or password never passes (see {@link gitRemoteUrlCarriesCredentials}).
 *
 * A loopback URL only passes this check, not the git worker's egress policy: that one refuses
 * loopback unless its development-only setting names the host, and the worker does not start with that
 * setting in production.
 *
 * @param remoteUrl - The remote URL as the caller supplied it.
 * @returns True when the URL has an accepted form.
 */
export function isValidGitRemoteUrl(remoteUrl: string): boolean {
  return GIT_REMOTE_URL.test(remoteUrl) && !gitRemoteUrlCarriesCredentials(remoteUrl);
}
