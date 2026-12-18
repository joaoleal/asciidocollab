import {
  hooksFromListing,
  idMember,
  nextLinkFromHeader,
  objectMember,
  withQueryParameter,
  type HooksLocationCandidate,
  type ProviderWebhookApi,
} from './provider-webhook-registrar.js';
import { locateRemote, pathSegment, withoutTrailingSlashes } from './remote-locator.js';

/** The description each created webhook carries, so a repository admin can tell what it is for. */
const WEBHOOK_DESCRIPTION = 'AsciiDoCollab live updates';

/** The GitHub REST API version these calls are written against. */
const GITHUB_API_VERSION = '2022-11-28';

/**
 * GitHub: `POST /repos/{owner}/{repo}/hooks` with a `web` hook subscribed to `push`, JSON deliveries
 * and the secret GitHub signs them with; the answer's `id` deletes it via
 * `DELETE /repos/{owner}/{repo}/hooks/{hook_id}`. Remotes on github.com use the configured API URL;
 * any other host is GitHub Enterprise Server, whose API is `<host>/api/v3`. Needs the classic
 * `admin:repo_hook` scope (or `write:repo_hook` to create) or the fine-grained "Webhooks: write"
 * repository permission.
 *
 * @param githubApiUrl - The API base for github.com remotes.
 * @returns GitHub's webhook API description.
 */
export function githubWebhookApi(githubApiUrl: string): ProviderWebhookApi {
  return {
    hooksUrl(remoteUrl) {
      const location = locateRemote(remoteUrl);
      if (location?.segments.length !== 2) return null;
      const base = location.host === 'github.com' ? withoutTrailingSlashes(githubApiUrl) : `${location.origin}/api/v3`;
      const [owner, repository] = location.segments;
      return `${base}/repos/${pathSegment(owner)}/${pathSegment(repository)}/hooks`;
    },
    hookUrl: (hooksUrl, providerHookId) => `${hooksUrl}/${pathSegment(providerHookId)}`,
    registrationBody: (callbackUrl, secret) => ({
      name: 'web',
      active: true,
      events: ['push'],
      config: { url: callbackUrl, content_type: 'json', secret, insecure_ssl: '0' },
    }),
    hookIdFrom: (body) => idMember(body, 'id'),
    // `GET /repos/{owner}/{repo}/hooks`: an array; `per_page` is at most 100. The delivery URL is
    // `config.url` (the top-level `url` is the hook's own API URL).
    listUrl: (hooksUrl) => `${hooksUrl}?per_page=100`,
    listedHooks: (body) => hooksFromListing(body, 'id', (hook) => objectMember(objectMember(hook, 'config'), 'url')),
    // Further pages are announced in the `Link` header's `rel="next"`.
    nextListUrl: (_currentUrl, page) => nextLinkFromHeader(page.headers),
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': GITHUB_API_VERSION },
  };
}

/**
 * GitLab (GitLab.com or self-managed): `POST /api/v4/projects/:id/hooks`, the project addressed by
 * its URL-encoded full path, subscribed to push events only, with the secret GitLab echoes back in
 * `X-Gitlab-Token`; the answer's `id` deletes it via `DELETE /api/v4/projects/:id/hooks/:hook_id`.
 * Needs the Maintainer role and the `api` token scope (`write_repository` cannot use the API). A GitLab
 * served under a sub-path is found by asking each possible split of the remote's path for its project.
 *
 * @returns GitLab's webhook API description.
 */
export function gitlabWebhookApi(): ProviderWebhookApi {
  return {
    hooksUrl(remoteUrl) {
      const location = locateRemote(remoteUrl);
      if (location === null || location.segments.length < 2) return null;
      return `${location.origin}/api/v4/projects/${pathSegment(location.segments.join('/'))}/hooks`;
    },
    // A self-managed GitLab may be served under a sub-path (its `relative_url_root`):
    // `https://host/gitlab/group/project.git` is project `group/project` of the API at
    // `https://host/gitlab/api/v4`. The URL alone cannot tell a sub-path from a top-level group, so
    // every split that leaves a namespace and a project is a candidate, the root first.
    hooksUrlCandidates(remoteUrl) {
      const location = locateRemote(remoteUrl);
      if (location === null || location.segments.length < 2) return [];
      const candidates: HooksLocationCandidate[] = [];
      for (let split = 0; split <= location.segments.length - 2; split += 1) {
        const subPath = location.segments.slice(0, split).map((segment) => `/${pathSegment(segment)}`).join('');
        const projectUrl = `${location.origin}${subPath}/api/v4/projects/${pathSegment(location.segments.slice(split).join('/'))}`;
        candidates.push({ hooksUrl: `${projectUrl}/hooks`, projectUrl });
      }
      return candidates;
    },
    hookUrl: (hooksUrl, providerHookId) => `${hooksUrl}/${pathSegment(providerHookId)}`,
    registrationBody: (callbackUrl, secret) => ({
      url: callbackUrl,
      token: secret,
      push_events: true,
      tag_push_events: false,
      merge_requests_events: false,
      issues_events: false,
      note_events: false,
      pipeline_events: false,
      enable_ssl_verification: true,
      description: WEBHOOK_DESCRIPTION,
    }),
    hookIdFrom: (body) => idMember(body, 'id'),
    // `GET /projects/:id/hooks`: an array of hooks, each with `id` and `url`.
    listUrl: (hooksUrl) => `${hooksUrl}?per_page=100`,
    listedHooks: (body) => hooksFromListing(body, 'id', (hook) => objectMember(hook, 'url')),
    // The `Link` header's `rel="next"`, or — when a large listing omits it — the `x-next-page` number
    // (empty on the last page).
    nextListUrl(currentUrl, page) {
      const linked = nextLinkFromHeader(page.headers);
      if (linked !== null) return linked;
      const nextPage = page.headers['x-next-page'] ?? '';
      return /^[1-9]\d*$/.test(nextPage) ? withQueryParameter(currentUrl, 'page', nextPage) : null;
    },
  };
}

/**
 * Bitbucket Cloud: `POST /2.0/repositories/{workspace}/{repo_slug}/hooks` subscribed to
 * `repo:push`, with the secret Bitbucket signs deliveries with; the answer's `uuid` deletes it via
 * `DELETE …/hooks/{uid}`. Needs the `webhook` scope (API tokens: `read:webhook:bitbucket` to list
 * and look hooks up, `write:webhook:bitbucket` to create them, `delete:webhook:bitbucket` to remove
 * them). Every token kind is sent as a Bearer token: repository, project and workspace access tokens
 * and OAuth tokens only take Bearer, and Atlassian account API tokens accept it too — "Bearer
 * authentication removes the need to provide the Atlassian email tied to the API token"
 * (https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/) — so no account email is
 * ever needed or stored.
 *
 * @param bitbucketApiUrl - The API base for bitbucket.org remotes.
 * @returns Bitbucket Cloud's webhook API description.
 */
export function bitbucketCloudWebhookApi(bitbucketApiUrl: string): ProviderWebhookApi {
  return {
    hooksUrl(remoteUrl) {
      const location = locateRemote(remoteUrl);
      if (location?.segments.length !== 2) return null;
      const [workspace, repository] = location.segments;
      return `${withoutTrailingSlashes(bitbucketApiUrl)}/repositories/${pathSegment(workspace)}/${pathSegment(repository)}/hooks`;
    },
    hookUrl: (hooksUrl, providerHookId) => `${hooksUrl}/${pathSegment(providerHookId)}`,
    registrationBody: (callbackUrl, secret) => ({
      description: WEBHOOK_DESCRIPTION,
      url: callbackUrl,
      active: true,
      events: ['repo:push'],
      secret,
    }),
    hookIdFrom: (body) => idMember(body, 'uuid'),
    // `GET …/hooks`: a `paginated_webhook_subscriptions` page, hooks in `values` (`uuid`, `url`);
    // `pagelen` is at most 100.
    listUrl: (hooksUrl) => `${hooksUrl}?pagelen=100`,
    listedHooks: (body) => hooksFromListing(body, 'uuid', (hook) => objectMember(hook, 'url')),
    // Every page but the last carries the absolute URL of the next one in `next`.
    nextListUrl(_currentUrl, page) {
      const next = objectMember(page.body, 'next');
      return typeof next === 'string' && next.length > 0 ? next : null;
    },
  };
}

/**
 * Bitbucket Data Center: clone URLs are `<base>/scm/<projectKey>/<slug>.git`, where `<base>` may
 * carry a context path. `POST <base>/rest/api/latest/projects/{key}/repos/{slug}/webhooks`
 * subscribed to `repo:refs_changed`, with `configuration.secret` signing deliveries; the answer's
 * `id` deletes it via `DELETE …/webhooks/{id}`. Needs repository admin permission (a repository or
 * project HTTP access token with admin permission, or a personal token of a repository admin).
 *
 * @returns Bitbucket Data Center's webhook API description.
 */
export function bitbucketDataCenterWebhookApi(): ProviderWebhookApi {
  return {
    hooksUrl(remoteUrl) {
      const location = locateRemote(remoteUrl);
      if (location === null) return null;
      const scm = location.segments.lastIndexOf('scm');
      if (scm === -1 || location.segments.length !== scm + 3) return null;
      const contextPath = location.segments.slice(0, scm).map((segment) => `/${pathSegment(segment)}`).join('');
      const projectKey = location.segments[scm + 1];
      const slug = location.segments[scm + 2];
      return `${location.origin}${contextPath}/rest/api/latest/projects/${pathSegment(projectKey)}/repos/${pathSegment(slug)}/webhooks`;
    },
    hookUrl: (hooksUrl, providerHookId) => `${hooksUrl}/${pathSegment(providerHookId)}`,
    registrationBody: (callbackUrl, secret) => ({
      name: WEBHOOK_DESCRIPTION,
      url: callbackUrl,
      active: true,
      events: ['repo:refs_changed'],
      configuration: { secret },
    }),
    hookIdFrom: (body) => idMember(body, 'id'),
    // `GET …/webhooks`: a paged answer, hooks in `values` (`id`, `url`); `limit` sets the page size.
    listUrl: (hooksUrl) => `${hooksUrl}?limit=100`,
    listedHooks: (body) => hooksFromListing(body, 'id', (hook) => objectMember(hook, 'url')),
    // `isLastPage: false` with the offset of the next page in `nextPageStart`, asked for as `start`.
    nextListUrl(currentUrl, page) {
      if (objectMember(page.body, 'isLastPage') !== false) return null;
      const start = objectMember(page.body, 'nextPageStart');
      return typeof start === 'number' && Number.isSafeInteger(start) && start >= 0
        ? withQueryParameter(currentUrl, 'start', String(start))
        : null;
    },
  };
}
