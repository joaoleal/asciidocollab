import { BlockList, isIP } from 'node:net';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AgentApiFamily, AgentConfig, AgentRateLimit } from '../config/schema-agent';

declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * The JSON Schema of an agent route's body, for the OpenAPI document. The route itself checks the body
     * with the shared schema, since the server's validator would strip fields of one alternative while
     * trying another.
     */
    agentBody?: Record<string, unknown>;
    /** The rate-limit family of an agent route; a route that declares none counts as a read. */
    agentFamily?: AgentApiFamily;
  }
}

/** The state of one bucket after a hit or a look. */
export interface BucketState {
  /** True when the hit fitted in the window. */
  allowed: boolean;
  /** Hits left in the current window. */
  remaining: number;
  /** Whole seconds until the window ends. */
  resetSeconds: number;
}

interface Window {
  startedAt: number;
  count: number;
  length: number;
}

/** Hits between two sweeps of ended windows, so idle keys do not accumulate. */
const SWEEP_EVERY_HITS = 1000;

/** A bucket key with the limit it is counted against. */
interface KeyedLimit {
  /** Bucket key, such as `grant:read:<grant id>`. */
  readonly key: string;
  /** Requests allowed per window and the window length. */
  readonly limit: AgentRateLimit;
}

/**
 * Counts requests per key in fixed windows, in this process. Kept separate from `@fastify/rate-limit`,
 * whose buckets are keyed by address, so agent traffic never spends a browser's allowance.
 */
export class FixedWindowLimiter {
  private readonly windows = new Map<string, Window>();
  private hitsSinceSweep = 0;

  /**
   * Counts one request against a key.
   *
   * @param key - Bucket key, such as `grant:read:<grant id>`.
   * @param limit - Requests allowed per window and the window length.
   * @param now - Current time in milliseconds.
   * @returns Whether the request fits, with what is left and when the window ends.
   */
  hit(key: string, limit: AgentRateLimit, now: number): BucketState {
    this.sweep(now);
    const window = this.current(key, limit, now) ?? { startedAt: now, count: 0, length: limit.rateLimitWindow };
    const allowed = window.count < limit.rateLimitMax;
    if (allowed) window.count += 1;
    this.windows.set(key, window);
    return this.state(window, limit, now, allowed);
  }

  /**
   * Counts one request against two keys only when both allow it, so a request one bucket refuses spends
   * nothing of the other. Nothing awaits between the reads and the counts, so no other request of this
   * process can count in between.
   *
   * @param first - The first bucket's key and limit.
   * @param second - The second bucket's key and limit.
   * @param now - Current time in milliseconds.
   * @returns Both buckets' states, in the order given: counted when both allowed, read without counting
   *   otherwise.
   */
  hitBoth(first: KeyedLimit, second: KeyedLimit, now: number): readonly [BucketState, BucketState] {
    const peeked: readonly [BucketState, BucketState] = [this.peek(first.key, first.limit, now), this.peek(second.key, second.limit, now)];
    if (!peeked[0].allowed || !peeked[1].allowed) return peeked;
    return [this.hit(first.key, first.limit, now), this.hit(second.key, second.limit, now)];
  }

  /**
   * Reads a key's bucket without counting.
   *
   * @param key - Bucket key.
   * @param limit - Requests allowed per window and the window length.
   * @param now - Current time in milliseconds.
   * @returns The bucket's state; `allowed` is false when the next hit would be refused.
   */
  peek(key: string, limit: AgentRateLimit, now: number): BucketState {
    const window = this.current(key, limit, now);
    if (window === null) return { allowed: true, remaining: limit.rateLimitMax, resetSeconds: Math.ceil(limit.rateLimitWindow / 1000) };
    return this.state(window, limit, now, window.count < limit.rateLimitMax);
  }

  private current(key: string, limit: AgentRateLimit, now: number): Window | null {
    const window = this.windows.get(key);
    if (window === undefined || now >= window.startedAt + limit.rateLimitWindow) return null;
    return window;
  }

  private state(window: Window, limit: AgentRateLimit, now: number, allowed: boolean): BucketState {
    return {
      allowed,
      remaining: Math.max(0, limit.rateLimitMax - window.count),
      resetSeconds: Math.max(1, Math.ceil((window.startedAt + limit.rateLimitWindow - now) / 1000)),
    };
  }

  private sweep(now: number): void {
    this.hitsSinceSweep += 1;
    if (this.hitsSinceSweep < SWEEP_EVERY_HITS) return;
    this.hitsSinceSweep = 0;
    for (const [key, window] of this.windows) {
      if (now >= window.startedAt + window.length) this.windows.delete(key);
    }
  }
}

/** What the address an agent request is counted under is read from. */
export interface ArrivingRequest {
  /** The client address as Fastify resolved it. */
  readonly ip: string;
  /** The connection the request came on. */
  readonly socket: { readonly remoteAddress?: string | undefined };
  /** Its headers. */
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}

/**
 * Builds the matcher of the MCP servers' addresses.
 *
 * @param entries - Addresses and CIDR ranges, as configuration validated them.
 * @returns The list, with IPv4 entries also matching their IPv6-mapped form.
 */
function addressList(entries: readonly string[]): BlockList {
  const list = new BlockList();
  for (const entry of entries) {
    const [address = '', prefix] = entry.split('/');
    const type = isIP(address) === 6 ? 'ipv6' : 'ipv4';
    if (prefix === undefined) list.addAddress(address, type);
    else list.addSubnet(address, Number(prefix), type);
  }
  return list;
}

/**
 * Reads the address a connection came from, an IPv6-mapped IPv4 address as the IPv4 one.
 *
 * @param address - The socket's remote address.
 * @returns The address and its family, or null when there is none.
 */
function connectingAddress(address: string | undefined): { address: string; type: 'ipv4' | 'ipv6' } | null {
  if (address === undefined) return null;
  const mapped = address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address;
  if (isIP(mapped) === 4) return { address: mapped, type: 'ipv4' };
  return isIP(address) === 6 ? { address, type: 'ipv6' } : null;
}

/**
 * Counts requests that failed authentication per address and refuses an address that has failed too
 * often, before any credential of its next request is looked up. One instance serves both the agent
 * interface and the token endpoint, so guessing on one does not reset the other.
 *
 * Every assistant that uses the MCP server reaches the API from that server's address, which would make
 * them one bucket: one assistant sending tokens that fail would lock out all the rest. The MCP server
 * limits failures per assistant address itself and forwards that address, so a request that connects from
 * a configured MCP server is counted under the address it forwards. Nobody else's forwarded address is
 * believed, and this is the only place the API believes it.
 */
export class FailedAuthenticationLimiter {
  private readonly limiter = new FixedWindowLimiter();
  private readonly mcpServers: BlockList;

  /**
   * @param limit - Failures allowed per address per window.
   * @param now - Clock in milliseconds; tests pass a controllable one.
   * @param mcpServers - Addresses and CIDR ranges of the MCP servers whose forwarded client address is believed.
   */
  constructor(
    private readonly limit: AgentRateLimit,
    private readonly now: () => number = Date.now,
    mcpServers: readonly string[] = [],
  ) {
    this.mcpServers = addressList(mcpServers);
  }

  /**
   * Names the address a request to the agent interface or the token endpoint is counted under: the
   * address the MCP server forwards when the request connects from one, else the client address as Fastify
   * resolved it.
   *
   * @param request - The arriving request.
   * @returns The address to count it under.
   */
  clientAddressOf(request: ArrivingRequest): string {
    const peer = connectingAddress(request.socket.remoteAddress);
    if (peer === null || !this.mcpServers.check(peer.address, peer.type)) return request.ip;
    const forwarded = request.headers['x-forwarded-for'];
    // The MCP server sends exactly one address of its own making; anything else is not what it sent.
    const named = typeof forwarded === 'string' ? forwarded.trim() : '';
    return isIP(named) === 0 ? request.ip : named;
  }

  /**
   * Records one failed authentication from an address.
   *
   * @param address - The client address as Fastify resolved it.
   */
  recordFailure(address: string): void {
    this.limiter.hit(address, this.limit, this.now());
  }

  /**
   * Says whether an address must wait before authenticating again.
   *
   * @param address - The client address as Fastify resolved it.
   * @returns Seconds to wait, or null when the address may try.
   */
  retryAfterSeconds(address: string): number | null {
    const state = this.limiter.peek(address, this.limit, this.now());
    return state.allowed ? null : state.resetSeconds;
  }
}

/** Who an authenticated agent request acts for, as the agent authentication hook resolved it. */
export interface AgentRequestIdentity {
  /** The grant the credential was issued under. */
  grantId: string;
  /** The client the grant belongs to. */
  clientId: string;
}

/** What the agent may still do today, announced in `Agent-Quota`. */
export interface AgentAllowance {
  /** Applied writes left today (UTC). */
  editsLeft: number;
  /** Open suggestions the agent may still add in the request's project, or null outside a project. */
  openSuggestionsLeft: number | null;
}

/** The size limits announced in `Agent-Limits`. */
export interface AgentSizeLimits {
  /** Largest text a single read returns, in bytes. */
  readMaxBytes: number;
  /** Most changes one edit batch may carry. */
  batchMaxChanges: number;
  /** Largest edit batch body, in bytes. */
  batchMaxBytes: number;
  /** Largest upload, in bytes. */
  uploadMaxBytes: number;
}

/** What the agent scope's limiter needs from configuration and from the authentication hook. */
export interface AgentRateLimitOptions {
  /** Per-family limits per grant. */
  api: AgentConfig['api'];
  /** Per-family limits shared by every grant of one client. */
  apiPerClient: AgentConfig['apiPerClient'];
  /**
   * Failed-authentication counter shared with the token endpoint, or a function reading it off the
   * request when the scope is registered before the counter exists.
   */
  failedAuthentication: FailedAuthenticationLimiter | ((request: FastifyRequest) => FailedAuthenticationLimiter);
  /**
   * Reads the identity the authentication hook (an `onRequest` hook) attached.
   *
   * @param request - The agent request being counted.
   * @returns The grant and client, or null when the request is not authenticated.
   */
  identify(request: FastifyRequest): AgentRequestIdentity | null;
  /**
   * Tells whether a 401 only asked for the server nonce. An agent meets that challenge in normal use, and
   * only after its token and proof were found good, so it never counts as a failed authentication.
   *
   * @param request - The agent request that was answered with 401.
   * @returns True for a nonce challenge.
   */
  nonceChallenged(request: FastifyRequest): boolean;
  /**
   * Reads the size limits in force, which an administrator may change.
   *
   * @param request - The agent request being answered.
   * @returns The limits announced in `Agent-Limits`.
   */
  limits(request: FastifyRequest): Promise<AgentSizeLimits>;
  /**
   * Reads today's allowance of the request's grant.
   *
   * @param request - The agent request being answered.
   * @returns The allowance, or null when the request carries no grant.
   */
  quota(request: FastifyRequest): Promise<AgentAllowance | null>;
  /** Clock in milliseconds; tests pass a controllable one. */
  now?: () => number;
}

/**
 * Builds the error the scope's error handler turns into a 429 with `Retry-After`.
 *
 * @param reply - Reply the `Retry-After` header is set on.
 * @param retryAfterSeconds - Whole seconds until the caller may try again.
 * @returns The error to throw.
 */
export function tooManyRequests(reply: FastifyReply, retryAfterSeconds: number): Error {
  reply.header('retry-after', String(retryAfterSeconds));
  return Object.assign(new Error('Rate limit exceeded'), { statusCode: 429 });
}

/**
 * Refuses, before anything else in the scope runs, a request from an address that failed
 * authentication too often. The token endpoint installs it too and reports its failures itself.
 *
 * @param scope - The encapsulated Fastify instance to guard.
 * @param limiter - The failure counter shared across the agent interface and the token endpoint, or a
 * function reading it off the request when the scope is registered before the counter exists.
 */
export function installFailedAuthenticationGuard(
  scope: FastifyInstance,
  limiter: FailedAuthenticationLimiter | ((request: FastifyRequest) => FailedAuthenticationLimiter),
): void {
  scope.addHook('onRequest', async (request, reply) => {
    const counter = typeof limiter === 'function' ? limiter(request) : limiter;
    const wait = counter.retryAfterSeconds(counter.clientAddressOf(request));
    if (wait !== null) throw tooManyRequests(reply, wait);
  });
}

/** One bucket a request was counted in, with the limit that applied. */
interface CountedBucket {
  name: string;
  limit: AgentRateLimit;
  state: BucketState;
}

/** Formats the `RateLimit-Policy` and `RateLimit` header values (draft-ietf-httpapi-ratelimit-headers). */
function rateLimitHeaders(buckets: CountedBucket[]): { policy: string; current: string } {
  return {
    policy: buckets
      .map(({ name, limit }) => `"${name}";q=${limit.rateLimitMax};w=${Math.ceil(limit.rateLimitWindow / 1000)}`)
      .join(', '),
    current: buckets.map(({ name, state }) => `"${name}";r=${state.remaining};t=${state.resetSeconds}`).join(', '),
  };
}

/**
 * Installs the agent interface's limits on the encapsulated `/agent/v1` scope: the failed-authentication
 * guard first, then per grant and per client a bucket for the route's family (counted before the body
 * is read, in both or in neither, so a request one bucket refuses spends nothing of the other), the `RateLimit-Policy` and `RateLimit` headers, and on every response `Agent-Limits` and,
 * for an authenticated agent, `Agent-Quota`. A refusal is a 429 with `Retry-After`. Requests that end
 * in 401 count as failed authentication for their address, unless they were only asked for the server nonce.
 *
 * @param scope - The encapsulated Fastify instance registered under the agent prefix.
 * @param options - Limits, the shared failure counter and the providers of identity, sizes and quota.
 */
export function installAgentRateLimit(scope: FastifyInstance, options: AgentRateLimitOptions): void {
  const now = options.now ?? Date.now;
  const limiter = new FixedWindowLimiter();
  installFailedAuthenticationGuard(scope, options.failedAuthentication);

  scope.addHook('preParsing', async (request, reply, payload) => {
    const identity = options.identify(request);
    if (identity === null) return payload;
    const family = request.routeOptions.config.agentFamily ?? 'read';
    const at = now();
    const grantLimit = options.api[family];
    const clientLimit = options.apiPerClient[family];
    const [grantState, clientState] = limiter.hitBoth(
      { key: `grant:${family}:${identity.grantId}`, limit: grantLimit },
      { key: `client:${family}:${identity.clientId}`, limit: clientLimit },
      at,
    );
    const grant: CountedBucket = { name: `grant-${family}`, limit: grantLimit, state: grantState };
    const client: CountedBucket = { name: `client-${family}`, limit: clientLimit, state: clientState };
    const headers = rateLimitHeaders([grant, client]);
    reply.header('ratelimit-policy', headers.policy).header('ratelimit', headers.current);
    const refused = [grant, client].find(({ state }) => !state.allowed);
    if (refused !== undefined) throw tooManyRequests(reply, refused.state.resetSeconds);
    return payload;
  });

  scope.addHook('onSend', async (request, reply, payload) => {
    const sizes = await options.limits(request);
    reply.header(
      'agent-limits',
      `read=${sizes.readMaxBytes}; batch=${sizes.batchMaxChanges},${sizes.batchMaxBytes}; upload=${sizes.uploadMaxBytes}`,
    );
    const allowance = await options.quota(request);
    if (allowance !== null) {
      const suggestions = allowance.openSuggestionsLeft === null ? '' : `; open-suggestions=${allowance.openSuggestionsLeft}`;
      reply.header('agent-quota', `edits=${allowance.editsLeft}${suggestions}`);
    }
    return payload;
  });

  scope.addHook('onResponse', async (request, reply) => {
    if (reply.statusCode === 401 && !options.nonceChallenged(request)) {
      const counter = typeof options.failedAuthentication === 'function' ? options.failedAuthentication(request) : options.failedAuthentication;
      counter.recordFailure(counter.clientAddressOf(request));
    }
  });
}
