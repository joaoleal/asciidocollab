import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  assertCredentialEncryptionKey,
  assertInternalHostsAllowlisted,
  assertLoopbackExemptionOutsideProduction,
  assertReadableCaBundle,
  createGitWorkerConfig,
  webhookCallbackUrlBuilder,
} from '../../src/config/git-worker-config.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';

describe('createGitWorkerConfig', () => {
  afterEach(() => {
    delete process.env.ASCIIDOCOLLAB_STORAGE_PATH;
    delete process.env.ASCIIDOCOLLAB_DATABASE_URL;
    delete process.env.ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY;
    delete process.env.ASCIIDOCOLLAB_GIT_WORKER_ID;
    delete process.env.ASCIIDOCOLLAB_GIT_WORKER_POLL_INTERVAL_MS;
    delete process.env.ASCIIDOCOLLAB_GIT_WORKER_HEARTBEAT_INTERVAL_MS;
    delete process.env.ASCIIDOCOLLAB_GIT_WORKER_STALE_HEARTBEAT_AFTER_MS;
    delete process.env.ASCIIDOCOLLAB_GIT_WORKER_MAX_CONCURRENT_OPERATIONS;
    delete process.env.ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_INTERVAL_MS;
    delete process.env.ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_ENABLED;
    delete process.env.ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_MAX_CONCURRENCY;
    delete process.env.ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_IDLE_INTERVAL_MS;
    delete process.env.ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_ACTIVE_WINDOW_MS;
    delete process.env.ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS;
    delete process.env.ASCIIDOCOLLAB_GIT_DEV_LOOPBACK_REMOTE_HOSTS;
    delete process.env.ASCIIDOCOLLAB_GIT_CONFLICT_STORE_ROOT;
    delete process.env.ASCIIDOCOLLAB_GIT_MAX_REPO_SIZE_MB;
    delete process.env.ASCIIDOCOLLAB_GIT_LFS_THRESHOLD_BYTES;
    delete process.env.ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH;
    delete process.env.ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS;
    delete process.env.ASCIIDOCOLLAB_GIT_USER_DATACENTER_DENY_CIDRS;
    delete process.env.ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS;
    delete process.env.ASCIIDOCOLLAB_GIT_WEBHOOK_PUBLIC_BASE_URL;
    delete process.env.ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_SAFETY_NET_INTERVAL_MS;
    delete process.env.ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_REGISTRATION_RETRY_INTERVAL_MS;
    delete process.env.ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_PROVIDER_TIMEOUT_MS;
    delete process.env.ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_VERIFY_INTERVAL_MS;
    delete process.env.ASCIIDOCOLLAB_GIT_WEBHOOK_GITHUB_API_URL;
    delete process.env.ASCIIDOCOLLAB_GIT_WEBHOOK_BITBUCKET_API_URL;
  });

  it('runs as one fixed worker identity unless told otherwise, so a single worker needs no setting', () => {
    expect(createGitWorkerConfig().get('workerId')).toBe('git-worker');
    process.env.ASCIIDOCOLLAB_GIT_WORKER_ID = 'git-worker-2';
    expect(createGitWorkerConfig().get('workerId')).toBe('git-worker-2');
  });

  it.each(['', 'two words', 'x'.repeat(65), 'ü'])('refuses the worker identity %j', (workerId) => {
    process.env.ASCIIDOCOLLAB_GIT_WORKER_ID = workerId;
    expect(() => createGitWorkerConfig().validate({ allowed: 'strict' })).toThrow();
  });

  it('runs four operations at a time unless told otherwise', () => {
    expect(createGitWorkerConfig().get('maxConcurrentOperations')).toBe(4);
    process.env.ASCIIDOCOLLAB_GIT_WORKER_MAX_CONCURRENT_OPERATIONS = '1';
    expect(createGitWorkerConfig().get('maxConcurrentOperations')).toBe(1);
  });

  it('refuses a worker that could run no operation at all', () => {
    process.env.ASCIIDOCOLLAB_GIT_WORKER_MAX_CONCURRENT_OPERATIONS = '0';
    expect(() => createGitWorkerConfig().validate({ allowed: 'strict' })).toThrow();
  });

  it('leaves webhooks disabled by default, so polling stays the default behind NAT', () => {
    const config = createGitWorkerConfig();

    expect(config.get('webhookPublicBaseUrl')).toBe('');
    expect(webhookCallbackUrlBuilder(config.get('webhookPublicBaseUrl'))).toBeNull();
  });

  it('builds delivery URLs under the configured public base URL, tolerating a trailing slash', () => {
    process.env.ASCIIDOCOLLAB_GIT_WEBHOOK_PUBLIC_BASE_URL = 'https://docs.example.com/';

    const config = createGitWorkerConfig();
    config.validate({ allowed: 'strict' });
    const build = webhookCallbackUrlBuilder(config.get('webhookPublicBaseUrl'));

    expect(build?.('gitlab', '550e8400-e29b-41d4-a716-446655440010')).toBe(
      'https://docs.example.com/api/git/webhooks/gitlab/550e8400-e29b-41d4-a716-446655440010',
    );
  });

  it.each(['docs.example.com', 'ftp://docs.example.com', 'https://docs.example.com/?x=1', 'https://user:pw@docs.example.com'])(
    'rejects %s as a webhook public base URL',
    (value) => {
      process.env.ASCIIDOCOLLAB_GIT_WEBHOOK_PUBLIC_BASE_URL = value;
      expect(() => createGitWorkerConfig().validate({ allowed: 'strict' })).toThrow();
    },
  );

  it('defaults the webhook safety-net poll well above the open-repository interval, with hourly retries', () => {
    const config = createGitWorkerConfig();

    expect(config.get('webhookSafetyNetIntervalMs')).toBe(600_000);
    expect(config.get('webhookRegistrationRetryIntervalMs')).toBe(3_600_000);
    expect(config.get('webhookProviderTimeoutMs')).toBe(10_000);
    expect(config.get('webhookGithubApiUrl')).toBe('https://api.github.com');
    expect(config.get('webhookBitbucketCloudApiUrl')).toBe('https://api.bitbucket.org/2.0');
  });

  it('reads the webhook intervals and provider API URLs from their env vars', () => {
    process.env.ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_SAFETY_NET_INTERVAL_MS = '300000';
    process.env.ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_REGISTRATION_RETRY_INTERVAL_MS = '60000';
    process.env.ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_PROVIDER_TIMEOUT_MS = '5000';
    process.env.ASCIIDOCOLLAB_GIT_WEBHOOK_GITHUB_API_URL = 'https://github.example.com/api/v3';
    process.env.ASCIIDOCOLLAB_GIT_WEBHOOK_BITBUCKET_API_URL = 'https://bitbucket-api.example.com/2.0';

    const config = createGitWorkerConfig();
    config.validate({ allowed: 'strict' });

    expect(config.get('webhookSafetyNetIntervalMs')).toBe(300_000);
    expect(config.get('webhookRegistrationRetryIntervalMs')).toBe(60_000);
    expect(config.get('webhookProviderTimeoutMs')).toBe(5000);
    expect(config.get('webhookGithubApiUrl')).toBe('https://github.example.com/api/v3');
    expect(config.get('webhookBitbucketCloudApiUrl')).toBe('https://bitbucket-api.example.com/2.0');
  });

  it('checks active webhooks still exist hourly by default, and reads the interval from its env var', () => {
    expect(createGitWorkerConfig().get('webhookVerifyIntervalMs')).toBe(3_600_000);

    process.env.ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_VERIFY_INTERVAL_MS = '900000';
    const config = createGitWorkerConfig();
    config.validate({ allowed: 'strict' });

    expect(config.get('webhookVerifyIntervalMs')).toBe(900_000);
  });

  it('defaults the extra git CA bundle to none, so only the system trust store is used', () => {
    expect(createGitWorkerConfig().get('caBundlePath')).toBe('');
  });

  it('reads the extra git CA bundle path from ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH', () => {
    process.env.ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH = '/etc/ssl/internal-ca.pem';

    expect(createGitWorkerConfig().get('caBundlePath')).toBe('/etc/ssl/internal-ca.pem');
  });

  it('rejects a relative CA bundle path, which would resolve differently per working tree', () => {
    process.env.ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH = 'certs/internal-ca.pem';

    expect(() => createGitWorkerConfig().validate({ allowed: 'strict' })).toThrow(/absolute path/);
  });

  it('lets a connection reach its own Bitbucket Data Center server by default, with no extra networks denied', () => {
    const config = createGitWorkerConfig();
    expect(config.get('userDataCenterServers')).toBe('enabled');
    expect(config.get('userDataCenterDenyCidrs')).toEqual([]);
  });

  it('reads the user-named Data Center server switch and deny CIDRs from the environment', () => {
    process.env.ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS = 'disabled';
    process.env.ASCIIDOCOLLAB_GIT_USER_DATACENTER_DENY_CIDRS = '10.20.0.0/16, fd00:ec2::/32';

    const config = createGitWorkerConfig();
    config.validate({ allowed: 'strict' });
    expect(config.get('userDataCenterServers')).toBe('disabled');
    expect(config.get('userDataCenterDenyCidrs')).toEqual(['10.20.0.0/16', 'fd00:ec2::/32']);
  });

  it.each([['on'], ['true'], ['']])('rejects the user-named Data Center server switch value %j', (value) => {
    process.env.ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS = value;

    expect(() => createGitWorkerConfig().validate({ allowed: 'strict' })).toThrow();
  });

  it('rejects a deny CIDR that does not parse, rather than silently denying nothing', () => {
    process.env.ASCIIDOCOLLAB_GIT_USER_DATACENTER_DENY_CIDRS = '10.20.0.0';

    expect(() => createGitWorkerConfig().validate({ allowed: 'strict' })).toThrow(/CIDR/);
  });

  it('defaults storageRoot to ./storage', () => {
    const config = createGitWorkerConfig();

    expect(config.get('storageRoot')).toBe('./storage');
  });

  it('reads storageRoot from ASCIIDOCOLLAB_STORAGE_PATH, shared with apps/api and apps/collab', () => {
    process.env.ASCIIDOCOLLAB_STORAGE_PATH = '/mnt/project-storage';

    const config = createGitWorkerConfig();

    expect(config.get('storageRoot')).toBe('/mnt/project-storage');
  });

  it('defaults contentStorageRoot to ./storage', () => {
    const config = createGitWorkerConfig();

    expect(config.get('contentStorageRoot')).toBe('./storage');
  });

  it('reads contentStorageRoot from the same ASCIIDOCOLLAB_STORAGE_PATH variable as storageRoot and apps/api storage.path, so the two can never drift apart', () => {
    process.env.ASCIIDOCOLLAB_STORAGE_PATH = '/mnt/project-storage';

    const config = createGitWorkerConfig();

    expect(config.get('contentStorageRoot')).toBe('/mnt/project-storage');
    expect(config.get('contentStorageRoot')).toBe(config.get('storageRoot'));
  });

  it('defaults conflictStoreRoot to a path distinct from storageRoot (never nested inside a working tree)', () => {
    const config = createGitWorkerConfig();

    expect(config.get('conflictStoreRoot')).toBe('./storage-git-conflicts');
    expect(config.get('conflictStoreRoot')).not.toBe(config.get('storageRoot'));
  });

  it('reads conflictStoreRoot from its own env var, independent of ASCIIDOCOLLAB_STORAGE_PATH', () => {
    process.env.ASCIIDOCOLLAB_STORAGE_PATH = '/mnt/project-storage';
    process.env.ASCIIDOCOLLAB_GIT_CONFLICT_STORE_ROOT = '/mnt/git-conflicts';

    const config = createGitWorkerConfig();

    expect(config.get('conflictStoreRoot')).toBe('/mnt/git-conflicts');
    expect(config.get('storageRoot')).toBe('/mnt/project-storage');
  });

  it('defaults databaseUrl and credentialEncryptionKey to empty strings', () => {
    const config = createGitWorkerConfig();

    expect(config.get('databaseUrl')).toBe('');
    expect(config.get('credentialEncryptionKey')).toBe('');
  });

  it('reads databaseUrl from ASCIIDOCOLLAB_DATABASE_URL', () => {
    process.env.ASCIIDOCOLLAB_DATABASE_URL = 'postgresql://user:pass@localhost:5432/db';

    const config = createGitWorkerConfig();

    expect(config.get('databaseUrl')).toBe('postgresql://user:pass@localhost:5432/db');
  });

  it('reads credentialEncryptionKey from ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY', () => {
    process.env.ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY = 'a'.repeat(44);

    const config = createGitWorkerConfig();

    expect(config.get('credentialEncryptionKey')).toBe('a'.repeat(44));
  });

  it('defaults the poll/heartbeat/stale-heartbeat timings to bounded, non-zero values', () => {
    const config = createGitWorkerConfig();

    expect(config.get('pollIntervalMs')).toBe(2000);
    expect(config.get('heartbeatIntervalMs')).toBe(15_000);
    expect(config.get('staleHeartbeatAfterMs')).toBe(60_000);
  });

  it('reads the poll/heartbeat/stale-heartbeat timings from their env vars', () => {
    process.env.ASCIIDOCOLLAB_GIT_WORKER_POLL_INTERVAL_MS = '500';
    process.env.ASCIIDOCOLLAB_GIT_WORKER_HEARTBEAT_INTERVAL_MS = '5000';
    process.env.ASCIIDOCOLLAB_GIT_WORKER_STALE_HEARTBEAT_AFTER_MS = '30000';

    const config = createGitWorkerConfig();

    expect(config.get('pollIntervalMs')).toBe(500);
    expect(config.get('heartbeatIntervalMs')).toBe(5000);
    expect(config.get('staleHeartbeatAfterMs')).toBe(30_000);
  });

  it('defaults the background remote-refresh interval to a bounded, non-zero value and enables it', () => {
    const config = createGitWorkerConfig();

    expect(config.get('backgroundRefreshIntervalMs')).toBe(10_000);
    expect(config.get('backgroundRefreshEnabled')).toBe(true);
  });

  it('refreshes a project nobody is viewing far less often than one somebody has open', () => {
    const config = createGitWorkerConfig();

    expect(config.get('backgroundRefreshIdleIntervalMs')).toBe(300_000);
    expect(config.get('backgroundRefreshActiveWindowMs')).toBe(60_000);
    expect(config.get('backgroundRefreshIdleIntervalMs')).toBeGreaterThan(config.get('backgroundRefreshIntervalMs'));
  });

  it('reads the idle refresh interval and the activity window from their env vars', () => {
    process.env.ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_IDLE_INTERVAL_MS = '120000';
    process.env.ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_ACTIVE_WINDOW_MS = '30000';

    const config = createGitWorkerConfig();

    expect(config.get('backgroundRefreshIdleIntervalMs')).toBe(120_000);
    expect(config.get('backgroundRefreshActiveWindowMs')).toBe(30_000);
  });

  it('reads the background remote-refresh interval and enabled flag from their env vars', () => {
    process.env.ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_INTERVAL_MS = '3000';
    process.env.ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_ENABLED = 'false';

    const config = createGitWorkerConfig();

    expect(config.get('backgroundRefreshIntervalMs')).toBe(3000);
    expect(config.get('backgroundRefreshEnabled')).toBe(false);
  });

  it('rejects a zero or negative background remote-refresh interval', () => {
    process.env.ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_INTERVAL_MS = '0';

    const config = createGitWorkerConfig();

    expect(() => config.validate({ allowed: 'strict' })).toThrow();
  });

  it('defaults the background remote-refresh max concurrency to a bounded, non-zero value', () => {
    const config = createGitWorkerConfig();

    expect(config.get('backgroundRefreshMaxConcurrency')).toBe(4);
  });

  it('reads the background remote-refresh max concurrency from its env var', () => {
    process.env.ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_MAX_CONCURRENCY = '10';

    const config = createGitWorkerConfig();

    expect(config.get('backgroundRefreshMaxConcurrency')).toBe(10);
  });

  it('rejects a zero or negative background remote-refresh max concurrency', () => {
    process.env.ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_MAX_CONCURRENCY = '0';

    const config = createGitWorkerConfig();

    expect(() => config.validate({ allowed: 'strict' })).toThrow();
  });

  it('defaults egressAllowedHosts to the supported providers (GitHub, GitLab, Bitbucket)', () => {
    const config = createGitWorkerConfig();

    expect(config.get('egressAllowedHosts')).toEqual(['github.com', 'gitlab.com', 'bitbucket.org']);
  });

  it('reads egressAllowedHosts from ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS as a comma-separated list', () => {
    process.env.ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS = 'git.example.com, self-hosted.internal';

    const config = createGitWorkerConfig();

    expect(config.get('egressAllowedHosts')).toEqual(['git.example.com', 'self-hosted.internal']);
  });

  it('defaults devLoopbackRemoteHosts to empty, so loopback remotes stay refused unless opted in', () => {
    expect(createGitWorkerConfig().get('devLoopbackRemoteHosts')).toEqual([]);
  });

  it('reads devLoopbackRemoteHosts from ASCIIDOCOLLAB_GIT_DEV_LOOPBACK_REMOTE_HOSTS as a comma-separated list', () => {
    process.env.ASCIIDOCOLLAB_GIT_DEV_LOOPBACK_REMOTE_HOSTS = '127.0.0.1, localhost';

    expect(createGitWorkerConfig().get('devLoopbackRemoteHosts')).toEqual(['127.0.0.1', 'localhost']);
  });

  it('defaults maxRepoSizeMB and lfsThresholdBytes to the same values as apps/api\'s git schema', () => {
    const config = createGitWorkerConfig();

    expect(config.get('maxRepoSizeMB')).toBe(500);
    expect(config.get('lfsThresholdBytes')).toBe(10_485_760);
  });

  it('reads maxRepoSizeMB and lfsThresholdBytes from the same env vars as apps/api\'s git schema', () => {
    process.env.ASCIIDOCOLLAB_GIT_MAX_REPO_SIZE_MB = '250';
    process.env.ASCIIDOCOLLAB_GIT_LFS_THRESHOLD_BYTES = '1048576';

    const config = createGitWorkerConfig();

    expect(config.get('maxRepoSizeMB')).toBe(250);
    expect(config.get('lfsThresholdBytes')).toBe(1_048_576);
  });

  it('accepts an already-split egressAllowedHosts array unchanged (config file or programmatic load)', () => {
    const config = createGitWorkerConfig();
    config.load({ egressAllowedHosts: ['git.example.com', 'self-hosted.internal'] });

    expect(() => config.validate({ allowed: 'strict' })).not.toThrow();
    expect(config.get('egressAllowedHosts')).toEqual(['git.example.com', 'self-hosted.internal']);
  });

  it('rejects an egressAllowedHosts value that is neither a string nor an array', () => {
    const config = createGitWorkerConfig();
    config.load({ egressAllowedHosts: 42 });

    expect(() => config.validate({ allowed: 'strict' })).toThrow(/must be an array of strings/);
  });

  it('rejects an egressAllowedHosts array holding an empty or non-string host', () => {
    const config = createGitWorkerConfig();
    config.load({ egressAllowedHosts: ['github.com', ''] });

    expect(() => config.validate({ allowed: 'strict' })).toThrow(/must be an array of non-empty strings/);
  });

  it('rejects a zero or negative maxRepoSizeMB', () => {
    process.env.ASCIIDOCOLLAB_GIT_MAX_REPO_SIZE_MB = '0';

    const config = createGitWorkerConfig();

    expect(() => config.validate({ allowed: 'strict' })).toThrow();
  });
});

describe('assertLoopbackExemptionOutsideProduction', () => {
  it('refuses a production start with any development loopback host configured', () => {
    expect(() => assertLoopbackExemptionOutsideProduction(['127.0.0.1'], 'production')).toThrow(
      /development-only/,
    );
  });

  it('allows loopback hosts outside production', () => {
    expect(() => assertLoopbackExemptionOutsideProduction(['127.0.0.1'], 'development')).not.toThrow();
    expect(() => assertLoopbackExemptionOutsideProduction(['127.0.0.1'], undefined)).not.toThrow();
  });

  it('allows production when no loopback host is configured', () => {
    expect(() => assertLoopbackExemptionOutsideProduction([], 'production')).not.toThrow();
  });
});

describe('assertReadableCaBundle', () => {
  it('accepts no CA bundle at all', async () => {
    await expect(assertReadableCaBundle('')).resolves.toBeUndefined();
  });

  it('accepts a readable CA bundle file', async () => {
    const directory = await createTestTemporaryDirectory('git-worker-ca-');
    const bundle = path.join(directory, 'ca.pem');
    await writeFile(bundle, '-----BEGIN CERTIFICATE-----\n');

    await expect(assertReadableCaBundle(bundle)).resolves.toBeUndefined();
  });

  it('refuses to start with a CA bundle path that cannot be read, naming the setting', async () => {
    await expect(assertReadableCaBundle('/nonexistent/asciidocollab/ca.pem')).rejects.toThrow(
      /ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH/,
    );
  });
});

describe('internal git servers', () => {
  afterEach(() => {
    delete process.env.ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS;
  });

  it('lists none by default', () => {
    const config = createGitWorkerConfig();
    expect(config.get('internalHosts')).toEqual([]);
  });

  it('reads a comma-separated list from ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS', () => {
    process.env.ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS = 'gitlab.internal, ghe.corp.example';
    const config = createGitWorkerConfig();
    expect(config.get('internalHosts')).toEqual(['gitlab.internal', 'ghe.corp.example']);
  });

  it('refuses to start with an internal host missing from the allowlist, naming it', () => {
    expect(() => assertInternalHostsAllowlisted(['gitlab.internal', 'ghe.corp.example'], ['GitLab.Internal'])).toThrow(
      /ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS lists ghe\.corp\.example, which ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS does not/,
    );
  });

  it('starts when every internal host is allowlisted', () => {
    expect(() => assertInternalHostsAllowlisted(['gitlab.internal'], ['github.com', 'gitlab.internal'])).not.toThrow();
    expect(() => assertInternalHostsAllowlisted([], [])).not.toThrow();
  });
});

describe('assertCredentialEncryptionKey', () => {
  it('refuses to start without a key, saying which setting and how to make one', () => {
    expect(() => assertCredentialEncryptionKey('')).toThrow(
      /ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY is not set.*same value as the API's.*openssl rand -base64 32/,
    );
  });

  it.each([
    ['too short', Buffer.alloc(16).toString('base64')],
    ['not base64', 'not base64 at all!! and wrong length too'],
    ['followed by a newline', `${Buffer.alloc(32).toString('base64')}\n`],
  ])('refuses a key that is %s', (_label, key) => {
    expect(() => assertCredentialEncryptionKey(key)).toThrow(/must be 32 bytes, base64-encoded/);
  });

  it('accepts a 32-byte base64 key', () => {
    expect(() => assertCredentialEncryptionKey(Buffer.alloc(32, 7).toString('base64'))).not.toThrow();
  });

  it('never repeats the key in its message', () => {
    const key = Buffer.from('a key that is too short').toString('base64');
    expect(() => assertCredentialEncryptionKey(key)).toThrow(expect.objectContaining({ message: expect.not.stringContaining(key) }));
  });
});
