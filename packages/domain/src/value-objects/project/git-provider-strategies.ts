import { normalizeDataCenterServerUrl } from './data-center-server-url';

/**
 * Everything the domain knows that differs between git hosting providers, gathered per provider in
 * one place rather than branched on by name wherever it is needed. A new provider-specific concern
 * (for example webhook verification) is added as a member here and implemented once per provider.
 */
export interface GitProviderStrategy {
  /** The stored/wire provider name, e.g. `'bitbucket-datacenter'`. */
  readonly name: string;
  /** The human-readable provider name, e.g. `'Bitbucket Data Center'`. */
  readonly displayName: string;
  /** Whether a connection may carry the ACCOUNT username the token belongs to. */
  readonly acceptsAccountUsername: boolean;
  /**
   * The username git presents with the access token on an HTTP Basic challenge.
   *
   * @param accountUsername - The validated, non-blank account username stored with the credential,
   *   or null. Only consulted by a strategy that {@link GitProviderStrategy.acceptsAccountUsername}.
   * @returns The username to present.
   */
  credentialUsername(accountUsername: string | null): string;
  /**
   * Whether a connection names the self-hosted server its repository lives on. Only such a provider
   * can have its server reached without an administrator allowlisting it (see `serverUrlFor`).
   */
  readonly requiresServerUrl: boolean;
  /**
   * Validates and normalizes the server base URL a connection supplied.
   *
   * @param rawServerUrl - The server base URL as entered, or absent.
   * @param remoteUrl - The repository URL the connection uses; must live under the server.
   * @returns The normalized server base URL, or null for a provider that takes none (any value
   *   supplied is ignored).
   * @throws {ValidationError} When a provider that requires one gets a missing or malformed server
   *   URL, or a repository URL outside it.
   */
  serverUrlFor(rawServerUrl: string | null | undefined, remoteUrl: string): string | null;
}

/**
 * Builds a strategy whose token alone identifies the account, so git is always handed the same
 * documented placeholder username.
 */
function fixedUsernameStrategy(name: string, displayName: string, tokenUsername: string): GitProviderStrategy {
  return {
    name,
    displayName,
    acceptsAccountUsername: false,
    credentialUsername: () => tokenUsername,
    requiresServerUrl: false,
    serverUrlFor: () => null,
  };
}

/**
 * GitHub: `x-access-token` is the documented username for installation and OAuth tokens over HTTPS,
 * and a personal access token is accepted with it too.
 */
const GITHUB: GitProviderStrategy = fixedUsernameStrategy('github', 'GitHub', 'x-access-token');

/**
 * GitLab: the username is not validated for a token; `oauth2` is the value GitLab documents for an
 * OAuth token, and works for a personal/project access token as well.
 */
const GITLAB: GitProviderStrategy = fixedUsernameStrategy('gitlab', 'GitLab', 'oauth2');

/**
 * Bitbucket Cloud (bitbucket.org), stored under its original name `bitbucket`. `x-token-auth` is
 * documented for API tokens, repository/project/workspace access tokens, and OAuth access tokens.
 */
const BITBUCKET_CLOUD: GitProviderStrategy = fixedUsernameStrategy('bitbucket', 'Bitbucket Cloud', 'x-token-auth');

/**
 * Bitbucket Data Center (self-hosted). A project or repository HTTP access token must be presented
 * with the username `x-token-auth`; a PERSONAL HTTP access token stands in for its owner's password,
 * so it is presented with that account's username. Every connection names its server's base URL,
 * and the repository must be an `/scm/` clone URL under it.
 */
const BITBUCKET_DATA_CENTER: GitProviderStrategy = {
  name: 'bitbucket-datacenter',
  displayName: 'Bitbucket Data Center',
  acceptsAccountUsername: true,
  credentialUsername: (accountUsername) => accountUsername ?? 'x-token-auth',
  requiresServerUrl: true,
  serverUrlFor: normalizeDataCenterServerUrl,
};

/** Every supported provider's strategy, in the order providers are offered. */
export const GIT_PROVIDER_STRATEGIES: readonly GitProviderStrategy[] = [
  GITHUB,
  GITLAB,
  BITBUCKET_CLOUD,
  BITBUCKET_DATA_CENTER,
];

/**
 * Looks up a provider's strategy by its stored name.
 *
 * @param name - The stored/wire name to look up, e.g. `'bitbucket'`.
 * @returns The provider's strategy, or undefined for a name no provider has.
 */
export function findGitProviderStrategy(name: string): GitProviderStrategy | undefined {
  return GIT_PROVIDER_STRATEGIES.find((strategy) => strategy.name === name);
}
