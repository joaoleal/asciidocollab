import convict from 'convict';
import { access, constants } from 'node:fs/promises';
import path from 'node:path';
import { COLLAB_INTERNAL_PORT_DEFAULT } from '@asciidocollab/shared';
import { DEFAULT_ALLOWED_GIT_HOSTS, parseCidrBlock } from '../git/egress-allowlist.js';
import { withoutTrailingSlashes } from '../webhooks/remote-locator.js';

/** Validates that `value` is a positive (non-zero) integer — bounds the run loop's timings so none can be misconfigured to 0 (busy-spin) or negative. */
function positiveInt(value: unknown): void {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error('must be a positive integer');
  }
}

/**
 * Convict format for a comma-separated list of strings — environment variables carry a single
 * string, so an array-valued field (here, the git egress host allowlist) needs `coerce` to split
 * `"a.com,b.com"` into `['a.com', 'b.com']`. A programmatic/config-file default is already an
 * array and passes through `coerce` unchanged (it only touches strings). Entries are trimmed;
 * empty entries (an empty string, or a trailing/doubled comma) are dropped.
 */
convict.addFormat({
  name: 'comma-separated-strings',
  coerce: (value: unknown) => {
    if (typeof value !== 'string') return value;
    return value
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
  },
  validate: (value: unknown) => {
    if (!Array.isArray(value)) throw new TypeError('must be an array of strings');
    for (const entry of value) {
      if (typeof entry !== 'string' || entry.length === 0) {
        throw new TypeError('must be an array of non-empty strings');
      }
    }
  },
});

/** Like `comma-separated-strings`, but every entry must be an IPv4 or IPv6 CIDR block. */
convict.addFormat({
  name: 'comma-separated-cidrs',
  coerce: (value: unknown) => {
    if (typeof value !== 'string') return value;
    return value
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
  },
  validate: (value: unknown) => {
    if (!Array.isArray(value)) throw new TypeError('must be an array of CIDRs');
    for (const entry of value) {
      if (typeof entry !== 'string' || parseCidrBlock(entry) === null) {
        throw new TypeError(`must be a list of IPv4/IPv6 CIDR blocks (got ${JSON.stringify(entry)})`);
      }
    }
  },
});

/**
 * Parses `value` as an absolute http(s) URL carrying no credentials, query or fragment.
 *
 * @throws {Error} When it is not one.
 */
function httpUrl(value: unknown): void {
  if (typeof value !== 'string') throw new TypeError('must be a string');
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('must be an absolute http(s) URL');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('must be an http(s) URL');
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('must not carry credentials, a query or a fragment');
  }
}

/** The longest worker identity accepted; it is a database key and shows up in every log line about it. */
const WORKER_ID_MAX_LENGTH = 64;

/**
 * Validates a worker identity: letters, digits, `.`, `_` and `-`, so it can be typed on a command line
 * and read in a log without quoting.
 *
 * @throws {Error} When it is anything else.
 */
export function workerIdentity(value: unknown): void {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._-]+$/.test(value) || value.length > WORKER_ID_MAX_LENGTH) {
    throw new Error(`must be 1 to ${WORKER_ID_MAX_LENGTH} letters, digits, '.', '_' or '-'`);
  }
}

/** Like {@link httpUrl}, but empty is also accepted — it means "webhooks disabled". */
function optionalPublicBaseUrl(value: unknown): void {
  if (value === '') return;
  httpUrl(value);
}

/** Path under the public base URL that the API serves webhook deliveries on. */
const WEBHOOK_DELIVERY_PATH = '/api/git/webhooks';

/**
 * Turns the configured public base URL into a delivery-URL builder.
 *
 * @param publicBaseUrl - The validated `webhookPublicBaseUrl`.
 * @returns A builder for `<base>/api/git/webhooks/<provider>/<webhookId>`, or null when the base is
 *   empty (webhooks disabled).
 */
export function webhookCallbackUrlBuilder(
  publicBaseUrl: string,
): ((provider: string, webhookId: string) => string) | null {
  if (publicBaseUrl.length === 0) return null;
  const base = withoutTrailingSlashes(publicBaseUrl);
  return (provider, webhookId) =>
    `${base}${WEBHOOK_DELIVERY_PATH}/${encodeURIComponent(provider)}/${encodeURIComponent(webhookId)}`;
}

/** Typed configuration interface for the git-worker application. */
export interface GitWorkerConfig {
  /**
   * Root directory for per-project file storage, shared with `apps/api` and `apps/collab`. Each
   * project's git working tree lives at `<storageRoot>/<projectId>/`.
   */
  storageRoot: string;

  /**
   * Root directory for the CONTENT-BYTES projection of project files — what a `ProjectFileStore`
   * reads and writes, and what `apps/api`/`apps/collab` serve file content from. This is a
   * DIFFERENT concern from `storageRoot` above (this worker's own git working-tree root): an
   * import writes the cloned bytes through this path, not through the working tree. It MUST
   * resolve to the exact same filesystem location as `apps/api`'s `storage.path`
   * (`apps/api/src/config/schema-storage.ts`), or a worker-imported file lands somewhere the rest
   * of the application can never read it back from — hence it is wired to the same
   * `ASCIIDOCOLLAB_STORAGE_PATH` environment variable that config reads, so the two can never
   * drift apart by default. Deliberately its own config key rather than a reuse of `storageRoot`,
   * so the two concerns stay independently nameable even though they coincide today.
   */
  contentStorageRoot: string;

  /**
   * Root directory for the off-working-tree conflict stage store: captured base/ours/theirs blobs
   * and the pre-operation undo snapshot for a conflicted (or freshly landed) pull/switch. MUST be
   * a sibling of `storageRoot`'s per-project working-tree directories, never nested inside one — a
   * pull or branch switch stages ALL of a project's working-tree content before pinning it, and an
   * import replaces a project's working tree wholesale, so a nested store would be committed into the
   * project's history or deleted while a conflict is still awaiting resolution.
   */
  conflictStoreRoot: string;

  /** PostgreSQL connection URL, shared with `apps/api`, `apps/collab`, and `packages/db`. */
  databaseUrl: string;

  /**
   * Base64-encoded 32-byte AES-256-GCM key used to decrypt stored git credential tokens. Must
   * match `apps/api`'s `git.credentialEncryptionKey` — the same ciphertext is written by the API
   * and read back here at job execution time.
   */
  credentialEncryptionKey: string;

  /**
   * This worker's identity. A running operation is only ever resumed by the identity that claimed it,
   * so every worker process that runs at the same time needs its own, and a restarted worker keeps
   * the one it had. Two live processes may never share one: the second refuses to start.
   */
  workerId: string;

  /** How long the run loop sleeps between claim attempts when there is nothing queued to claim. */
  pollIntervalMs: number;

  /** How often a running job refreshes its `GitOperation` heartbeat while it executes. */
  heartbeatIntervalMs: number;

  /**
   * How long a `RUNNING` operation may go without a heartbeat before `claimNextQueued` treats its
   * worker as crashed and reclaims the operation.
   */
  staleHeartbeatAfterMs: number;

  /**
   * How many queued operations (imports, pulls, pushes, switches, background fetches) this worker runs
   * at the same time, always for different projects. Each may hold a whole clone's worth of disk and
   * network traffic, so this is a small number; more workers scale further.
   */
  maxConcurrentOperations: number;

  /**
   * How long the background remote-refresh scheduler sleeps between sweeps of the connected
   * repositories, and how often a repository somebody currently has open is fetched — so a
   * teammate's push shows as "N to pull" within about this long. Per repository, never per viewer:
   * however many members have the project open, it gets at most one `FETCH` per interval.
   */
  backgroundRefreshIntervalMs: number;

  /**
   * How often a repository nobody has open is fetched. Far longer than
   * {@link backgroundRefreshIntervalMs}, so a large instance does not fetch every dormant repository
   * from its provider every few seconds; the first read from a member opening the project makes it
   * active again, and the next sweep fetches it.
   */
  backgroundRefreshIdleIntervalMs: number;

  /**
   * How long after the last status read from a member's open project tab that project still counts
   * as open for {@link backgroundRefreshIntervalMs}. An open, visible tab reads every few seconds,
   * so this only has to outlast a brief pause; a hidden tab stops reading and lets it lapse.
   */
  backgroundRefreshActiveWindowMs: number;

  /**
   * Whether the background remote-refresh scheduler runs at all. Defaults to on; set false to
   * disable periodic remote fetching entirely (the scheduler still starts and stops cleanly, it
   * simply performs no sweeps).
   */
  backgroundRefreshEnabled: boolean;

  /**
   * Maximum number of connected repositories the background remote-refresh scheduler ENQUEUES
   * concurrently within a single sweep. Each slot performs a database enqueue of a FETCH operation,
   * not an outbound `git fetch` — the run loop then claims those operations, at most
   * {@link maxConcurrentOperations} at a time. Bounds the per-sweep enqueue work so a large repository table cannot make one sweep run
   * continuously.
   */
  backgroundRefreshMaxConcurrency: number;

  /**
   * Hostnames this worker's git network operations are permitted to reach (`git.egress.allowedHosts`,
   * shared with `apps/api`) — deny-by-default; a remote whose host is not here is rejected before
   * any network attempt. Defaults cover the hosted providers (GitHub, GitLab.com, Bitbucket Cloud);
   * a self-hosted server such as Bitbucket Data Center must be added.
   */
  egressAllowedHosts: string[];

  /**
   * The public origin (scheme, host and optional path prefix) providers reach this instance's API
   * at, e.g. `https://docs.example.com`. Empty (the default) disables push webhooks entirely: a
   * server behind NAT keeps refreshing by background polling, exactly as before.
   */
  webhookPublicBaseUrl: string;

  /**
   * How often a repository whose push webhook is active is still fetched anyway — a safety net for
   * deliveries that never arrive (a provider outage, a hook deleted on the provider side).
   */
  webhookSafetyNetIntervalMs: number;

  /** The least time between two failed webhook registration attempts for one repository. */
  webhookRegistrationRetryIntervalMs: number;

  /**
   * The least time between two checks that an active webhook still exists on its provider. A hook
   * someone deleted there is re-registered on the next sweep after the check finds it gone.
   */
  webhookVerifyIntervalMs: number;

  /** Timeout for each provider REST call made to register or delete a webhook. */
  webhookProviderTimeoutMs: number;

  /** GitHub's REST API base URL for github.com remotes (GitHub Enterprise remotes use `<host>/api/v3`). */
  webhookGithubApiUrl: string;

  /** Bitbucket Cloud's REST API base URL for bitbucket.org remotes. */
  webhookBitbucketCloudApiUrl: string;

  /**
   * Allowlisted hosts permitted to resolve to LOOPBACK, so a local development git server
   * (`scripts/dev-git-remote.mjs`) can stand in for a provider. Every other private address stays
   * refused. Empty by default, and {@link assertLoopbackExemptionOutsideProduction} stops the
   * worker from starting with any set when `NODE_ENV` is `production`.
   */
  devLoopbackRemoteHosts: string[];

  /**
   * Absolute path of an extra PEM CA bundle git trusts for HTTPS remotes (`http.sslCAInfo`), for a
   * self-hosted server — a Bitbucket Data Center instance, say — whose certificate is signed by an
   * internal CA. Empty (the default) trusts the system store alone. There is deliberately no
   * setting that disables certificate verification.
   */
  caBundlePath: string;

  /**
   * Whether a Bitbucket Data Center connection may reach the server it names without an
   * administrator allowlisting that host — including a server on a private network
   * (`ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS`). `disabled` restores allowlist-only behaviour.
   */
  userDataCenterServers: 'enabled' | 'disabled';

  /**
   * Networks a user-named Data Center server may never resolve into, on top of the built-in
   * refusals (loopback, link-local/metadata, unspecified, multicast) — CIDR notation, IPv4 or IPv6.
   */
  userDataCenterDenyCidrs: string[];

  /**
   * Allowlisted hosts that may resolve to private networks (RFC 1918, CGNAT, IPv6 unique-local): a
   * self-managed GitLab or GitHub Enterprise Server inside the company network. Every connection to
   * one is pinned to the addresses vetted for it; loopback, link-local and metadata addresses stay
   * refused. Each entry must also be on `egressAllowedHosts`.
   */
  internalHosts: string[];

  /**
   * Configuration for reaching the collab server's internal edit endpoint — used by
   * `CommitChangesUseCase` to read (and by a future flush) each staged open document's current
   * collaborative text before recording a commit. Field shapes and env var names copy
   * `apps/api`'s `collab.editUrl`/`editSecret`/`editTls` (`apps/api/src/config/schema-collab.ts`)
   * exactly, so the worker and the API read identical values.
   */
  collab: {
    /** Base URL of the collab server's internal edit endpoint. */
    editUrl: string;
    /** Optional shared secret sent to the collab edit endpoint (must match the collab server's). */
    editSecret: string;
    /** Client mTLS material for the collab edit endpoint. All fields empty disables mTLS (loopback HTTP). */
    editTls: {
      /** Path to the PEM file containing the client certificate presented to the collab edit server. */
      cert: string;
      /** Path to the PEM file containing the client private key. */
      key: string;
      /** Path to the PEM file containing the CA certificate used to verify the collab edit server. */
      ca: string;
    };
  };

  /**
   * Base URL of the API's internal server, which renews the access tokens of guided connections: it
   * holds the OAuth client secrets, and this worker does not.
   */
  apiInternalUrl: string;

  /** Client mTLS material for that server. All fields empty disables mTLS (loopback HTTP). */
  apiInternalTls: {
    /** Path to the PEM file containing the client certificate presented to the API. */
    cert: string;
    /** Path to the PEM file containing the client private key. */
    key: string;
    /** Path to the PEM file containing the CA certificate used to verify the API's internal server. */
    ca: string;
  };

  /**
   * Maximum repository size (megabytes) permitted for import/clone. Same env var, format, and
   * default as `apps/api`'s `git.maxRepoSizeMB` (`apps/api/src/config/schema-git.ts`), so the two
   * never drift. Enforced by `RealGitCommandRunner.clone` against the cloned working tree, before
   * every tracked file's bytes are read into memory.
   */
  maxRepoSizeMB: number;

  /**
   * File size (bytes) at or above which a staged file is tracked as a Git LFS object rather than
   * stored inline. Same env var, format, and default as `apps/api`'s `git.lfsThresholdBytes`
   * (`apps/api/src/config/schema-git.ts`), so the two never drift. Enforced by
   * `RealGitCommandRunner.stage`.
   */
  lfsThresholdBytes: number;

  /** Interface the internal git-ops RPC server binds to (loopback by default for safety). */
  internalGitHost: string;
  /** Port for the internal HTTP server the API calls to run git short ops (status, stage, unstage, commit). */
  internalGitPort: number;
  /** Optional shared secret enforced on the internal git-ops endpoint. Empty disables the check (loopback-trust, development only — set this in production). */
  internalGitSecret: string;
  /** Server mTLS material for the internal git-ops endpoint. All fields empty disables mTLS (loopback HTTP). */
  internalGitTls: {
    /** Path to the PEM file containing the server certificate. */
    cert: string;
    /** Path to the PEM file containing the server private key. */
    key: string;
    /** Path to the PEM file containing the CA certificate used to verify the API client certificate. */
    clientCa: string;
  };
}

/** Creates a new convict configuration instance for the git-worker application. */
export function createGitWorkerConfig() {
  return convict<GitWorkerConfig>({
    storageRoot: {
      doc: "Root directory for per-project file storage (shared with apps/api and apps/collab). Each project's git working tree lives at `<storageRoot>/<projectId>/`.",
      format: String,
      default: './storage',
      env: 'ASCIIDOCOLLAB_STORAGE_PATH',
    },
    contentStorageRoot: {
      doc: "Root directory for the content-bytes projection of project files (what ProjectFileStore reads/writes). MUST match apps/api's storage.path exactly — wired to the same ASCIIDOCOLLAB_STORAGE_PATH env var so it cannot drift from storageRoot or from apps/api's own configuration.",
      format: String,
      default: './storage',
      env: 'ASCIIDOCOLLAB_STORAGE_PATH',
    },
    conflictStoreRoot: {
      doc: "Root directory for the off-working-tree conflict stage store (captured base/ours/theirs blobs and pre-operation undo snapshots). MUST be a sibling of storageRoot's per-project working trees, never nested inside one — a pull or switch stages all working-tree content (and would commit it), and an import replaces the working tree wholesale (and would delete it).",
      format: String,
      default: './storage-git-conflicts',
      env: 'ASCIIDOCOLLAB_GIT_CONFLICT_STORE_ROOT',
    },
    databaseUrl: {
      doc: 'PostgreSQL connection URL.',
      format: String,
      default: '',
      sensitive: true,
      env: 'ASCIIDOCOLLAB_DATABASE_URL',
    },
    credentialEncryptionKey: {
      doc: "AES-256-GCM key (base64, 32 bytes) for decrypting stored git credential tokens. Must match apps/api's git.credentialEncryptionKey (e.g. openssl rand -base64 32).",
      format: String,
      default: '',
      sensitive: true,
      env: 'ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY',
    },
    workerId: {
      doc: "This worker's identity: a running operation is only resumed by the worker that claimed it. Give every worker that runs at the same time its own, and keep it across restarts; two live processes never share one (the second refuses to start). A worker that will not come back is released with `node dist/release-worker.js`.",
      format: workerIdentity,
      default: 'git-worker',
      env: 'ASCIIDOCOLLAB_GIT_WORKER_ID',
    },
    pollIntervalMs: {
      doc: 'Milliseconds the run loop sleeps between claim attempts when there is nothing queued.',
      format: positiveInt,
      default: 2000,
      env: 'ASCIIDOCOLLAB_GIT_WORKER_POLL_INTERVAL_MS',
    },
    heartbeatIntervalMs: {
      doc: 'Milliseconds between heartbeat refreshes for a job currently running.',
      format: positiveInt,
      default: 15_000,
      env: 'ASCIIDOCOLLAB_GIT_WORKER_HEARTBEAT_INTERVAL_MS',
    },
    staleHeartbeatAfterMs: {
      doc: 'Milliseconds a RUNNING operation may go without a heartbeat before it is reclaimed as abandoned.',
      format: positiveInt,
      default: 60_000,
      env: 'ASCIIDOCOLLAB_GIT_WORKER_STALE_HEARTBEAT_AFTER_MS',
    },
    maxConcurrentOperations: {
      doc: 'Maximum number of queued operations this worker runs at the same time, each for a different project, so that one long import does not hold up the pulls of every other project.',
      format: positiveInt,
      default: 4,
      env: 'ASCIIDOCOLLAB_GIT_WORKER_MAX_CONCURRENT_OPERATIONS',
    },
    backgroundRefreshIntervalMs: {
      doc: 'Milliseconds between background remote fetches of a repository somebody has open (also the sleep between sweeps). At most one fetch per repository per interval, however many members have it open.',
      format: positiveInt,
      default: 10_000,
      env: 'ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_INTERVAL_MS',
    },
    backgroundRefreshIdleIntervalMs: {
      doc: 'Milliseconds between background remote fetches of a repository nobody has open. Keeps the provider traffic of dormant repositories low.',
      format: positiveInt,
      default: 300_000,
      env: 'ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_IDLE_INTERVAL_MS',
    },
    backgroundRefreshActiveWindowMs: {
      doc: 'Milliseconds after the last status read from an open project tab that the project still counts as open for the faster refresh interval.',
      format: positiveInt,
      default: 60_000,
      env: 'ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_ACTIVE_WINDOW_MS',
    },
    backgroundRefreshEnabled: {
      doc: 'Whether the background remote-refresh scheduler runs. Defaults to true; false disables periodic remote fetching.',
      format: Boolean,
      default: true,
      env: 'ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_ENABLED',
    },
    backgroundRefreshMaxConcurrency: {
      doc: 'Maximum number of connected repositories the background remote-refresh scheduler enqueues concurrently within a single sweep. Each slot performs a database enqueue of a FETCH operation, not an outbound git fetch — the run loop then claims those operations, at most maxConcurrentOperations at a time. Bounds per-sweep enqueue work so a large repository table cannot make a sweep run continuously.',
      format: positiveInt,
      default: 4,
      env: 'ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_MAX_CONCURRENCY',
    },
    egressAllowedHosts: {
      doc: "Comma-separated hostnames this worker's git network operations may reach. Must match apps/api's git.egress.allowedHosts; defaults cover the hosted providers (GitHub, GitLab.com, Bitbucket Cloud); add a self-hosted server such as Bitbucket Data Center.",
      format: 'comma-separated-strings',
      default: [...DEFAULT_ALLOWED_GIT_HOSTS],
      env: 'ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS',
    },
    webhookPublicBaseUrl: {
      doc: "Public origin providers reach this instance's API at (e.g. https://docs.example.com), used to build push webhook delivery URLs. Empty disables webhooks; repositories are then kept current by background polling.",
      format: optionalPublicBaseUrl,
      default: '',
      env: 'ASCIIDOCOLLAB_GIT_WEBHOOK_PUBLIC_BASE_URL',
    },
    webhookSafetyNetIntervalMs: {
      doc: 'Milliseconds between safety-net background fetches of a repository whose push webhook is active.',
      format: positiveInt,
      default: 600_000,
      env: 'ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_SAFETY_NET_INTERVAL_MS',
    },
    webhookRegistrationRetryIntervalMs: {
      doc: 'Milliseconds between two failed push webhook registration attempts for one repository. A credential rotation retries at once.',
      format: positiveInt,
      default: 3_600_000,
      env: 'ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_REGISTRATION_RETRY_INTERVAL_MS',
    },
    webhookVerifyIntervalMs: {
      doc: 'Milliseconds between two checks that an active push webhook still exists on its provider; a deleted one is registered again.',
      format: positiveInt,
      default: 3_600_000,
      env: 'ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_VERIFY_INTERVAL_MS',
    },
    webhookProviderTimeoutMs: {
      doc: 'Timeout in milliseconds for each provider REST call that registers or deletes a push webhook.',
      format: positiveInt,
      default: 10_000,
      env: 'ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_PROVIDER_TIMEOUT_MS',
    },
    webhookGithubApiUrl: {
      doc: "GitHub's REST API base URL for github.com remotes. GitHub Enterprise Server remotes use <host>/api/v3 regardless.",
      format: httpUrl,
      default: 'https://api.github.com',
      env: 'ASCIIDOCOLLAB_GIT_WEBHOOK_GITHUB_API_URL',
    },
    webhookBitbucketCloudApiUrl: {
      doc: "Bitbucket Cloud's REST API base URL for bitbucket.org remotes.",
      format: httpUrl,
      default: 'https://api.bitbucket.org/2.0',
      env: 'ASCIIDOCOLLAB_GIT_WEBHOOK_BITBUCKET_API_URL',
    },
    devLoopbackRemoteHosts: {
      doc: 'DEVELOPMENT ONLY. Comma-separated allowlisted hosts that may resolve to loopback, so a local git server can stand in for a provider. Empty by default; the worker refuses to start with this set when NODE_ENV=production.',
      format: 'comma-separated-strings',
      default: [],
      env: 'ASCIIDOCOLLAB_GIT_DEV_LOOPBACK_REMOTE_HOSTS',
    },
    caBundlePath: {
      doc: 'Absolute path of an extra PEM CA bundle git trusts for HTTPS remotes (http.sslCAInfo), for a self-hosted server signed by an internal CA. Empty trusts the system store alone. TLS verification cannot be disabled.',
      format: (value: unknown) => {
        if (typeof value !== 'string') throw new TypeError('must be a string');
        if (value.length > 0 && !path.isAbsolute(value)) throw new Error('must be an absolute path');
      },
      default: '',
      env: 'ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH',
    },
    userDataCenterServers: {
      doc: 'Whether a Bitbucket Data Center connection may reach the server it names (HTTPS only, after it proves to be Bitbucket) without that host being on the egress allowlist, private networks included. Loopback, link-local/metadata, unspecified and multicast addresses stay refused. "disabled" restores allowlist-only behaviour.',
      format: ['enabled', 'disabled'],
      default: 'enabled',
      env: 'ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS',
    },
    internalHosts: {
      doc: 'Comma-separated hosts from ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS that may resolve to private networks (RFC 1918, CGNAT, IPv6 unique-local), such as a self-managed GitLab or GitHub Enterprise Server inside the company network. Connections to them are HTTPS only and pinned to the addresses vetted for them; loopback, link-local and cloud metadata addresses stay refused. Empty by default.',
      format: 'comma-separated-strings',
      default: [],
      env: 'ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS',
    },
    userDataCenterDenyCidrs: {
      doc: 'Comma-separated CIDRs (IPv4 or IPv6) a user-named Bitbucket Data Center server may never resolve into, e.g. the networks of internal services that must not be reached.',
      format: 'comma-separated-cidrs',
      default: [],
      env: 'ASCIIDOCOLLAB_GIT_USER_DATACENTER_DENY_CIDRS',
    },
    collab: {
      editUrl: {
        doc: "Base URL of the collab server's internal edit endpoint. Must match apps/api's collab.editUrl.",
        format: String,
        default: 'http://127.0.0.1:4003',
        env: 'ASCIIDOCOLLAB_COLLAB_EDIT_URL',
      },
      editSecret: {
        doc: "Optional shared secret sent to the collab edit endpoint; must match the collab server's ASCIIDOCOLLAB_COLLAB_INTERNAL_EDIT_SECRET. Empty relies on loopback isolation.",
        format: String,
        default: '',
        sensitive: true,
        env: 'ASCIIDOCOLLAB_COLLAB_EDIT_SECRET',
      },
      editTls: {
        cert: {
          doc: 'Path to PEM file containing the client certificate presented to the collab edit server (mTLS). Empty disables mTLS.',
          format: String,
          default: '',
          env: 'ASCIIDOCOLLAB_COLLAB_EDIT_TLS_CERT',
        },
        key: {
          doc: 'Path to PEM file containing the client private key for the collab edit mTLS connection.',
          format: String,
          default: '',
          env: 'ASCIIDOCOLLAB_COLLAB_EDIT_TLS_KEY',
        },
        ca: {
          doc: 'Path to PEM file containing the CA certificate used to verify the collab edit server certificate.',
          format: String,
          default: '',
          env: 'ASCIIDOCOLLAB_COLLAB_EDIT_TLS_CA',
        },
      },
    },
    apiInternalUrl: {
      doc: "Base URL of the API's internal server, asked to renew the access token of a guided connection before it runs out. Must match apps/api's collab.internalHost/internalPort.",
      format: httpUrl,
      default: `http://127.0.0.1:${COLLAB_INTERNAL_PORT_DEFAULT}`,
      env: 'ASCIIDOCOLLAB_GIT_WORKER_API_INTERNAL_URL',
    },
    apiInternalTls: {
      cert: {
        doc: "Path to PEM file containing the client certificate presented to the API's internal server (mTLS). Empty disables mTLS.",
        format: String,
        default: '',
        env: 'ASCIIDOCOLLAB_GIT_WORKER_API_INTERNAL_TLS_CERT',
      },
      key: {
        doc: "Path to PEM file containing the client private key for the mTLS connection to the API's internal server.",
        format: String,
        default: '',
        env: 'ASCIIDOCOLLAB_GIT_WORKER_API_INTERNAL_TLS_KEY',
      },
      ca: {
        doc: "Path to PEM file containing the CA certificate used to verify the API's internal server.",
        format: String,
        default: '',
        env: 'ASCIIDOCOLLAB_GIT_WORKER_API_INTERNAL_TLS_CA',
      },
    },
    maxRepoSizeMB: {
      doc: 'Maximum repository size (megabytes) permitted for import/clone. Must match apps/api\'s git.maxRepoSizeMB.',
      format: positiveInt,
      default: 500,
      env: 'ASCIIDOCOLLAB_GIT_MAX_REPO_SIZE_MB',
    },
    lfsThresholdBytes: {
      doc: "File size (bytes) at or above which a staged file is tracked as a Git LFS object rather than stored inline. Must match apps/api's git.lfsThresholdBytes.",
      format: positiveInt,
      default: 10_485_760, // 10 MiB
      env: 'ASCIIDOCOLLAB_GIT_LFS_THRESHOLD_BYTES',
    },
    internalGitHost: {
      doc: 'Interface the internal git-ops RPC server binds to. Defaults to loopback; do not expose publicly.',
      format: String,
      default: '127.0.0.1',
      env: 'ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_HOST',
    },
    internalGitPort: {
      doc: 'Port for the internal HTTP server the API calls to run git short ops (status, stage, unstage, commit).',
      format: 'port',
      default: 4010,
      env: 'ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_PORT',
    },
    internalGitSecret: {
      doc: 'Optional shared secret enforced on the internal git-ops endpoint. Empty disables the check (loopback-trust, development only — set this in production).',
      format: String,
      default: '',
      sensitive: true,
      env: 'ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_SECRET',
    },
    internalGitTls: {
      cert: {
        doc: 'Path to PEM file containing the server certificate for the internal git-ops mTLS server. Empty disables mTLS (loopback HTTP only).',
        format: String,
        default: '',
        env: 'ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_TLS_CERT',
      },
      key: {
        doc: 'Path to PEM file containing the server private key for the internal git-ops mTLS server.',
        format: String,
        default: '',
        env: 'ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_TLS_KEY',
      },
      clientCa: {
        doc: 'Path to PEM file containing the CA certificate used to verify the API client certificate.',
        format: String,
        default: '',
        env: 'ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_TLS_CLIENT_CA',
      },
    },
  });
}

/**
 * Refuses a production start with the development loopback exemption configured. The exemption
 * reopens loopback to git egress — harmless against a developer's own git server, an SSRF path to
 * every loopback service in production — so it must never survive into a deployed worker.
 *
 * @param loopbackHosts - The configured `devLoopbackRemoteHosts`.
 * @param nodeEnvironment - The process's `NODE_ENV`.
 * @throws {Error} When `nodeEnvironment` is `production` and any loopback host is configured.
 */
export function assertLoopbackExemptionOutsideProduction(
  loopbackHosts: readonly string[],
  nodeEnvironment: string | undefined,
): void {
  if (nodeEnvironment === 'production' && loopbackHosts.length > 0) {
    throw new Error(
      'ASCIIDOCOLLAB_GIT_DEV_LOOPBACK_REMOTE_HOSTS is a development-only setting and must be empty when NODE_ENV=production.',
    );
  }
}

/**
 * Refuses to start with an internal host that is not on the egress allowlist: the internal list only
 * relaxes which addresses an allowed host may resolve to, so such an entry would silently do nothing.
 *
 * @param internalHosts - The configured `internalHosts`.
 * @param allowedHosts - The configured `egressAllowedHosts`.
 * @throws {Error} Naming every internal host missing from the allowlist.
 */
export function assertInternalHostsAllowlisted(
  internalHosts: readonly string[],
  allowedHosts: readonly string[],
): void {
  const allowed = new Set(allowedHosts.map((host) => host.toLowerCase()));
  const missing = internalHosts.filter((host) => !allowed.has(host.toLowerCase()));
  if (missing.length > 0) {
    throw new Error(
      `ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS lists ${missing.join(', ')}, which ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS does not. Add each internal host to the allowlist too.`,
    );
  }
}

/**
 * Refuses to start without a usable credential encryption key: every stored token is decrypted with
 * it, so a worker without one would start, claim operations and fail each of them on its credential.
 *
 * @param key - The configured `credentialEncryptionKey`.
 * @throws {Error} When the key is empty or does not decode to 32 bytes.
 */
export function assertCredentialEncryptionKey(key: string): void {
  if (key.length === 0) {
    throw new Error(
      "ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY is not set. The git worker decrypts every stored access token with it; set it to the same value as the API's (openssl rand -base64 32).",
    );
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(key) || Buffer.from(key, 'base64').length !== 32) {
    throw new Error(
      "ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32), and the same value as the API's.",
    );
  }
}

/**
 * Refuses to start with a configured CA bundle the worker cannot read, so a typo surfaces at startup
 * as a named setting instead of as every HTTPS remote failing certificate verification later.
 *
 * @param bundlePath - The configured `caBundlePath`; empty means none is configured.
 * @returns Resolves when no bundle is configured or the configured one is readable.
 * @throws {Error} When a bundle is configured but cannot be read.
 */
export async function assertReadableCaBundle(bundlePath: string): Promise<void> {
  if (bundlePath.length === 0) return;
  try {
    await access(bundlePath, constants.R_OK);
  } catch {
    throw new Error(`ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH points at a file that cannot be read: ${bundlePath}`);
  }
}
