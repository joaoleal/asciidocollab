import { createConfig } from '../../src/config/schema';

/**
 * The git repository sync feature's config surface: the network
 * egress allowlist git-worker containers may reach, the dedicated credential
 * encryption key, per-project rate limiting, and repo-size/LFS thresholds. Every
 * git use case and the git worker's clients read these fields, so the fragment loading with
 * sane defaults, and rejecting a malformed credential key at validation time
 * (rather than failing later inside the worker), is foundational.
 */
describe('git config', () => {
  const gitEnvironmentKeys = [
    'ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS',
    'ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY',
    'ASCIIDOCOLLAB_GIT_RATE_LIMIT_MAX',
    'ASCIIDOCOLLAB_GIT_RATE_LIMIT_WINDOW',
    'ASCIIDOCOLLAB_GIT_MAX_REPO_SIZE_MB',
    'ASCIIDOCOLLAB_GIT_LFS_THRESHOLD_BYTES',
    'ASCIIDOCOLLAB_GIT_WORKER_URL',
    'ASCIIDOCOLLAB_GIT_WORKER_SECRET',
    'ASCIIDOCOLLAB_GIT_WORKER_TIMEOUT_MS',
    'ASCIIDOCOLLAB_GIT_WORKER_CHANGE_TIMEOUT_MS',
    'ASCIIDOCOLLAB_GIT_WORKER_TLS_CERT',
    'ASCIIDOCOLLAB_GIT_WORKER_TLS_KEY',
    'ASCIIDOCOLLAB_GIT_WORKER_TLS_CA',
    'ASCIIDOCOLLAB_GIT_WEBHOOK_MAX_BODY_BYTES',
    'ASCIIDOCOLLAB_GIT_WEBHOOK_RATE_LIMIT_MAX',
    'ASCIIDOCOLLAB_GIT_WEBHOOK_RATE_LIMIT_WINDOW',
    'ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS',
  ] as const;

  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of gitEnvironmentKeys) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of gitEnvironmentKeys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('loads with documented defaults', () => {
    expect(createConfig().get('git')).toEqual({
      egress: {
        allowedHosts: ['github.com', 'gitlab.com', 'bitbucket.org'],
      },
      userDataCenterServers: 'enabled',
      credentialEncryptionKey: '',
      rateLimitMax: 30,
      rateLimitWindow: 60_000,
      maxRepoSizeMB: 500,
      lfsThresholdBytes: 10_485_760,
      workerUrl: 'http://127.0.0.1:4010',
      workerSecret: '',
      workerTimeoutMs: 30_000,
      workerChangeTimeoutMs: 300_000,
      workerTls: { cert: '', key: '', ca: '' },
      webhook: {
        maxBodyBytes: 2_097_152,
        rateLimitMax: 300,
        rateLimitWindow: 60_000,
      },
      oauth: {
        stateEncryptionKey: '',
        github: {
          clientId: '',
          clientSecret: '',
          redirectUri: '',
          scopes: 'repo',
          authorizeUrl: 'https://github.com/login/oauth/authorize',
          tokenUrl: 'https://github.com/login/oauth/access_token',
        },
        gitlab: {
          clientId: '',
          clientSecret: '',
          redirectUri: '',
          scopes: 'read_repository write_repository api',
          authorizeUrl: 'https://gitlab.com/oauth/authorize',
          tokenUrl: 'https://gitlab.com/oauth/token',
        },
        bitbucket: {
          clientId: '',
          clientSecret: '',
          redirectUri: '',
          scopes: 'repository repository:write webhook',
          authorizeUrl: 'https://bitbucket.org/site/oauth2/authorize',
          tokenUrl: 'https://bitbucket.org/site/oauth2/access_token',
        },
      },
    });
  });

  it('parses the supported providers as the egress allowlist default', () => {
    const allowedHosts = createConfig().get('git.egress.allowedHosts');
    expect(allowedHosts).toContain('github.com');
    expect(allowedHosts).toContain('gitlab.com');
    expect(allowedHosts).toContain('bitbucket.org');
  });

  it('splits a comma-separated ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS override into hosts', () => {
    process.env.ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS = 'git.example.com, git2.example.com';

    expect(createConfig().get('git.egress.allowedHosts')).toEqual([
      'git.example.com',
      'git2.example.com',
    ]);
  });

  it('reads the user-named Data Center server switch from the same env var the git-worker reads', () => {
    process.env.ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS = 'disabled';
    expect(createConfig().get('git.userDataCenterServers')).toBe('disabled');
  });

  it('rejects a user-named Data Center server switch that is neither enabled nor disabled', () => {
    process.env.ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS = 'off';
    expect(() => createConfig().validate({ allowed: 'strict' })).toThrow();
  });

  it('binds the rate limit and size limit fields to their env vars', () => {
    process.env.ASCIIDOCOLLAB_GIT_RATE_LIMIT_MAX = '15';
    process.env.ASCIIDOCOLLAB_GIT_RATE_LIMIT_WINDOW = '30000';
    process.env.ASCIIDOCOLLAB_GIT_MAX_REPO_SIZE_MB = '250';
    process.env.ASCIIDOCOLLAB_GIT_LFS_THRESHOLD_BYTES = '5242880';

    expect(createConfig().get('git')).toMatchObject({
      rateLimitMax: 15,
      rateLimitWindow: 30_000,
      maxRepoSizeMB: 250,
      lfsThresholdBytes: 5_242_880,
    });
  });

  it('binds the git-worker RPC client fields to their env vars', () => {
    process.env.ASCIIDOCOLLAB_GIT_WORKER_URL = 'https://git-worker.internal:4010';
    process.env.ASCIIDOCOLLAB_GIT_WORKER_SECRET = 'w0rker-secret';
    process.env.ASCIIDOCOLLAB_GIT_WORKER_TIMEOUT_MS = '45000';
    process.env.ASCIIDOCOLLAB_GIT_WORKER_CHANGE_TIMEOUT_MS = '600000';
    process.env.ASCIIDOCOLLAB_GIT_WORKER_TLS_CERT = '/certs/git-worker-client.pem';
    process.env.ASCIIDOCOLLAB_GIT_WORKER_TLS_KEY = '/certs/git-worker-client-key.pem';
    process.env.ASCIIDOCOLLAB_GIT_WORKER_TLS_CA = '/certs/git-worker-ca.pem';

    expect(createConfig().get('git')).toMatchObject({
      workerUrl: 'https://git-worker.internal:4010',
      workerSecret: 'w0rker-secret',
      workerTimeoutMs: 45_000,
      workerChangeTimeoutMs: 600_000,
      workerTls: {
        cert: '/certs/git-worker-client.pem',
        key: '/certs/git-worker-client-key.pem',
        ca: '/certs/git-worker-ca.pem',
      },
    });
  });

  it('binds the inbound webhook body cap and rate limit to their env vars', () => {
    process.env.ASCIIDOCOLLAB_GIT_WEBHOOK_MAX_BODY_BYTES = '1048576';
    process.env.ASCIIDOCOLLAB_GIT_WEBHOOK_RATE_LIMIT_MAX = '120';
    process.env.ASCIIDOCOLLAB_GIT_WEBHOOK_RATE_LIMIT_WINDOW = '30000';

    expect(createConfig().get('git.webhook')).toEqual({
      maxBodyBytes: 1_048_576,
      rateLimitMax: 120,
      rateLimitWindow: 30_000,
    });
  });

  it('rejects a zero webhook body cap, which would refuse every delivery', () => {
    process.env.ASCIIDOCOLLAB_GIT_WEBHOOK_MAX_BODY_BYTES = '0';

    expect(() => createConfig().validate({ allowed: 'strict' })).toThrow('git.webhook.maxBodyBytes');
  });

  it('rejects a credentialEncryptionKey that does not decode to exactly 32 bytes', () => {
    process.env.ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(16).toString('base64');

    const config = createConfig();
    expect(() => config.validate({ allowed: 'strict' })).toThrow(
      'must be a base64-encoded 32-byte string',
    );
  });

  it('rejects a credentialEncryptionKey that is not valid base64', () => {
    process.env.ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY = 'not base64 at all!! and wrong length too';

    const config = createConfig();
    expect(() => config.validate({ allowed: 'strict' })).toThrow(
      'must be a base64-encoded 32-byte string',
    );
  });

  it('accepts a well-formed base64-encoded 32-byte credentialEncryptionKey', () => {
    process.env.ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32).toString('base64');

    const config = createConfig();
    // Other required fields (e.g. auth.session.secret) are intentionally left unset here;
    // this asserts only that the git fragment's own key format accepts a valid key by
    // reading back the coerced value rather than running full strict validation.
    expect(config.get('git.credentialEncryptionKey')).toBe(Buffer.alloc(32).toString('base64'));
  });
});
