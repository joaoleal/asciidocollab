import { loadMcpConfig } from '../src/config.js';

const PUBLIC = { ASCIIDOCOLLAB_MCP_PUBLIC_URL: 'https://docs.example.test/' };

describe('the MCP server configuration', () => {
  it('needs the public address, since every proof and the protected resource name it', () => {
    expect(() => loadMcpConfig({})).toThrow(/ASCIIDOCOLLAB_MCP_PUBLIC_URL|publicUrl/);
  });

  it('bounds sessions, streams and failed authentications by default, and accepts pages only from its own origin', () => {
    const config = loadMcpConfig(PUBLIC);

    expect(config.server).toEqual({
      publicUrl: 'https://docs.example.test',
      allowedOrigins: ['https://docs.example.test'],
      maxSessions: 1000,
      maxSessionsPerGrant: 10,
      maxConcurrentRequestsPerSession: 8,
      maxSubscriptionsPerSession: 20,
      sessionIdleMs: 1_800_000,
      streamMaxAgeMs: 7_200_000,
      failedAuthentication: { max: 30, windowMs: 60_000 },
      maxUploadBytes: 20_971_520,
      maxRememberedProofs: 100_000,
      trustedProxies: [],
      maxBodyReads: { total: 8, perAddress: 2 },
    });
    expect(config).toMatchObject({ host: '127.0.0.1', port: 4005, agentApiUrl: 'http://localhost:4000', requestTimeoutMs: 30_000 });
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
      ASCIIDOCOLLAB_MCP_MAX_CONCURRENT_REQUESTS_PER_SESSION: '3',
      ASCIIDOCOLLAB_MCP_MAX_SUBSCRIPTIONS_PER_SESSION: '4',
      ASCIIDOCOLLAB_MCP_SESSION_IDLE_MS: '60000',
      ASCIIDOCOLLAB_MCP_STREAM_MAX_AGE_MS: '600000',
      ASCIIDOCOLLAB_MCP_FAILED_AUTH_MAX: '7',
      ASCIIDOCOLLAB_MCP_FAILED_AUTH_WINDOW_MS: '120000',
      ASCIIDOCOLLAB_STORAGE_MAX_UPLOAD_BYTES: '1048576',
      ASCIIDOCOLLAB_MCP_MAX_REMEMBERED_PROOFS: '5000',
      ASCIIDOCOLLAB_MCP_TRUST_PROXY: '172.16.103.2, 10.1.0.0/16',
      ASCIIDOCOLLAB_MCP_REQUEST_TIMEOUT_MS: '10000',
      ASCIIDOCOLLAB_MCP_MAX_BODY_READS: '6',
      ASCIIDOCOLLAB_MCP_MAX_BODY_READS_PER_ADDRESS: '3',
    });

    expect(config.server).toMatchObject({
      allowedOrigins: ['https://a.example.test', 'https://b.example.test'],
      maxSessions: 5,
      maxSessionsPerGrant: 2,
      maxConcurrentRequestsPerSession: 3,
      maxSubscriptionsPerSession: 4,
      sessionIdleMs: 60_000,
      streamMaxAgeMs: 600_000,
      failedAuthentication: { max: 7, windowMs: 120_000 },
      maxUploadBytes: 1_048_576,
      maxRememberedProofs: 5000,
      trustedProxies: ['172.16.103.2', '10.1.0.0/16'],
      maxBodyReads: { total: 6, perAddress: 3 },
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
    expect(() => loadMcpConfig({ ASCIIDOCOLLAB_MCP_PUBLIC_URL: 'ftp://docs.example.test' })).toThrow(/publicUrl/);
    expect(() => loadMcpConfig({ ASCIIDOCOLLAB_MCP_PUBLIC_URL: 'https://docs.example.test/app' })).toThrow(/publicUrl/);
  });
});
