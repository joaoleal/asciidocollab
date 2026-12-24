/** @file One exchange per MCP token, shared for a short time by the requests that carry it. */
import { tokenHash } from './agent-api-client.js';
import type { AgentApiSession } from './agent-api-client.js';

/** How long an exchange is shared, in ms: well inside the 5 minutes an exchanged token lives. */
export const SHARED_EXCHANGE_MS = 30_000;
/** Most tokens whose exchange is kept at once; the oldest are forgotten first, and only cost another exchange. */
export const MAX_SHARED_EXCHANGES = 1000;

/** What is kept for one token. */
interface Entry<Grant> {
  /** Holds the exchanged token; others adopt it and never use this session themselves. */
  readonly api: AgentApiSession;
  readonly exchanged: Promise<void>;
  /** When the exchange was accepted, or null while it is under way. */
  acceptedAt: number | null;
  grant: Promise<Grant> | null;
  grantId: string | null;
}

/**
 * Keeps the exchange of each token while it is under way and for a short time afterwards, so that a client
 * sending many requests, or one token on many paths, costs the API one exchange. The API still decides on
 * every call made with the exchanged token, so a revoked grant gains nothing by it. Nothing refused is kept.
 */
export class SharedExchanges<Grant extends { readonly grantId: string }> {
  /** By the token's SHA-256; the token itself is not kept. */
  private readonly entries = new Map<string, Entry<Grant>>();

  /**
   * @param open - Opens an agent-interface session that holds no token yet.
   * @param now - The time, in epoch milliseconds; `Date.now` by default.
   */
  constructor(
    private readonly open: () => AgentApiSession,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Shows a token live: by the exchange kept for it, by joining the one under way, or by a new one.
   *
   * @param mcpToken - The token shown.
   * @param exchange - Exchanges it on the session given; called only when a new exchange is needed.
   * @returns Resolves once the token is known to be live.
   * @throws {Error} What `exchange` threw, to everyone who joined it.
   */
  async showLive(mcpToken: string, exchange: (api: AgentApiSession) => Promise<void>): Promise<void> {
    await this.entryFor(mcpToken, exchange).exchanged;
  }

  /**
   * Shows a token live and tells which grant it acts under, with an agent-interface session of the
   * caller's own that holds the exchanged token.
   *
   * @param mcpToken - The token shown.
   * @param exchange - Exchanges it on the session given; called only when a new exchange is needed.
   * @param readGrant - Asks which grant the token a session holds acts under; called only when it is not known.
   * @returns The session, for the caller to use and close, and the grant.
   * @throws {Error} What `exchange` or reading the grant threw.
   */
  async take(
    mcpToken: string,
    exchange: (api: AgentApiSession) => Promise<void>,
    readGrant: (api: AgentApiSession) => Promise<Grant>,
  ): Promise<{ api: AgentApiSession; grant: Grant }> {
    const entry = this.entryFor(mcpToken, exchange);
    await entry.exchanged;
    const reading = entry.grant ?? readGrant(entry.api);
    entry.grant = reading;
    try {
      const grant = await reading;
      entry.grantId = grant.grantId;
      const api = this.open();
      api.adopt(entry.api);
      return { api, grant };
    } catch (error) {
      // The exchange was good; only what the grant is gets asked again.
      if (entry.grant === reading) entry.grant = null;
      throw error;
    }
  }

  /**
   * Forgets what is kept for a grant, once the agent interface refused its token.
   *
   * @param grantId - The grant whose access ended.
   */
  forgetGrant(grantId: string): void {
    for (const [key, entry] of this.entries) if (entry.grantId === grantId) this.entries.delete(key);
  }

  /** Forgets every exchange kept for its whole time, so no exchanged token stays in memory unused. */
  purge(): void {
    for (const [key, entry] of this.entries) if (this.isOver(entry)) this.entries.delete(key);
  }

  /**
   * Counts the exchanges kept or under way.
   *
   * @returns Their number.
   */
  get size(): number {
    return this.entries.size;
  }

  /** Whether an exchange was accepted too long ago to be shared. */
  private isOver(entry: Entry<Grant>): boolean {
    return entry.acceptedAt !== null && this.now() - entry.acceptedAt >= SHARED_EXCHANGE_MS;
  }

  /** Finds the usable entry of a token or starts a new exchange for it. */
  private entryFor(mcpToken: string, exchange: (api: AgentApiSession) => Promise<void>): Entry<Grant> {
    const key = tokenHash(mcpToken).toString('hex');
    const known = this.entries.get(key);
    // A token near its end, or refused since, is not held any more: then the exchange is of no use either.
    if (known !== undefined && (known.acceptedAt === null || (!this.isOver(known) && known.api.holdsFor(mcpToken)))) return known;
    this.entries.delete(key);
    this.purge();
    if (this.entries.size >= MAX_SHARED_EXCHANGES) {
      const oldest = this.entries.keys().next();
      if (oldest.done !== true) this.entries.delete(oldest.value);
    }
    const api = this.open();
    const entry: Entry<Grant> = {
      api,
      exchanged: exchange(api).then(
        () => {
          entry.acceptedAt = this.now();
        },
        (error: unknown) => {
          if (this.entries.get(key) === entry) this.entries.delete(key);
          api.close();
          throw error;
        },
      ),
      acceptedAt: null,
      grant: null,
      grantId: null,
    };
    this.entries.set(key, entry);
    return entry;
  }
}
