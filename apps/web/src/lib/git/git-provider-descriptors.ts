/**
 * Everything the git connect/import/initialize/rotate forms need to know about one hosting provider,
 * kept in a single per-provider descriptor rather than in parallel maps scattered across the dialogs:
 * its display name, brand mark, URL placeholder, token guide, which kinds of token it issues (and
 * which of them need the owner's username), and how to recognize and check one of its remote URLs. Adding a provider means adding one descriptor here.
 *
 * This is the presentation counterpart of the domain's provider strategy (which owns the credential
 * username git authenticates with); the web never imports the domain, so the two agree through the
 * shared `GitProvider` union and `GIT_PROVIDERS_ACCEPTING_ACCOUNT_USERNAME`.
 */
import { remoteUrlCarriesCredentials, type GitProvider } from '@asciidocollab/shared';

/** Where a provider documents creating the credential the forms ask for. */
export interface GitProviderTokenGuide {
  /** The provider's official page for creating the token. */
  readonly href: string;
  /** The link's own words — "{Provider}'s guide", so the sentence reads "Read GitHub's guide". */
  readonly label: string;
}

/** One kind of token a provider issues, as offered in the form's "Token type" choice. */
export interface GitProviderTokenKind {
  /** The radio's value; also what the forms keep as the selected kind. */
  readonly value: string;
  /** The radio's visible label. */
  readonly label: string;
  /** Whether git must sign in with the token owner's username for this kind (asked for, and required). */
  readonly asksAccountUsername: boolean;
}

/**
 * The explicit "which token do you hold" choice for a provider whose tokens sign in differently by
 * kind — so the form asks a closed question instead of a hint the user must read and act on.
 */
export interface GitProviderTokenKinds {
  /** The radio group's legend. */
  readonly legend: string;
  /** Every kind, in the order offered. */
  readonly kinds: readonly GitProviderTokenKind[];
  /** The kind selected when the form opens: the one most users hold. */
  readonly defaultKind: string;
  /** The label of the username field a kind that asks for one reveals. */
  readonly accountUsernameLabel: string;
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
  /** The token-type choice, or null when every token of this provider signs in the same way. */
  readonly tokenKinds: GitProviderTokenKinds | null;
  /**
   * What is wrong with a typed remote URL that cannot work for this provider, checked in the
   * browser so the user is told beside the field before anything is sent. A plain HTTP
   * address never works; only a self-hosted provider has more of a shape to check here, as its
   * server is read from the URL.
   *
   * @param remoteUrl - The remote URL as typed, already trimmed and non-empty.
   * @returns One sentence saying what a valid URL looks like, or null when this one is fine.
   */
  readonly remoteUrlProblem: (remoteUrl: string) => string | null;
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

/** What a Data Center remote URL that is not a clone URL is told. */
const DATA_CENTER_CLONE_URL_SHAPE =
  'A Bitbucket Data Center clone URL looks like https://bitbucket.example.com/scm/PROJECT/repo.git — copy it from the repository’s Clone button.';

/**
 * Whether a typed URL is a Data Center HTTPS clone URL — `https://<server>/scm/<project>/<repo>` —
 * the shape the server reads the Data Center server from (everything before `/scm/`).
 */
function dataCenterCloneUrlProblem(remoteUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(remoteUrl);
  } catch {
    return DATA_CENTER_CLONE_URL_SHAPE;
  }
  const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
  const isCloneUrl = url.protocol === 'https:' && url.hostname !== '' && segments.length >= 3 && segments.at(-3) === 'scm';
  return isCloneUrl ? null : DATA_CENTER_CLONE_URL_SHAPE;
}

const PLAIN_HTTP_REMOTE = /^http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/)/i;

/**
 * The check of a provider whose server is fixed: the URL's shape is the server's to judge, except that
 * a plain HTTP address is never accepted (a local development server aside).
 */
function plainHttpProblem(remoteUrl: string): string | null {
  return PLAIN_HTTP_REMOTE.test(remoteUrl)
    ? 'Use an https:// address. A plain http:// address would send your token unencrypted.'
    : null;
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
    tokenKinds: null,
    remoteUrlProblem: plainHttpProblem,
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
    tokenKinds: null,
    remoteUrlProblem: plainHttpProblem,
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
    tokenKinds: null,
    remoteUrlProblem: plainHttpProblem,
    webhookPermissionHint:
      'Live updates need admin rights on the repository and a token that can manage its webhooks: an API token with the read:webhook:bitbucket, write:webhook:bitbucket and delete:webhook:bitbucket scopes, or a repository or workspace access token with the Webhooks read and write permission.',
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
    tokenKinds: {
      legend: 'Token type',
      kinds: [
        { value: 'personal', label: 'Personal token (mine)', asksAccountUsername: true },
        { value: 'project', label: 'Project or repository token', asksAccountUsername: false },
      ],
      // Anyone can create a personal HTTP access token; project and repository tokens need admin
      // rights on that project or repository, so most people connecting hold a personal one.
      defaultKind: 'personal',
      accountUsernameLabel: 'Your Bitbucket username',
    },
    remoteUrlProblem: dataCenterCloneUrlProblem,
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
 * Whether a typed remote URL names a server whose provider cannot be told from its address: a host
 * other than a provider's public one, which no provider recognizes. A self-hosted GitLab and a GitHub
 * Enterprise Server look alike from their URLs, so the user has to say which it is; keeping the
 * provider selected before (GitHub at first) would send the token as if to the wrong one.
 *
 * @param remoteUrl - The remote URL as typed.
 * @returns True for a URL on an unrecognized self-hosted server; false for a public provider's URL,
 *   a recognized one, or text that is not a remote URL yet.
 */
export function remoteNeedsProviderChoice(remoteUrl: string): boolean {
  const location = locateRemote(remoteUrl);
  if (location === null || PUBLIC_HOSTS.has(location.host)) return false;
  return detectGitProviderFromRemoteUrl(remoteUrl) === null;
}

/** Whether the selected token kind of a provider makes git sign in with the owner's username. */
function kindAsksAccountUsername(provider: GitProvider, tokenKind: string): boolean {
  return GIT_PROVIDER_DESCRIPTORS[provider].tokenKinds?.kinds.find((kind) => kind.value === tokenKind)?.asksAccountUsername ?? false;
}

/**
 * The token kind a form starts on for a provider, or the empty string for a provider with no choice.
 *
 * @param provider - The selected provider.
 * @returns The provider's default token kind.
 */
export function defaultTokenKind(provider: GitProvider): string {
  return GIT_PROVIDER_DESCRIPTORS[provider].tokenKinds?.defaultKind ?? '';
}

/**
 * The account username to send: the trimmed value when the selected token kind signs in as its owner
 * and it is not blank, otherwise nothing — so a value typed before switching to another token kind or
 * provider is never sent.
 *
 * @param provider - The selected provider.
 * @param tokenKind - The selected token kind (ignored for a provider with no choice).
 * @param accountUsername - The username field's value.
 * @returns The username to send, or undefined to leave it out of the request.
 */
export function normalizedAccountUsername(provider: GitProvider, tokenKind: string, accountUsername: string): string | undefined {
  if (!kindAsksAccountUsername(provider, tokenKind)) return undefined;
  const trimmed = accountUsername.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Whether the form still lacks a username the selected token kind requires — a personal Data Center
 * token cannot sign in without its owner's name, so neither the check nor the submit may run yet.
 *
 * @param provider - The selected provider.
 * @param tokenKind - The selected token kind.
 * @param accountUsername - The username field's value.
 * @returns True when a required username is blank.
 */
export function accountUsernameMissing(provider: GitProvider, tokenKind: string, accountUsername: string): boolean {
  return kindAsksAccountUsername(provider, tokenKind) && accountUsername.trim().length === 0;
}

/**
 * Said for a URL whose authority names a user or a password, as some clone buttons copy it. The server
 * refuses it whatever the provider: a credential reaches git only on its own, never inside the address.
 */
const CREDENTIALS_IN_URL_PROBLEM =
  'Remove the user name or password from the address (the part before @). Your token goes in the token field.';

/**
 * What is wrong with a typed remote URL for a provider, if anything the browser can tell.
 *
 * @param provider - The selected provider.
 * @param remoteUrl - The remote URL as typed.
 * @returns One sentence describing a valid URL, or null when the URL is empty or fine.
 */
export function remoteUrlProblem(provider: GitProvider, remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim();
  if (trimmed.length === 0) return null;
  if (remoteUrlCarriesCredentials(trimmed)) return CREDENTIALS_IN_URL_PROBLEM;
  return GIT_PROVIDER_DESCRIPTORS[provider].remoteUrlProblem(trimmed);
}
