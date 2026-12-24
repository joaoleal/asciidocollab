import { loadMcpConfig } from '../src/config.js';

const SECRET = 'service-secret-0123456789-abcdefgh';
const PUBLIC = { ASCIIDOCOLLAB_MCP_PUBLIC_URL: 'https://docs.example.test/', ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET: SECRET };

describe('the MCP server configuration', () => {
  it('needs the public address, since the protected resource metadata is named under it', () => {
    expect(() => loadMcpConfig({ ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET: SECRET })).toThrow(/ASCIIDOCOLLAB_MCP_PUBLIC_URL|publicUrl/);
  });

  it('bounds sessions, streams and failed authentications by default, and accepts pages only from its own origin', () => {
    const config = loadMcpConfig(PUBLIC);

    expect(config.server).toEqual({
      publicUrl: 'https://docs.example.test',
      allowedOrigins: ['https://docs.example.test'],
      maxSessions: 1000,
      maxSessionsPerGrant: 10,
      maxSessionsPerPerson: 50,
      maxConcurrentRequestsPerSession: 8,
      maxConcurrentRequestsPerPerson: 32,
      maxSubscriptionsPerSession: 20,
      sessionIdleMs: 1_800_000,
      streamMaxAgeMs: 7_200_000,
      failedAuthentication: { max: 30, windowMs: 60_000 },
      maxUploadBytes: 20_971_520,
      trustedProxies: [],
      maxBodyReads: { total: 3, perAddress: 3, perPerson: 2 },
    });
    expect(config).toMatchObject({ host: '127.0.0.1', port: 4005, agentApiUrl: 'http://localhost:4000', requestTimeoutMs: 30_000, agentInternalSecret: SECRET });
  });

  it('reads every limit from its variable', () => {
    const config = loadMcpConfig({
      ...PUBLIC,
      ASCIIDOCOLLAB_MCP_HOST: '0.0.0.0',
      ASCIIDOCOLLAB_MCP_PORT: '4100',
      ASCIIDOCOLLAB_MCP_AGENT_API_URL: 'http://api:4000/',
      ASCIIDOCOLLAB_MCP_ALLOWED_ORIGINS: 'https://a.example.test, https://b.example.test',
      ASCIIDOCOLLAB_MCP_MAX_SESSIONS: '5',
      ASCIIDOCOLLAB_MCP_MAX_SESSIONS_PER_GRANT: '2',
      ASCIIDOCOLLAB_MCP_MAX_SESSIONS_PER_PERSON: '4',
      ASCIIDOCOLLAB_MCP_MAX_CONCURRENT_REQUESTS_PER_SESSION: '3',
      ASCIIDOCOLLAB_MCP_MAX_CONCURRENT_REQUESTS_PER_PERSON: '12',
      ASCIIDOCOLLAB_MCP_MAX_SUBSCRIPTIONS_PER_SESSION: '4',
      ASCIIDOCOLLAB_MCP_SESSION_IDLE_MS: '60000',
      ASCIIDOCOLLAB_MCP_STREAM_MAX_AGE_MS: '600000',
      ASCIIDOCOLLAB_MCP_FAILED_AUTH_MAX: '7',
      ASCIIDOCOLLAB_MCP_FAILED_AUTH_WINDOW_MS: '120000',
      ASCIIDOCOLLAB_STORAGE_MAX_UPLOAD_BYTES: '1048576',
      ASCIIDOCOLLAB_MCP_TRUST_PROXY: '172.16.103.2, 10.1.0.0/16',
      ASCIIDOCOLLAB_MCP_REQUEST_TIMEOUT_MS: '10000',
      ASCIIDOCOLLAB_MCP_MAX_BODY_READS: '6',
      ASCIIDOCOLLAB_MCP_MAX_BODY_READS_PER_ADDRESS: '3',
      ASCIIDOCOLLAB_MCP_MAX_BODY_READS_PER_PERSON: '1',
    });

    expect(config.server).toMatchObject({
      allowedOrigins: ['https://a.example.test', 'https://b.example.test'],
      maxSessions: 5,
      maxSessionsPerGrant: 2,
      maxSessionsPerPerson: 4,
      maxConcurrentRequestsPerSession: 3,
      maxConcurrentRequestsPerPerson: 12,
      maxSubscriptionsPerSession: 4,
      sessionIdleMs: 60_000,
      streamMaxAgeMs: 600_000,
      failedAuthentication: { max: 7, windowMs: 120_000 },
      maxUploadBytes: 1_048_576,
      trustedProxies: ['172.16.103.2', '10.1.0.0/16'],
      maxBodyReads: { total: 6, perAddress: 3, perPerson: 1 },
    });
    expect(config).toMatchObject({ host: '0.0.0.0', port: 4100, agentApiUrl: 'http://api:4000', requestTimeoutMs: 10_000 });
  });

  it('trusts no proxy unless told its addresses, and refuses to trust every caller or a name', () => {
    expect(loadMcpConfig({ ...PUBLIC, ASCIIDOCOLLAB_MCP_TRUST_PROXY: 'false' }).server.trustedProxies).toEqual([]);
    expect(() => loadMcpConfig({ ...PUBLIC, ASCIIDOCOLLAB_MCP_TRUST_PROXY: 'true' })).toThrow(/trustedProxies/);
    expect(() => loadMcpConfig({ ...PUBLIC, ASCIIDOCOLLAB_MCP_TRUST_PROXY: 'caddy' })).toThrow(/trustedProxies/);
    expect(() => loadMcpConfig({ ...PUBLIC, ASCIIDOCOLLAB_MCP_TRUST_PROXY: '10.0.0.0/33' })).toThrow(/trustedProxies/);
  });

  it('refuses a stream age over two hours, and limits of zero', () => {
    expect(() => loadMcpConfig({ ...PUBLIC, ASCIIDOCOLLAB_MCP_STREAM_MAX_AGE_MS: '7200001' })).toThrow(/streamMaxAgeMs/);
    expect(() => loadMcpConfig({ ...PUBLIC, ASCIIDOCOLLAB_MCP_MAX_SESSIONS: '0' })).toThrow(/maxSessions/);
  });

  it('refuses a public address that is no http(s) origin', () => {
    expect(() => loadMcpConfig({ ...PUBLIC, ASCIIDOCOLLAB_MCP_PUBLIC_URL: 'ftp://docs.example.test' })).toThrow(/publicUrl/);
    expect(() => loadMcpConfig({ ...PUBLIC, ASCIIDOCOLLAB_MCP_PUBLIC_URL: 'https://docs.example.test/app' })).toThrow(/publicUrl/);
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['shorter than 32 characters', 'x'.repeat(31)],
    ['one no header can carry', `${'x'.repeat(40)}\nleak`],
  ])('refuses to start with a service secret that is %s, without repeating it', (_why, secret) => {
    let message = '';
    try {
      loadMcpConfig({ ...PUBLIC, ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET: secret });
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }

    expect(message).toContain('ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET');
    expect(message).not.toContain('xxxx');
  });

  it('takes a service secret of exactly 32 characters', () => {
    expect(loadMcpConfig({ ...PUBLIC, ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET: 'x'.repeat(32) }).agentInternalSecret).toBe('x'.repeat(32));
  });
});
