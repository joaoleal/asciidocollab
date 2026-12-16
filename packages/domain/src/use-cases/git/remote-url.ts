/**
 * A remote URL the git use cases accept: either an `http(s)://` URL or a scp-style `git@host:path`
 * reference, neither containing whitespace or the shell metacharacters (`;`, `|`, `&`, backticks,
 * `$(`) an argument-injection attempt against the eventual `git` invocation would need. A
 * defense-in-depth check at the domain boundary — the route schema and the git-worker runner (its
 * egress allowlist and SSRF guard) each validate independently before the value reaches `git`.
 */
const VALID_REMOTE_URL_PATTERN = /^(?:https?:\/\/|git@)[^\s;|&`$]+$/;

/**
 * Reports whether a remote URL has a shape the git use cases will hand to the runner.
 *
 * @param remoteUrl - The remote URL as the caller supplied it.
 * @returns True when the URL is an `http(s)://` or `git@` reference free of shell metacharacters.
 */
export function isValidGitRemoteUrl(remoteUrl: string): boolean {
  return VALID_REMOTE_URL_PATTERN.test(remoteUrl);
}
