/**
 * Derives the Large File Storage transfer endpoint from the ALREADY egress-validated origin remote
 * URL, replicating `git-lfs`'s own default for an https/http remote: the repository URL (given a
 * `.git` suffix if it lacks one) plus `/info/lfs`. Pinning this value with a highest-precedence
 * command-line `-c lfs.url=<endpoint>` on every networked `git lfs` call is what stops a cloned
 * repo's attacker-controlled `.lfsconfig` (or an `lfs.url` smuggled into `.git/config`) from
 * redirecting the transfer — and the out-of-band credential — to an internal or otherwise
 * disallowed host. Because it reproduces git-lfs's default endpoint, an honest repository's LFS
 * transfer is unchanged; only a repo trying to override the endpoint is neutralized.
 *
 * @param remoteUrl - The origin remote URL, already checked against the egress allowlist.
 * @returns The LFS endpoint URL to pin, always on the same host as `remoteUrl`.
 */
export function deriveLfsEndpoint(remoteUrl: string): string {
  let trailingSlashesEnd = remoteUrl.length;
  while (trailingSlashesEnd > 0 && remoteUrl[trailingSlashesEnd - 1] === '/') trailingSlashesEnd -= 1;
  const withoutTrailingSlashes = remoteUrl.slice(0, trailingSlashesEnd);
  const base = withoutTrailingSlashes.endsWith('.git')
    ? withoutTrailingSlashes
    : `${withoutTrailingSlashes}.git`;
  return `${base}/info/lfs`;
}

/**
 * The command-line config that fixes where git-lfs may transfer objects for one remote operation:
 * the given endpoint for downloads AND uploads (`lfs.pushurl` outranks `lfs.url` for an upload, so
 * both are pinned), and how it authenticates there. Command-line `-c` outranks every other source
 * git-lfs reads, `.lfsconfig` included, and git-lfs consults `lfs.url`/`lfs.pushurl` before any
 * `remote.<name>.lfsurl`/`lfspushurl`, so a repository cannot send a transfer, or the credential that
 * rides with it, anywhere else; pinning the endpoint's `access` keeps a repository from switching its
 * authentication mode either.
 *
 * @param endpoint - The LFS endpoint the operation may use.
 * @param access - `basic` to present the operation's credential, or `none` for the gateway, which
 *   presents it to the server itself.
 * @returns The `key=value` entries to pass as `GitCommandSpec.config`.
 */
export function lfsEndpointConfig(endpoint: string, access: 'basic' | 'none'): readonly string[] {
  return [`lfs.url=${endpoint}`, `lfs.pushurl=${endpoint}`, `lfs.${endpoint}.access=${access}`];
}
