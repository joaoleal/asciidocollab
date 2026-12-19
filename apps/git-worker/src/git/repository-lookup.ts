import type { ProviderApiClient } from '../webhooks/provider-api-client.js';
import { withoutTrailingSlashes } from '../webhooks/remote-locator.js';

/**
 * What a provider's REST API says about a repository a git probe could not authenticate to:
 * `missing` when it answers 404 — the token was accepted, and no repository it can see is at the
 * URL — and `unknown` for every other answer, which leaves the git probe's reading in place.
 */
export type RepositoryLookupAnswer = 'missing' | 'unknown';

/**
 * Asks a provider's REST API about the repository a refused git probe named. Some providers answer
 * git's smart-HTTP with 401 for a repository that does not exist, even to a valid token — Bitbucket
 * Cloud does — so from git alone "the token was rejected" and "there is no such repository" look the
 * same. The REST API tells them apart: 401 for a token it refuses, 404 for a repository the token
 * cannot see.
 */
export interface RepositoryLookup {
  /**
   * Asks the API of the provider hosting `remoteUrl` whether the repository exists for this token.
   *
   * @param remoteUrl - The repository's git remote URL.
   * @param token - The token the git probe presented. Never logged.
   * @returns `missing` only on the provider's explicit 404; `unknown` otherwise, including when no
   *   provider's API addresses the remote or the call fails.
   */
  lookUp(remoteUrl: string, token: string): Promise<RepositoryLookupAnswer>;
}

/** Where one provider's REST API describes a repository, for the remotes that provider hosts. */
export interface RepositoryLocator {
  /**
   * Places the repository in the provider's REST API.
   *
   * @param remoteUrl - The repository's git remote URL.
   * @returns The URL of the repository in the provider's REST API, or null when the remote is not
   *   one of this provider's.
   */
  repositoryApiUrl(remoteUrl: string): string | null;
}

/**
 * Bitbucket Cloud: `GET /2.0/repositories/{workspace}/{repo_slug}`, for remotes on `bitbucket.org`.
 * The token goes as a Bearer token, as for the webhook calls.
 *
 * @param apiUrl - The API base for bitbucket.org remotes (`ASCIIDOCOLLAB_GIT_WEBHOOK_BITBUCKET_API_URL`).
 * @param host - The git host whose remotes this API describes.
 * @returns A locator that answers only for remotes on `host` naming `workspace/repository`.
 */
export function bitbucketCloudRepositoryLocator(apiUrl: string, host = 'bitbucket.org'): RepositoryLocator {
  return {
    repositoryApiUrl(remoteUrl) {
      let url: URL;
      try {
        url = new URL(remoteUrl);
      } catch {
        return null;
      }
      if (url.hostname.toLowerCase() !== host.toLowerCase()) return null;
      const segments = url.pathname.split('/').filter((segment) => segment !== '');
      if (segments.length !== 2) return null;
      const [workspace, repository] = segments.map((segment) => decodedSegment(segment));
      const slug = repository?.replace(/\.git$/i, '') ?? '';
      if (workspace === null || slug === '') return null;
      return `${withoutTrailingSlashes(apiUrl)}/repositories/${encodeURIComponent(workspace)}/${encodeURIComponent(slug)}`;
    },
  };
}

/** A URL path segment as the user wrote it, or null when its escapes are malformed. */
function decodedSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/**
 * Builds the lookup over every provider that needs one. The call goes through the provider API
 * client, so it is under the same egress allowlist and address checks as the webhook calls.
 *
 * @param locators - The providers whose REST API can tell a missing repository from a bad token.
 * @param client - Sends the call.
 * @returns A lookup asking the first provider whose locator addresses the remote.
 */
export function createRepositoryLookup(locators: readonly RepositoryLocator[], client: ProviderApiClient): RepositoryLookup {
  return {
    async lookUp(remoteUrl, token) {
      for (const locator of locators) {
        const url = locator.repositoryApiUrl(remoteUrl);
        if (url === null) continue;
        const response = await client.send({ method: 'GET', url, remoteUrl, token, serverUrl: null });
        return response.kind === 'answered' && response.status === 404 ? 'missing' : 'unknown';
      }
      return 'unknown';
    },
  };
}
