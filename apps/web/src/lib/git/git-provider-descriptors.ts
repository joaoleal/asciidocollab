/**
 * Everything the git connect/import/initialize/rotate forms need to know about one hosting provider,
 * kept in a single per-provider descriptor rather than in parallel maps scattered across the dialogs:
 * its display name, brand mark, URL placeholder, token guide, whether it takes an account username,
 * and how to recognize one of its remote URLs. Adding a provider means adding one descriptor here.
 *
 * This is the presentation counterpart of the domain's provider strategy (which owns the credential
 * username git authenticates with); the web never imports the domain, so the two agree through the
 * shared `GitProvider` union and `GIT_PROVIDERS_ACCEPTING_ACCOUNT_USERNAME`.
 */
import type { GitProvider } from '@asciidocollab/shared';

/** Where a provider documents creating the credential the forms ask for. */
export interface GitProviderTokenGuide {
  /** The provider's official page for creating the token. */
  readonly href: string;
  /** The link's own words — "{Provider}'s guide", so the sentence reads "Read GitHub's guide". */
  readonly label: string;
}

/** The optional account-username field a provider shows next to its token. */
export interface GitProviderAccountUsernameField {
  /** The field's visible label. */
  readonly label: string;
  /** One sentence under the field saying when to fill it in and when to leave it blank. */
  readonly hint: string;
}

/** The server base URL field a self-hosted provider shows, since its server can live anywhere. */
export interface GitProviderServerUrlField {
  /** The field's visible label. */
  readonly label: string;
  /** One sentence under the field saying what to enter. */
  readonly hint: string;
  /** An example base URL in the provider's own shape. */
  readonly placeholder: string;
  /**
   * Reads the server base out of a typed clone URL, to pre-fill the field.
   *
   * @param remoteUrl - The remote URL as typed.
   * @returns The base URL the clone URL sits under, or null when it is not a clone URL of this shape.
   */
  readonly suggestFromRemoteUrl: (remoteUrl: string) => string | null;
}

/** A remote URL broken into the two parts provider recognition looks at. */
interface RemoteLocation {
  /** Lower-cased host name, without user info or port. */
  readonly host: string;
  /** The path's non-empty segments, in order. */
  readonly segments: readonly string[];
}

/** One provider's presentation and recognition rules. */
export interface GitProviderDescriptor {
  /** The wire identifier sent to the server. */
  readonly provider: GitProvider;
  /** The name shown on the provider radio and in "Connect with …". */
  readonly label: string;
  /** Simple Icons `<path d>` for the brand mark (unmodified, 24×24 viewBox). */
  readonly iconPath: string;
  /** An example clone URL in this provider's own shape. */
  readonly remoteUrlPlaceholder: string;
  /** The token input's placeholder, naming the kind of token this provider issues. */
  readonly tokenPlaceholder: string;
  /** Where to create that token. */
  readonly tokenGuide: GitProviderTokenGuide;
  /** The account-username field, or null when git needs no username from the user for this provider. */
  readonly accountUsername: GitProviderAccountUsernameField | null;
  /** The server base URL field, or null for a provider whose server is fixed. */
  readonly serverUrl: GitProviderServerUrlField | null;
  /**
   * One sentence naming what a token and account need for the server to register a push webhook on
   * this provider — shown when live updates fell back to polling for lack of permission.
   */
  readonly webhookPermissionHint: string;
  /**
   * The provider's single public SaaS host, or null for a self-hosted product that lives anywhere.
   * Also tells a self-hosted recognizer which hosts can never be it.
   */
  readonly publicHost: string | null;
  /**
   * Whether a remote URL unmistakably belongs to this provider.
   *
   * @param location - The URL's host and path segments.
   * @param publicHosts - Every provider's public SaaS host, so a self-hosted rule can exclude them.
   * @returns True when the URL is this provider's.
   */
  readonly recognizes: (location: RemoteLocation, publicHosts: ReadonlySet<string>) => boolean;
}

const BITBUCKET_ICON_PATH =
  'M.778 1.213a.768.768 0 00-.768.892l3.263 19.81c.084.5.515.868 1.022.873H19.95a.772.772 0 00.77-.646l3.27-20.03a.768.768 0 00-.768-.891zM14.52 15.53H9.522L8.17 8.466h7.561z';

/** Recognizes a provider by its public host alone. */
function onPublicHost(host: string): GitProviderDescriptor['recognizes'] {
  return (location) => location.host === host;
}

/**
 * Bitbucket Data Center serves git over HTTPS at `/scm/<project>/<repo>`, below an optional context
 * path (`https://host:7990/bitbucket/scm/…`). An `scm` segment followed by a project and a repository,
 * on a host that is not any provider's public SaaS host, is that shape and nothing else's.
 */
function looksLikeDataCenterClonePath(location: RemoteLocation, publicHosts: ReadonlySet<string>): boolean {
  if (publicHosts.has(location.host)) return false;
  const scmIndex = location.segments.indexOf('scm');
  return scmIndex !== -1 && location.segments.length - scmIndex - 1 >= 2;
}

/**
 * The base a Data Center HTTPS clone URL sits under: everything before its `/scm/<project>/<repo>`
 * tail, with the default port and the user info dropped — the same value the server derives and
 * checks, so a pre-filled field is one the server accepts.
 */
function dataCenterServerUrlFromCloneUrl(remoteUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(remoteUrl.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname === '') return null;
  const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
  const scmIndex = segments.lastIndexOf('scm');
  if (scmIndex === -1 || segments.length - scmIndex - 1 !== 2) return null;
  const contextPath = segments.slice(0, scmIndex).map((segment) => `/${segment}`).join('');
  return `https://${url.host}${contextPath}`;
}

/**
 * Each provider's descriptor. Token guides verified against the providers' own documentation:
 *  - GitHub → personal access tokens.
 *  - GitLab → personal access tokens (read_repository + write_repository).
 *  - Bitbucket Cloud → API tokens, the replacement for App passwords.
 *  - Bitbucket Data Center → HTTP access tokens (personal, project or repository). A personal token
 *    authenticates as its owner, so git needs the owner's username; a project or repository token
 *    authenticates with a fixed username the server supplies itself.
 */
export const GIT_PROVIDER_DESCRIPTORS: Readonly<Record<GitProvider, GitProviderDescriptor>> = {
  github: {
    provider: 'github',
    label: 'GitHub',
    iconPath:
      'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12',
    remoteUrlPlaceholder: 'https://github.com/org/repo.git',
    tokenPlaceholder: 'Personal access token',
    tokenGuide: {
      href: 'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens',
      label: "GitHub's guide",
    },
    accountUsername: null,
    serverUrl: null,
    webhookPermissionHint:
      'Live updates need admin rights on the repository and a token that can manage its webhooks: a classic token with the admin:repo_hook scope, or a fine-grained token with Webhooks read and write access.',
    publicHost: 'github.com',
    recognizes: onPublicHost('github.com'),
  },
  gitlab: {
    provider: 'gitlab',
    label: 'GitLab',
    iconPath:
      'm23.6004 9.5927-.0337-.0862L20.3.9814a.851.851 0 0 0-.3362-.405.8748.8748 0 0 0-.9997.0539.8748.8748 0 0 0-.29.4399l-2.2055 6.748H7.5375l-2.2057-6.748a.8573.8573 0 0 0-.29-.4412.8748.8748 0 0 0-.9997-.0537.8585.8585 0 0 0-.3362.4049L.4332 9.5015l-.0325.0862a6.0657 6.0657 0 0 0 2.0119 7.0105l.0113.0087.03.0213 4.976 3.7264 2.462 1.8633 1.4995 1.1321a1.0085 1.0085 0 0 0 1.2197 0l1.4995-1.1321 2.4619-1.8633 5.006-3.7489.0125-.01a6.0682 6.0682 0 0 0 2.0094-7.003z',
    remoteUrlPlaceholder: 'https://gitlab.com/group/project.git',
    tokenPlaceholder: 'Personal access token',
    tokenGuide: {
      href: 'https://docs.gitlab.com/user/profile/personal_access_tokens/',
      label: "GitLab's guide",
    },
    accountUsername: null,
    serverUrl: null,
    webhookPermissionHint:
      'Live updates need the Maintainer or Owner role on the project and a token with the api scope.',
    publicHost: 'gitlab.com',
    recognizes: onPublicHost('gitlab.com'),
  },
  bitbucket: {
    provider: 'bitbucket',
    label: 'Bitbucket Cloud',
    iconPath: BITBUCKET_ICON_PATH,
    remoteUrlPlaceholder: 'https://bitbucket.org/workspace/repo.git',
    tokenPlaceholder: 'API token or access token',
    tokenGuide: {
      href: 'https://support.atlassian.com/bitbucket-cloud/docs/create-an-api-token/',
      label: "Bitbucket Cloud's guide",
    },
    accountUsername: null,
    serverUrl: null,
    webhookPermissionHint:
      'Live updates need a repository or workspace access token with the Webhooks read and write permission; API tokens tied to your Atlassian account are not used for webhooks.',
    publicHost: 'bitbucket.org',
    recognizes: onPublicHost('bitbucket.org'),
  },
  'bitbucket-datacenter': {
    provider: 'bitbucket-datacenter',
    label: 'Bitbucket Data Center',
    iconPath: BITBUCKET_ICON_PATH,
    remoteUrlPlaceholder: 'https://bitbucket.example.com/scm/project/repo.git',
    tokenPlaceholder: 'HTTP access token',
    tokenGuide: {
      href: 'https://confluence.atlassian.com/bitbucketserver/http-access-tokens-939515499.html',
      label: "Bitbucket Data Center's guide",
    },
    accountUsername: {
      label: 'Account username',
      hint: 'Your Bitbucket username, for a personal HTTP access token. Leave blank for a project or repository token.',
    },
    serverUrl: {
      label: 'Data Center server URL',
      hint: 'The HTTPS address of your Bitbucket server, including any context path. The repository URL must sit under it.',
      placeholder: 'https://bitbucket.example.com',
      suggestFromRemoteUrl: dataCenterServerUrlFromCloneUrl,
    },
    webhookPermissionHint: 'Live updates need an HTTP access token with repository admin permission.',
    publicHost: null,
    recognizes: looksLikeDataCenterClonePath,
  },
};

const PUBLIC_HOSTS: ReadonlySet<string> = new Set(
  Object.values(GIT_PROVIDER_DESCRIPTORS).flatMap((descriptor) => (descriptor.publicHost === null ? [] : [descriptor.publicHost])),
);

const HTTP_REMOTE = /^https?:\/\/(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?(\/\S*)?$/i;
const SCP_REMOTE = /^[\w.-]+@([^:/\s]+):(\S+)$/;

/** Splits a typed remote URL into host and path segments, or null when it is neither HTTP(S) nor scp-style. */
function locateRemote(remoteUrl: string): RemoteLocation | null {
  const trimmed = remoteUrl.trim();
  const match = HTTP_REMOTE.exec(trimmed) ?? SCP_REMOTE.exec(trimmed);
  if (match === null) return null;
  const host = (match[1] ?? '').toLowerCase();
  const segments = (match[2] ?? '').split('/').filter((segment) => segment.length > 0);
  return { host, segments };
}

/**
 * Suggests the provider a typed remote URL belongs to — only when exactly one provider recognizes
 * it, so an ambiguous or unfamiliar URL suggests nothing rather than something wrong. A suggestion,
 * not a decision: the forms apply it only until the user picks a provider themselves.
 *
 * @param remoteUrl - The remote URL as typed.
 * @returns The single recognizing provider, or null.
 */
export function detectGitProviderFromRemoteUrl(remoteUrl: string): GitProvider | null {
  const location = locateRemote(remoteUrl);
  if (location === null) return null;
  const matches = Object.values(GIT_PROVIDER_DESCRIPTORS).filter((descriptor) =>
    descriptor.recognizes(location, PUBLIC_HOSTS),
  );
  const [only] = matches;
  return matches.length === 1 && only !== undefined ? only.provider : null;
}

/**
 * The account username to send for a provider: the trimmed value when the provider takes one and it
 * is not blank, otherwise nothing — so a value typed before switching to a provider that takes no
 * username is never sent.
 *
 * @param provider - The selected provider.
 * @param accountUsername - The username field's value.
 * @returns The username to send, or undefined to leave it out of the request.
 */
export function normalizedAccountUsername(provider: GitProvider, accountUsername: string): string | undefined {
  if (GIT_PROVIDER_DESCRIPTORS[provider].accountUsername === null) return undefined;
  const trimmed = accountUsername.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * The server base URL to send for a provider: the trimmed value when the provider names its server
 * and it is not blank, otherwise nothing — so a value typed before switching providers is never sent.
 *
 * @param provider - The selected provider.
 * @param serverUrl - The server URL field's value.
 * @returns The URL to send, or undefined to leave it out of the request.
 */
export function normalizedServerUrl(provider: GitProvider, serverUrl: string): string | undefined {
  if (GIT_PROVIDER_DESCRIPTORS[provider].serverUrl === null) return undefined;
  const trimmed = serverUrl.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * The server base URL a typed clone URL implies for a provider that names its server, used to
 * pre-fill the field until the user edits it.
 *
 * @param provider - The selected provider.
 * @param remoteUrl - The remote URL as typed.
 * @returns The implied server base URL, or null when the provider names none or the URL implies none.
 */
export function serverUrlSuggestedByRemoteUrl(provider: GitProvider, remoteUrl: string): string | null {
  return GIT_PROVIDER_DESCRIPTORS[provider].serverUrl?.suggestFromRemoteUrl(remoteUrl) ?? null;
}
