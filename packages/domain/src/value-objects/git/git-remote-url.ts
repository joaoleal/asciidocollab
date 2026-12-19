/**
 * An `https://` URL or a scp-style `git@host:path` reference, with no whitespace and none of the shell
 * metacharacters (`;`, `|`, `&`, backticks, `$`) an argument-injection attempt would need. Plain
 * `http://` is accepted for this machine's own loopback only, where nothing crosses a network.
 */
const GIT_REMOTE_URL = /^(?:https:\/\/|http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/|git@)[^\s;|&`$]+$/;

/**
 * Whether a remote URL is one the application will hand to git. Every remote operation sends the
 * connection's token, so a remote reached over plain HTTP would give it to anybody on the way.
 *
 * A loopback URL only passes this check, not the git worker's egress policy: that one refuses
 * loopback unless its development-only setting names the host, and the worker does not start with that
 * setting in production.
 *
 * @param remoteUrl - The remote URL as the caller supplied it.
 * @returns True when the URL has an accepted form.
 */
export function isValidGitRemoteUrl(remoteUrl: string): boolean {
  return GIT_REMOTE_URL.test(remoteUrl);
}
