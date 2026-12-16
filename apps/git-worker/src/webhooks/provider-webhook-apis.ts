import { idMember, type ProviderWebhookApi } from './provider-webhook-registrar.js';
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
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': GITHUB_API_VERSION },
  };
}

/**
 * GitLab (GitLab.com or self-managed): `POST /api/v4/projects/:id/hooks`, the project addressed by
 * its URL-encoded full path, subscribed to push events only, with the secret GitLab echoes back in
 * `X-Gitlab-Token`; the answer's `id` deletes it via `DELETE /api/v4/projects/:id/hooks/:hook_id`.
 * Needs the Maintainer role and the `api` token scope (`write_repository` cannot use the API).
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
  };
}

/**
 * Bitbucket Cloud: `POST /2.0/repositories/{workspace}/{repo_slug}/hooks` subscribed to
 * `repo:push`, with the secret Bitbucket signs deliveries with; the answer's `uuid` deletes it via
 * `DELETE …/hooks/{uid}`. Needs the `webhook` scope (API tokens: `read:webhook:bitbucket`,
 * `write:webhook:bitbucket`, and `delete:webhook:bitbucket` to remove it) and a token sent as a
 * Bearer token — a repository, project or workspace access token, or an OAuth token.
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
  };
}
