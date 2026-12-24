import Fastify from 'fastify';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { installAgentProblemDetails, installOAuthErrorHandling } from '../../src/plugins/agent-problem-details';
import {
  FailedAuthenticationLimiter,
  FixedWindowLimiter,
  installAgentRateLimit,
  installFailedAuthenticationGuard,
} from '../../src/plugins/agent-rate-limit';
import type { AgentRateLimitOptions } from '../../src/plugins/agent-rate-limit';
import type { AgentApiFamily, AgentRateLimit } from '../../src/config/schema-agent';

const GRANT_A = '550e8400-e29b-41d4-a716-446655440001';
const GRANT_B = '550e8400-e29b-41d4-a716-446655440002';
const MINUTE = 60_000;

function each(value: number): Record<AgentApiFamily, AgentRateLimit> {
  return {
    read: { rateLimitMax: value, rateLimitWindow: MINUTE },
    search: { rateLimitMax: value, rateLimitWindow: MINUTE },
    write: { rateLimitMax: value, rateLimitWindow: MINUTE },
    upload: { rateLimitMax: value, rateLimitWindow: MINUTE },
    events: { rateLimitMax: value, rateLimitWindow: MINUTE },
  };
}

function limits(max: number, clientMax = max * 10): Pick<AgentRateLimitOptions, 'api' | 'apiPerClient'> {
  return { api: each(max), apiPerClient: each(clientMax) };
}

async function statusOf(app: FastifyInstance, method: 'GET' | 'POST', url: string, headers: Record<string, string> = {}) {
  const response = await app.inject({ method, url, headers });
  return response.statusCode;
}

/** Reads the test's identity headers the way the agent authentication hook will set the principal. */
function identifyFromHeaders(request: FastifyRequest): { grantId: string; clientId: string } | null {
  const grantId = request.headers['x-test-grant'];
  const clientId = request.headers['x-test-client'];
  if (typeof grantId !== 'string' || typeof clientId !== 'string') return null;
  return { grantId, clientId };
}

interface Built {
  app: FastifyInstance;
  clock: { now: number };
}

async function build(overrides: Partial<AgentRateLimitOptions> = {}): Promise<Built> {
  const clock = { now: 1_000_000 };
  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false });
  app.get('/projects', { config: { rateLimit: { max: 3, timeWindow: MINUTE } } }, async () => ({ ok: true }));
  const failedAuthentication = new FailedAuthenticationLimiter({ rateLimitMax: 2, rateLimitWindow: MINUTE }, () => clock.now);
  await app.register(
    async (scope) => {
      installAgentProblemDetails(scope);
      installAgentRateLimit(scope, {
        ...limits(2),
        failedAuthentication,
        identify: identifyFromHeaders,
        limits: async () => ({ readMaxBytes: 1_048_576, batchMaxChanges: 100, batchMaxBytes: 262_144, uploadMaxBytes: 10_485_760 }),
        quota: async (request) => (identifyFromHeaders(request) === null ? null : { editsLeft: 7, openSuggestionsLeft: 3 }),
        now: () => clock.now,
        ...overrides,
      });
      scope.get('/files', { config: { agentFamily: 'read' } }, async (request, reply) => {
        if (identifyFromHeaders(request) === null) return reply.status(401).send({ unauthorized: true });
        return { ok: true };
      });
      scope.post('/edits', { config: { agentFamily: 'write' } }, async () => ({ ok: true }));
      scope.get('/me', async () => ({ ok: true }));
    },
    { prefix: '/agent/v1' },
  );
  await app.ready();
  return { app, clock };
}

function asAgent(grantId: string, clientId = 'client-one'): Record<string, string> {
  return { 'x-test-grant': grantId, 'x-test-client': clientId };
}

describe('FixedWindowLimiter', () => {
  it('counts hits per key inside a window and starts afresh in the next one', () => {
    const limiter = new FixedWindowLimiter();
    const limit = { rateLimitMax: 2, rateLimitWindow: MINUTE };
    expect(limiter.hit('k', limit, 0)).toMatchObject({ allowed: true, remaining: 1 });
    expect(limiter.hit('k', limit, 10)).toMatchObject({ allowed: true, remaining: 0 });
    expect(limiter.hit('k', limit, 20)).toMatchObject({ allowed: false, remaining: 0, resetSeconds: 60 });
    expect(limiter.hit('other', limit, 20)).toMatchObject({ allowed: true });
    expect(limiter.hit('k', limit, MINUTE)).toMatchObject({ allowed: true, remaining: 1 });
  });
});

describe('agent rate limits', () => {
  it('announces the policy, the remaining allowance, the quota and the limits on every response', async () => {
    const { app } = await build();
    const response = await app.inject({ method: 'GET', url: '/agent/v1/files', headers: asAgent(GRANT_A) });
    expect(response.statusCode).toBe(200);
    expect(response.headers['ratelimit-policy']).toBe('"grant-read";q=2;w=60, "client-read";q=20;w=60');
    expect(response.headers['ratelimit']).toBe('"grant-read";r=1;t=60, "client-read";r=19;t=60');
    expect(response.headers['agent-quota']).toBe('edits=7; open-suggestions=3');
    expect(response.headers['agent-limits']).toBe('read=1048576; batch=100,262144; upload=10485760');
    await app.close();
  });

  it('refuses with 429 and Retry-After once a grant spends its family allowance', async () => {
    const { app, clock } = await build();
    for (let index = 0; index < 2; index += 1) {
      expect(await statusOf(app, 'GET', '/agent/v1/files', asAgent(GRANT_A))).toBe(200);
    }
    clock.now += 15_000;
    const refused = await app.inject({ method: 'GET', url: '/agent/v1/files', headers: asAgent(GRANT_A) });
    expect(refused.statusCode).toBe(429);
    expect(refused.headers['retry-after']).toBe('45');
    expect(refused.headers['content-type']).toMatch(/problem\+json/);
    expect(refused.headers['ratelimit']).toBe('"grant-read";r=0;t=45, "client-read";r=18;t=45');
    await app.close();
  });

  it('keeps each family and each grant in its own bucket', async () => {
    const { app } = await build();
    for (let index = 0; index < 2; index += 1) {
      await app.inject({ method: 'GET', url: '/agent/v1/files', headers: asAgent(GRANT_A) });
    }
    expect(await statusOf(app, 'POST', '/agent/v1/edits', asAgent(GRANT_A))).toBe(200);
    expect(await statusOf(app, 'GET', '/agent/v1/files', asAgent(GRANT_B))).toBe(200);
    await app.close();
  });

  it('counts a route without a declared family as a read', async () => {
    const { app } = await build();
    const response = await app.inject({ method: 'GET', url: '/agent/v1/me', headers: asAgent(GRANT_A) });
    expect(response.headers['ratelimit-policy']).toContain('"grant-read"');
    await app.close();
  });

  it('shares one bucket per family among every grant of a client', async () => {
    const { app } = await build(limits(5, 3));
    const grants = [GRANT_A, GRANT_B, GRANT_A];
    for (const grant of grants) {
      expect(await statusOf(app, 'GET', '/agent/v1/files', asAgent(grant))).toBe(200);
    }
    expect(await statusOf(app, 'GET', '/agent/v1/files', asAgent(GRANT_B))).toBe(429);
    expect(await statusOf(app, 'GET', '/agent/v1/files', asAgent(GRANT_B, 'client-two'))).toBe(200);
    await app.close();
  });

  it('spends nothing of a grant’s own allowance on requests its client’s bucket refuses', async () => {
    const grantLimits = { ...each(3), read: { rateLimitMax: 3, rateLimitWindow: 10 * MINUTE } };
    const { app, clock } = await build({ api: grantLimits, apiPerClient: each(2) });
    for (let index = 0; index < 2; index += 1) {
      expect(await statusOf(app, 'GET', '/agent/v1/files', asAgent(GRANT_A))).toBe(200);
    }
    for (let index = 0; index < 5; index += 1) {
      const refused = await app.inject({ method: 'GET', url: '/agent/v1/files', headers: asAgent(GRANT_B) });
      expect(refused.statusCode).toBe(429);
      expect(refused.headers['ratelimit']).toMatch(/^"grant-read";r=3;/);
    }
    clock.now += MINUTE;
    for (let index = 0; index < 2; index += 1) {
      expect(await statusOf(app, 'GET', '/agent/v1/files', asAgent(GRANT_B))).toBe(200);
    }
    clock.now += MINUTE;
    expect(await statusOf(app, 'GET', '/agent/v1/files', asAgent(GRANT_B))).toBe(200);
    expect(await statusOf(app, 'GET', '/agent/v1/files', asAgent(GRANT_B))).toBe(429);
    await app.close();
  });

  it('leaves the browser buckets of the same address unchanged', async () => {
    const { app } = await build();
    for (let index = 0; index < 5; index += 1) {
      await app.inject({ method: 'GET', url: '/agent/v1/files', headers: asAgent(GRANT_A) });
    }
    const browser = await app.inject({ method: 'GET', url: '/projects' });
    expect(browser.statusCode).toBe(200);
    expect(browser.headers['x-ratelimit-remaining']).toBe('2');
    await app.close();
  });

  it('limits failed authentication per address before any token lookup', async () => {
    const identify = jest.fn(identifyFromHeaders);
    const { app } = await build({ identify });
    expect(await statusOf(app, 'GET', '/agent/v1/files')).toBe(401);
    expect(await statusOf(app, 'GET', '/agent/v1/files')).toBe(401);
    identify.mockClear();
    const blocked = await app.inject({ method: 'GET', url: '/agent/v1/files', headers: asAgent(GRANT_A) });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBe('60');
    expect(identify).not.toHaveBeenCalled();
    await app.close();
  });

  it('reads the failure counter off each request when given a function, so the scope needs no counter to register', async () => {
    const clock = { now: 1_000_000 };
    const counter = new FailedAuthenticationLimiter({ rateLimitMax: 1, rateLimitWindow: MINUTE }, () => clock.now);
    const resolve = jest.fn(() => counter);
    const { app } = await build({ failedAuthentication: resolve });
    expect(resolve).not.toHaveBeenCalled();
    expect(await statusOf(app, 'GET', '/agent/v1/files')).toBe(401);
    expect(await statusOf(app, 'GET', '/agent/v1/files', asAgent(GRANT_A))).toBe(429);
    expect(resolve).toHaveBeenCalled();
    await app.close();
  });

  it('lets an address authenticate again once the failure window ends', async () => {
    const { app, clock } = await build();
    await app.inject({ method: 'GET', url: '/agent/v1/files' });
    await app.inject({ method: 'GET', url: '/agent/v1/files' });
    clock.now += MINUTE;
    expect(await statusOf(app, 'GET', '/agent/v1/files', asAgent(GRANT_A))).toBe(200);
    await app.close();
  });

  it('omits the quota when the request carries no grant', async () => {
    const { app } = await build();
    const response = await app.inject({ method: 'GET', url: '/agent/v1/files' });
    expect(response.headers['agent-quota']).toBeUndefined();
    expect(response.headers['agent-limits']).toBeDefined();
    await app.close();
  });
});

describe('FailedAuthenticationLimiter', () => {
  it('blocks an address only after its failures reach the limit', () => {
    let now = 0;
    const limiter = new FailedAuthenticationLimiter({ rateLimitMax: 2, rateLimitWindow: MINUTE }, () => now);
    expect(limiter.retryAfterSeconds('203.0.113.9')).toBeNull();
    limiter.recordFailure('203.0.113.9');
    expect(limiter.retryAfterSeconds('203.0.113.9')).toBeNull();
    limiter.recordFailure('203.0.113.9');
    now = 30_000;
    expect(limiter.retryAfterSeconds('203.0.113.9')).toBe(30);
    expect(limiter.retryAfterSeconds('198.51.100.1')).toBeNull();
  });

  it('counts the IPv6 addresses of one customer together, and a mapped IPv4 address as itself', () => {
    const limiter = new FailedAuthenticationLimiter({ rateLimitMax: 2, rateLimitWindow: MINUTE }, () => 0);
    limiter.recordFailure('2001:db8:1:2::1');
    limiter.recordFailure('2001:db8:1:2:ffff::9');
    expect(limiter.retryAfterSeconds('2001:db8:1:2:3::4')).not.toBeNull();
    expect(limiter.retryAfterSeconds('2001:db8:1:3::1')).toBeNull();
    limiter.recordFailure('::ffff:192.0.2.1');
    limiter.recordFailure('192.0.2.1');
    expect(limiter.retryAfterSeconds('::ffff:c000:201')).not.toBeNull();
    expect(limiter.retryAfterSeconds('192.0.2.2')).toBeNull();
  });
});

/**
 * A request as Fastify sees it: who connected, and the forwarded address it carries.
 *
 * @param remoteAddress - The connecting address, which Fastify also resolves the client address to.
 * @param forwarded - The `X-Forwarded-For` it carries.
 * @returns The request.
 */
function arriving(remoteAddress: string, forwarded?: string) {
  return {
    ip: remoteAddress,
    socket: { remoteAddress },
    headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded },
  };
}

describe('FailedAuthenticationLimiter behind the MCP server', () => {
  const MCP_SERVER = '172.16.103.3';

  it('counts a request from the MCP server under the client address it forwards', () => {
    const limiter = new FailedAuthenticationLimiter({ rateLimitMax: 1, rateLimitWindow: MINUTE }, () => 0, [MCP_SERVER]);
    expect(limiter.clientAddressOf(arriving(MCP_SERVER, '203.0.113.9'))).toBe('203.0.113.9');
    expect(limiter.clientAddressOf(arriving(`::ffff:${MCP_SERVER}`, '203.0.113.9'))).toBe('203.0.113.9');
  });

  it('knows an MCP server by its IPv6 address or range, and believes nothing when the connection has no address', () => {
    const limiter = new FailedAuthenticationLimiter({ rateLimitMax: 1, rateLimitWindow: MINUTE }, () => 0, ['fd00::3', 'fd01::/64']);
    expect(limiter.clientAddressOf(arriving('fd00::3', '203.0.113.9'))).toBe('203.0.113.9');
    expect(limiter.clientAddressOf(arriving('fd01::7', '203.0.113.9'))).toBe('203.0.113.9');
    expect(limiter.clientAddressOf(arriving('fd02::7', '203.0.113.9'))).toBe('fd02::7');
    const unknown = { ip: '198.51.100.4', headers: { 'x-forwarded-for': '203.0.113.9' } };
    expect(limiter.clientAddressOf({ ...unknown, socket: {} })).toBe('198.51.100.4');
    expect(limiter.clientAddressOf({ ...unknown, socket: { remoteAddress: 'a pipe' } })).toBe('198.51.100.4');
  });

  it('believes a forwarded address from nobody but the MCP server', () => {
    const limiter = new FailedAuthenticationLimiter({ rateLimitMax: 1, rateLimitWindow: MINUTE }, () => 0, [MCP_SERVER]);
    expect(limiter.clientAddressOf(arriving('172.16.103.9', '203.0.113.9'))).toBe('172.16.103.9');
    expect(new FailedAuthenticationLimiter({ rateLimitMax: 1, rateLimitWindow: MINUTE }).clientAddressOf(arriving(MCP_SERVER, '203.0.113.9'))).toBe(
      MCP_SERVER,
    );
  });

  it('counts the MCP server itself when what it forwards is no address', () => {
    const limiter = new FailedAuthenticationLimiter({ rateLimitMax: 1, rateLimitWindow: MINUTE }, () => 0, ['172.16.103.0/29']);
    expect(limiter.clientAddressOf(arriving(MCP_SERVER))).toBe(MCP_SERVER);
    expect(limiter.clientAddressOf(arriving(MCP_SERVER, 'not-an-address'))).toBe(MCP_SERVER);
    expect(limiter.clientAddressOf(arriving(MCP_SERVER, '203.0.113.9, 198.51.100.4'))).toBe(MCP_SERVER);
  });

  it('keeps one assistant that fails authentication through the MCP server from locking out another', async () => {
    const counter = new FailedAuthenticationLimiter({ rateLimitMax: 2, rateLimitWindow: MINUTE }, () => 0, ['127.0.0.1']);
    const { app } = await build({ failedAuthentication: counter });
    const through = (address: string, headers: Record<string, string> = {}) =>
      app.inject({ method: 'GET', url: '/agent/v1/files', headers: { ...headers, 'x-forwarded-for': address } });
    await through('203.0.113.1');
    await through('203.0.113.1');
    const locked = await through('203.0.113.1', asAgent(GRANT_A));
    const other = await through('203.0.113.2', asAgent(GRANT_A));
    expect([locked.statusCode, other.statusCode]).toEqual([429, 200]);
    await app.close();
  });
});

describe('failed authentication on the token endpoint', () => {
  it('refuses an address over its failure limit before the route runs, with the OAuth error shape', async () => {
    const limiter = new FailedAuthenticationLimiter({ rateLimitMax: 1, rateLimitWindow: MINUTE }, () => 0);
    const route = jest.fn(async () => ({ ok: true }));
    const app = Fastify({ logger: false });
    await app.register(
      async (scope) => {
        installOAuthErrorHandling(scope);
        installFailedAuthenticationGuard(scope, limiter);
        scope.post('/token', route);
      },
      { prefix: '/oauth' },
    );
    limiter.recordFailure('127.0.0.1');
    const response = await app.inject({ method: 'POST', url: '/oauth/token' });
    expect(response.statusCode).toBe(429);
    expect(response.headers['retry-after']).toBe('60');
    expect(JSON.parse(response.body).error).toBe('temporarily_unavailable');
    expect(route).not.toHaveBeenCalled();
    await app.close();
  });
});
