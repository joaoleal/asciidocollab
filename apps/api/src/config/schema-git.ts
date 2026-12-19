import type convict from 'convict';

/**
 * Git provider hostnames the egress allowlist covers by default, so a fresh install can reach the
 * hosted providers (GitHub, GitLab.com, Bitbucket Cloud) without any operator configuration. A
 * self-hosted server — Bitbucket Data Center, a self-managed GitLab — must be added explicitly.
 */
const DEFAULT_ALLOWED_GIT_HOSTS = ['github.com', 'gitlab.com', 'bitbucket.org'];

/**
 * A single provider's OAuth authorization-code + PKCE configuration. `clientId` is the provider
 * availability signal: empty means "OAuth unavailable for this provider" (the web hides its guided
 * "Connect with <provider>" button; manual PAT entry keeps working regardless). `authorizeUrl` and
 * `tokenUrl` carry sensible built-in defaults per provider (see {@link gitSchema}) so an operator only
 * ever has to set `clientId`/`clientSecret`/`redirectUri` — they exist as their own fields (rather
 * than being hardcoded in the OAuth client) so a self-hosted GitLab/Bitbucket instance, or a test
 * pointing the token exchange at a local mock, can override them.
 */
export interface GitOAuthProviderConfig {
  /** The OAuth app's client id. Empty means this provider's OAuth flow is not configured/available. */
  clientId: string;
  /** The OAuth app's client secret. Never logged, never returned to a client. */
  clientSecret: string;
  /** The exact redirect URI registered with the provider; the authorize request must send this exact value. */
  redirectUri: string;
  /** Space-separated OAuth scopes requested at the authorize step. */
  scopes: string;
  /** The provider's authorization endpoint the browser is redirected to. */
  authorizeUrl: string;
  /** The provider's token endpoint the server exchanges `code` for an access token against. */
  tokenUrl: string;
}

/**
 * Git OAuth (authorization-code + PKCE guided connect) configuration: the dedicated state-encryption
 * key, plus one {@link GitOAuthProviderConfig} per supported provider. Every field is optional and
 * empty/default by design — a fresh install has OAuth entirely unavailable (PAT connect keeps
 * working) until an operator registers at least one provider's OAuth app.
 */
export interface GitOAuthConfig {
  /**
   * Base64-encoded 32-byte AES-256-GCM key used to encrypt+authenticate the stateless `state`
   * parameter carried through the OAuth redirect (PKCE verifier, the connecting project/actor, the
   * remote to connect, the digest of the starting browser's secret, and an issue timestamp). A dedicated key, distinct from both
   * `auth.session.encryptionKey` and `git.credentialEncryptionKey`. Empty is valid UNLESS at least
   * one provider below has a `clientId` configured, in which case it becomes required — see
   * {@link assertGitOAuthConfigConsistent}, which enforces that invariant at config-load time (a
   * cross-field check convict's own per-field format validators cannot express).
   */
  stateEncryptionKey: string;
  /** GitHub's OAuth app configuration. */
  github: GitOAuthProviderConfig;
  /** GitLab's OAuth app configuration. */
  gitlab: GitOAuthProviderConfig;
  /** Bitbucket Cloud's OAuth consumer configuration (the provider is stored as `bitbucket`). */
  bitbucket: GitOAuthProviderConfig;
}

/** Git repository sync configuration (import/connect/commit/push/pull/branch/etc). */
export interface GitConfig {
  /** Network egress controls enforced for git-worker containers. */
  egress: {
    /** Hostnames git-worker containers are permitted to reach at the network layer; a connection's remote host must be one of these. */
    allowedHosts: string[];
  };
  /**
   * Whether a Bitbucket Data Center connection may reach the server it names without that host being
   * on the egress allowlist. The git-worker enforces it; the API reads the same setting only to tell
   * the web, before anything is typed, whether Data Center can be used here.
   */
  userDataCenterServers: 'enabled' | 'disabled';
  /**
   * Base64-encoded 32-byte AES-256-GCM key used to encrypt stored git credential
   * tokens at rest. A dedicated key, separate from `auth.session.encryptionKey` — it
   * isolates credential blast radius from session data.
   */
  credentialEncryptionKey: string;
  /** Maximum git operation requests per project per window. */
  rateLimitMax: number;
  /** Git operation rate limit window in milliseconds. */
  rateLimitWindow: number;
  /** Maximum repository size (megabytes) permitted for import/connect. */
  maxRepoSizeMB: number;
  /** File size (bytes) at or above which a tracked binary asset is handled as a Git LFS object rather than stored inline. */
  lfsThresholdBytes: number;
  /** Base URL of the git-worker's internal RPC endpoint (status/stage/unstage/commit short ops). */
  workerUrl: string;
  /** Optional shared secret sent to the git-worker's internal endpoint (must match the worker's own secret). */
  workerSecret: string;
  /** Timeout (milliseconds) bounding each synchronous git-worker RPC but connect, discard and undo (the previews fetch from the remote). */
  workerTimeoutMs: number;
  /** Timeout (milliseconds) of the synchronous git-worker calls that change the project or its connection (connect, discard, undo). */
  workerChangeTimeoutMs: number;
  /** Client mTLS material for the git-worker's internal endpoint. All fields empty disables mTLS (loopback HTTP). */
  workerTls: {
    /** Path to the PEM file containing the client certificate presented to the git-worker. */
    cert: string;
    /** Path to the PEM file containing the client private key. */
    key: string;
    /** Path to the PEM file containing the CA certificate used to verify the git-worker server. */
    ca: string;
  };
  /** Limits on the public inbound provider-webhook endpoint (`POST /api/git/webhooks/:provider/:webhookId`). */
  webhook: GitWebhookConfig;
  /** The guided OAuth authorization-code + PKCE connect flow's configuration. */
  oauth: GitOAuthConfig;
}

/**
 * Limits on the inbound provider-webhook endpoint. The endpoint is unauthenticated by necessity (the
 * provider cannot hold a session) and authenticates each delivery by its signature instead, so these
 * bound what an unsigned request can cost before it is rejected.
 */
export interface GitWebhookConfig {
  /** Largest delivery body (bytes) accepted; a bigger one is refused with 413 before it is buffered whole. */
  maxBodyBytes: number;
  /** Maximum deliveries per client IP per window. */
  rateLimitMax: number;
  /** Webhook rate-limit window in milliseconds. */
  rateLimitWindow: number;
}

/**
 * What differs between the guided-OAuth providers' built-in defaults, kept per provider so adding a
 * provider means adding one descriptor. Scopes are listed by purpose, so the reason each one is
 * requested stays next to it:
 *  - `gitScopes` let git clone, fetch and push over HTTPS with the token;
 *  - `webhookScopes` let the git worker register (and later delete) the repository's push webhook,
 *    which is what gives an OAuth-connected repository live updates instead of periodic polling.
 *    Empty when a git scope already grants webhook management.
 */
interface GitOAuthProviderDefaults {
  /** The `ASCIIDOCOLLAB_GIT_OAUTH_<PREFIX>_*` env-var infix. */
  readonly envPrefix: string;
  /** Scopes git needs over HTTPS. */
  readonly gitScopes: readonly string[];
  /** Scopes the webhook registration needs beyond {@link GitOAuthProviderDefaults.gitScopes}. */
  readonly webhookScopes: readonly string[];
  /** The provider's public authorization endpoint. */
  readonly authorizeUrl: string;
  /** The provider's public token endpoint. */
  readonly tokenUrl: string;
}

/**
 * Each guided-OAuth provider's defaults. Scopes verified against the providers' documentation:
 *  - GitHub OAuth app: `repo` grants full repository access "including repository hooks", so it
 *    already covers webhook management; adding `admin:repo_hook` would request nothing new.
 *  - GitLab: an OAuth token reaches Git over HTTPS through `read_repository`/`write_repository`; the
 *    project hooks API is a REST API and needs `api`, which GitLab documents as also covering Git over
 *    HTTP only for personal access tokens — so the git scopes stay alongside it.
 *  - Bitbucket Cloud: the repository hooks endpoints require the `webhook` scope
 *    ("Read and modify your repositories' webhooks").
 */
const GIT_OAUTH_PROVIDER_DEFAULTS: Readonly<Record<GitOAuthProviderName, GitOAuthProviderDefaults>> = {
  github: {
    envPrefix: 'GITHUB',
    gitScopes: ['repo'],
    webhookScopes: [],
    authorizeUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
  },
  gitlab: {
    envPrefix: 'GITLAB',
    gitScopes: ['read_repository', 'write_repository'],
    webhookScopes: ['api'],
    authorizeUrl: 'https://gitlab.com/oauth/authorize',
    tokenUrl: 'https://gitlab.com/oauth/token',
  },
  bitbucket: {
    envPrefix: 'BITBUCKET',
    gitScopes: ['repository', 'repository:write'],
    webhookScopes: ['webhook'],
    authorizeUrl: 'https://bitbucket.org/site/oauth2/authorize',
    tokenUrl: 'https://bitbucket.org/site/oauth2/access_token',
  },
};

/** The space-separated default scope string a provider requests: its git scopes, then its webhook scopes. */
function defaultScopeString(defaults: GitOAuthProviderDefaults): string {
  return [...defaults.gitScopes, ...defaults.webhookScopes].join(' ');
}

/** One {@link GitOAuthProviderConfig} convict schema fragment, built from the provider's defaults. */
function gitOAuthProviderSchema(defaults: GitOAuthProviderDefaults): convict.Schema<GitOAuthProviderConfig> {
  const { envPrefix } = defaults;
  return {
    clientId: {
      doc: "The OAuth app's client id. Empty (the default) means this provider's guided OAuth connect is unavailable — PAT connect is unaffected.",
      format: String,
      default: '',
      env: `ASCIIDOCOLLAB_GIT_OAUTH_${envPrefix}_CLIENT_ID`,
    },
    clientSecret: {
      doc: "The OAuth app's client secret. Never logged, never returned to a client.",
      format: String,
      default: '',
      sensitive: true,
      env: `ASCIIDOCOLLAB_GIT_OAUTH_${envPrefix}_CLIENT_SECRET`,
    },
    redirectUri: {
      doc: 'The exact redirect URI registered with the OAuth app; sent verbatim in the authorize request.',
      format: String,
      default: '',
      env: `ASCIIDOCOLLAB_GIT_OAUTH_${envPrefix}_REDIRECT_URI`,
    },
    scopes: {
      doc: "Space-separated OAuth scopes requested at the authorize step. The defaults include the provider's webhook-management scope; without it an OAuth-connected repository gets no push webhook and falls back to periodic polling.",
      format: String,
      default: defaultScopeString(defaults),
      env: `ASCIIDOCOLLAB_GIT_OAUTH_${envPrefix}_SCOPES`,
    },
    authorizeUrl: {
      doc: "The provider's authorization endpoint the browser is redirected to.",
      format: String,
      default: defaults.authorizeUrl,
      env: `ASCIIDOCOLLAB_GIT_OAUTH_${envPrefix}_AUTHORIZE_URL`,
    },
    tokenUrl: {
      doc: "The provider's token endpoint the server exchanges `code` for an access token against. Overridable so a test can point it at a local mock.",
      format: String,
      default: defaults.tokenUrl,
      env: `ASCIIDOCOLLAB_GIT_OAUTH_${envPrefix}_TOKEN_URL`,
    },
  };
}

/** Convict schema fragment for the git repository sync domain. */
export const gitSchema: convict.Schema<GitConfig> = {
  egress: {
    allowedHosts: {
      doc: 'Comma-separated hostnames git-worker containers are permitted to reach at the network layer. Defaults cover the hosted providers (GitHub, GitLab.com, Bitbucket Cloud); add the host of a self-hosted remote such as Bitbucket Data Center.',
      format: 'comma-separated-strings',
      default: DEFAULT_ALLOWED_GIT_HOSTS,
      env: 'ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS',
    },
  },
  userDataCenterServers: {
    doc: 'Whether a Bitbucket Data Center connection may reach the server it names without its host being on the egress allowlist. The git-worker enforces this; the API reads the same variable so the connect and import dialogs can say up front whether Data Center is available. Set it to the same value on both.',
    format: ['enabled', 'disabled'],
    default: 'enabled',
    env: 'ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS',
  },
  credentialEncryptionKey: {
    doc: 'AES-256-GCM key (base64, 32 bytes) for encrypting stored git credential tokens at rest. Dedicated key, distinct from auth.session.encryptionKey (e.g. openssl rand -base64 32).',
    format: 'base64-32byte-key',
    default: '',
    sensitive: true,
    env: 'ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY',
  },
  rateLimitMax: {
    doc: 'Maximum git operation requests per project per window.',
    format: 'integer',
    default: 30,
    env: 'ASCIIDOCOLLAB_GIT_RATE_LIMIT_MAX',
  },
  rateLimitWindow: {
    doc: 'Git operation rate limit window in milliseconds.',
    format: 'integer',
    default: 60_000,
    env: 'ASCIIDOCOLLAB_GIT_RATE_LIMIT_WINDOW',
  },
  maxRepoSizeMB: {
    doc: 'Maximum repository size (megabytes) permitted for import/connect.',
    format: 'positive-int',
    default: 500,
    env: 'ASCIIDOCOLLAB_GIT_MAX_REPO_SIZE_MB',
  },
  lfsThresholdBytes: {
    doc: 'File size (bytes) at or above which a tracked binary asset is handled as a Git LFS object rather than stored inline.',
    format: 'positive-int',
    default: 10_485_760, // 10 MiB
    env: 'ASCIIDOCOLLAB_GIT_LFS_THRESHOLD_BYTES',
  },
  workerUrl: {
    doc: "Base URL of the git-worker's internal RPC endpoint. Used to run the short git ops (status, stage, unstage, commit) synchronously against a project's working tree.",
    format: String,
    default: 'http://127.0.0.1:4010',
    env: 'ASCIIDOCOLLAB_GIT_WORKER_URL',
  },
  workerSecret: {
    doc: "Optional shared secret sent to the git-worker's internal endpoint; must match the worker's own ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_SECRET. Empty relies on loopback isolation.",
    format: String,
    default: '',
    sensitive: true,
    env: 'ASCIIDOCOLLAB_GIT_WORKER_SECRET',
  },
  workerTimeoutMs: {
    doc: 'Timeout (milliseconds) bounding each synchronous git-worker RPC except connect, discard and undo (see workerChangeTimeoutMs). The pull/push previews run git fetch against the remote inside this budget; raise it for very large remotes, lower it to fail a hung worker sooner.',
    format: 'positive-int',
    default: 30_000,
    env: 'ASCIIDOCOLLAB_GIT_WORKER_TIMEOUT_MS',
  },
  workerChangeTimeoutMs: {
    doc: 'Timeout (milliseconds) of the synchronous git-worker calls that change the project or its connection: connect, discard and undo. The worker finishes them whether or not the API still waits, so this is set well above ASCIIDOCOLLAB_GIT_WORKER_TIMEOUT_MS; when it is spent anyway, the API reads what became of the change instead of calling the worker unavailable.',
    format: 'positive-int',
    default: 300_000,
    env: 'ASCIIDOCOLLAB_GIT_WORKER_CHANGE_TIMEOUT_MS',
  },
  workerTls: {
    cert: {
      doc: 'Path to PEM file containing the client certificate presented to the git-worker (mTLS). Empty disables mTLS.',
      format: String,
      default: '',
      env: 'ASCIIDOCOLLAB_GIT_WORKER_TLS_CERT',
    },
    key: {
      doc: 'Path to PEM file containing the client private key for the git-worker mTLS connection.',
      format: String,
      default: '',
      env: 'ASCIIDOCOLLAB_GIT_WORKER_TLS_KEY',
    },
    ca: {
      doc: 'Path to PEM file containing the CA certificate used to verify the git-worker server certificate.',
      format: String,
      default: '',
      env: 'ASCIIDOCOLLAB_GIT_WORKER_TLS_CA',
    },
  },
  webhook: {
    maxBodyBytes: {
      doc: 'Largest provider-webhook delivery body (bytes) the API accepts. Push payloads are a few KiB; GitHub caps its own at 25 MiB, but anything this endpoint needs fits well inside the default.',
      format: 'positive-int',
      default: 2_097_152, // 2 MiB
      env: 'ASCIIDOCOLLAB_GIT_WEBHOOK_MAX_BODY_BYTES',
    },
    rateLimitMax: {
      doc: 'Maximum provider-webhook deliveries per client IP per window. Providers deliver from a small pool of addresses, so this is per provider in practice — keep it well above your busiest push rate.',
      format: 'positive-int',
      default: 300,
      env: 'ASCIIDOCOLLAB_GIT_WEBHOOK_RATE_LIMIT_MAX',
    },
    rateLimitWindow: {
      doc: 'Provider-webhook rate limit window in milliseconds.',
      format: 'positive-int',
      default: 60_000,
      env: 'ASCIIDOCOLLAB_GIT_WEBHOOK_RATE_LIMIT_WINDOW',
    },
  },
  oauth: {
    stateEncryptionKey: {
      doc: 'AES-256-GCM key (base64, 32 bytes) encrypting the OAuth guided-connect `state` parameter. Empty unless at least one provider below is configured (openssl rand -base64 32).',
      format: 'optional-base64-32byte-key',
      default: '',
      sensitive: true,
      env: 'ASCIIDOCOLLAB_GIT_OAUTH_STATE_ENCRYPTION_KEY',
    },
    github: gitOAuthProviderSchema(GIT_OAUTH_PROVIDER_DEFAULTS.github),
    gitlab: gitOAuthProviderSchema(GIT_OAUTH_PROVIDER_DEFAULTS.gitlab),
    bitbucket: gitOAuthProviderSchema(GIT_OAUTH_PROVIDER_DEFAULTS.bitbucket),
  },
};

/**
 * Provider keys `GitConfig.oauth` carries — the ones the guided OAuth connect flow supports.
 * Bitbucket Data Center is deliberately absent: its OAuth 2.0 provider is per instance, and
 * Atlassian documents its access tokens for the REST API only (Bearer), not for git over HTTPS, so a
 * Data Center remote is connected with an HTTP access token instead.
 */
export const GIT_OAUTH_PROVIDER_NAMES = ['github', 'gitlab', 'bitbucket'] as const;

/** One of the guided OAuth connect flow's supported providers. */
export type GitOAuthProviderName = (typeof GIT_OAUTH_PROVIDER_NAMES)[number];

/** {@link GIT_OAUTH_PROVIDER_NAMES} widened to `readonly string[]` so `.includes` accepts an arbitrary string. */
const GIT_OAUTH_PROVIDER_NAME_STRINGS: readonly string[] = GIT_OAUTH_PROVIDER_NAMES;

/** True when `value` names one of the guided OAuth connect flow's supported providers. */
export function isGitOAuthProviderName(value: string): value is GitOAuthProviderName {
  return GIT_OAUTH_PROVIDER_NAME_STRINGS.includes(value);
}

/** Looks up one provider's OAuth config fragment by name — the one place that indexes `GitOAuthConfig` by a dynamic key. */
export function getGitOAuthProviderConfig(oauth: GitOAuthConfig, provider: GitOAuthProviderName): GitOAuthProviderConfig {
  return oauth[provider];
}

/** True when a provider's `clientId` is configured — the sole "OAuth available" signal. */
export function isGitOAuthProviderConfigured(provider: GitOAuthProviderConfig): boolean {
  return provider.clientId.length > 0;
}

/**
 * Enforces the one cross-field invariant convict's own per-field format validators cannot express:
 * `git.oauth.stateEncryptionKey` is required the moment ANY provider has a `clientId` configured
 * (without it, that provider's `state` blobs — and the PKCE verifier + CSRF-binding actorId inside
 * them — would encrypt under an ephemeral, per-process random key, which breaks decoding the moment
 * the callback lands on a different server process/replica than the one that minted it, and is
 * simply insecure to rely on as a default). Call this once, right after `cfg.validate()`, from
 * config loading — never from a route, since a route only ever sees an already-loaded config.
 *
 * @param git - The resolved `git` config fragment (`getConfig().git` / `cfg.get('git')`).
 * @throws {Error} If any provider is configured but `stateEncryptionKey` is empty.
 */
export function assertGitOAuthConfigConsistent(git: GitConfig): void {
  const anyProviderConfigured = GIT_OAUTH_PROVIDER_NAMES.some((name) =>
    isGitOAuthProviderConfigured(git.oauth[name]),
  );
  if (anyProviderConfigured && git.oauth.stateEncryptionKey === '') {
    throw new Error(
      'ASCIIDOCOLLAB_GIT_OAUTH_STATE_ENCRYPTION_KEY is required once any git.oauth.<provider>.clientId is configured',
    );
  }
}
