import { createConfig } from '../../src/config/schema';
import {
  AGENT_API_FAMILIES,
  AGENT_BROWSER_ROUTES,
  AGENT_OAUTH_ENDPOINTS,
  assertAgentConfigConsistent,
} from '../../src/config/schema-agent';

/**
 * The agent feature's config surface: one limit per OAuth endpoint, agent route family and browser
 * route; credential lifetimes; the seeds of the instance defaults; stream limits; the collab deadline;
 * and the MCP server's secret, which production must set.
 */
describe('agent config', () => {
  const touchedKeys = [
    'ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET',
    'ASCIIDOCOLLAB_AGENT_OAUTH_EXCHANGE_RATE_LIMIT_MAX',
    'ASCIIDOCOLLAB_AGENT_API_UPLOAD_RATE_LIMIT_WINDOW',
    'ASCIIDOCOLLAB_AGENT_API_CLIENT_WRITE_RATE_LIMIT_MAX',
    'ASCIIDOCOLLAB_AGENT_BROWSER_POLICY_UPDATE_RATE_LIMIT_MAX',
    'ASCIIDOCOLLAB_AGENT_DEFAULT_EDITS_PER_DAY',
    'ASCIIDOCOLLAB_AGENT_DEFAULT_DELETION_THRESHOLD_PERCENT',
    'ASCIIDOCOLLAB_AGENT_FAILED_AUTHENTICATION_RATE_LIMIT_MAX',
  ] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of touchedKeys) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of touchedKeys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('gives every OAuth endpoint, agent route family and browser route its own limit', () => {
    const agent = createConfig().get('agent');
    for (const endpoint of AGENT_OAUTH_ENDPOINTS) {
      expect(agent.oauth[endpoint].rateLimitMax).toBeGreaterThan(0);
      expect(agent.oauth[endpoint].rateLimitWindow).toBeGreaterThan(0);
    }
    for (const family of AGENT_API_FAMILIES) {
      expect(agent.api[family].rateLimitMax).toBeGreaterThan(0);
    }
    for (const route of AGENT_BROWSER_ROUTES) {
      expect(agent.browser[route].rateLimitMax).toBeGreaterThan(0);
    }
    expect(Object.keys(agent.oauth).toSorted()).toEqual([...AGENT_OAUTH_ENDPOINTS].toSorted());
    expect(Object.keys(agent.api).toSorted()).toEqual([...AGENT_API_FAMILIES].toSorted());
    expect(Object.keys(agent.apiPerClient).toSorted()).toEqual([...AGENT_API_FAMILIES].toSorted());
    expect(Object.keys(agent.browser).toSorted()).toEqual([...AGENT_BROWSER_ROUTES].toSorted());
  });

  it('loads the documented lifetimes, defaults and stream limits', () => {
    const agent = createConfig().get('agent');
    expect(agent.tokens).toEqual({
      accessTokenTtlMs: 600_000,
      authorizationCodeTtlMs: 60_000,
      exchangedTokenTtlMs: 300_000,
    });
    expect(agent.defaults).toEqual({
      readMaxBytes: 1_048_576,
      batchMaxChanges: 100,
      batchMaxBytes: 262_144,
      searchMaxResults: 200,
      editsPerDay: 2000,
      openSuggestionsPerProject: 500,
      suggestionsPerProposal: 200,
      maxGrantLifetimeDays: 90,
      idleRevokeDays: 30,
      deletionThresholdPercent: 20,
      deletionThresholdChars: 2000,
    });
    expect(agent.streams).toEqual({ perGrantCap: 4, maxAgeMs: 7_200_000, recheckPeriodMs: 30_000 });
    expect(agent.browserStreams).toEqual({ perUserCap: 10, maxAgeMs: 7_200_000 });
    expect(agent.oauth.exchange).toEqual({ rateLimitMax: 600, rateLimitWindow: 60_000 });
    expect(agent.collabCallDeadlineMs).toBe(5000);
    expect(agent.internalSecret).toBe('');
  });

  it('binds each value to an ASCIIDOCOLLAB_AGENT_ environment variable', () => {
    process.env.ASCIIDOCOLLAB_AGENT_OAUTH_EXCHANGE_RATE_LIMIT_MAX = '7';
    process.env.ASCIIDOCOLLAB_AGENT_API_UPLOAD_RATE_LIMIT_WINDOW = '1234';
    process.env.ASCIIDOCOLLAB_AGENT_BROWSER_POLICY_UPDATE_RATE_LIMIT_MAX = '9';
    process.env.ASCIIDOCOLLAB_AGENT_DEFAULT_EDITS_PER_DAY = '50';
    process.env.ASCIIDOCOLLAB_AGENT_FAILED_AUTHENTICATION_RATE_LIMIT_MAX = '3';
    process.env.ASCIIDOCOLLAB_AGENT_API_CLIENT_WRITE_RATE_LIMIT_MAX = '11';

    const agent = createConfig().get('agent');

    expect(agent.oauth.exchange.rateLimitMax).toBe(7);
    expect(agent.api.upload.rateLimitWindow).toBe(1234);
    expect(agent.browser.policyUpdate.rateLimitMax).toBe(9);
    expect(agent.defaults.editsPerDay).toBe(50);
    expect(agent.failedAuthentication.rateLimitMax).toBe(3);
    expect(agent.apiPerClient.write.rateLimitMax).toBe(11);
  });

  it('allows every client at least what one of its grants may do', () => {
    const agent = createConfig().get('agent');
    for (const family of AGENT_API_FAMILIES) {
      expect(agent.apiPerClient[family].rateLimitMax).toBeGreaterThanOrEqual(agent.api[family].rateLimitMax);
    }
  });

  it('refuses a deletion threshold outside 1–100 percent', () => {
    process.env.ASCIIDOCOLLAB_AGENT_DEFAULT_DELETION_THRESHOLD_PERCENT = '0';
    expect(() => createConfig().validate({ allowed: 'strict' })).toThrow(/deletionThresholdPercent/);
    process.env.ASCIIDOCOLLAB_AGENT_DEFAULT_DELETION_THRESHOLD_PERCENT = '101';
    expect(() => createConfig().validate({ allowed: 'strict' })).toThrow(/deletionThresholdPercent/);
  });

  it('refuses a service secret shorter than 32 characters', () => {
    process.env.ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET = 'too-short';
    expect(() => createConfig().validate({ allowed: 'strict' })).toThrow(/internalSecret/);
  });

  it('refuses a service secret an HTTP header cannot carry', () => {
    process.env.ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET = `${'n'.repeat(40)} with spaces`;
    expect(() => createConfig().validate({ allowed: 'strict' })).toThrow(/internalSecret/);
  });

  it('keeps the service secret out of printed configuration', () => {
    process.env.ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET = 'n'.repeat(40);
    expect(createConfig().toString()).not.toContain('n'.repeat(40));
  });

  it('requires the service secret in production and nowhere else', () => {
    const agent = createConfig().get('agent');
    expect(() => assertAgentConfigConsistent('production', agent)).toThrow(/ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET/);
    expect(() => assertAgentConfigConsistent('development', agent)).not.toThrow();
    expect(() => assertAgentConfigConsistent('test', agent)).not.toThrow();
    expect(() => assertAgentConfigConsistent('production', { ...agent, internalSecret: 's'.repeat(32) })).not.toThrow();
  });
});
