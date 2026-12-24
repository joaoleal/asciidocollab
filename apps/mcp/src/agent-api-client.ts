import { createHash, timingSafeEqual } from 'node:crypto';

/** The credentials an agent sent with the MCP request being served. */
export interface SubjectCredentials {
  /** The MCP-audience access token. */
  readonly mcpToken: string;
  /**
   * The assistant's address as this server worked it out, never as the assistant named it. It goes to the
   * API in `X-Forwarded-For`, which believes it from this server alone, so that failures count each
   * assistant apart rather than every assistant as this server.
   */
  readonly clientAddress?: string;
}

/** Where the client sends its requests and how it proves itself there. */
export interface AgentApiClientOptions {
  /** Base URL the requests go to (the API's address on the network this server shares with it). */
  readonly apiUrl: string;
  /** The service secret the API answers this server for. */
  readonly internalSecret: string;
  /** How long one call may take, in milliseconds. */
  readonly requestTimeoutMs: number;
  /** The largest answer read, in bytes. */
  readonly maxResponseBytes: number;
  /** The time, in epoch milliseconds; `Date.now` by default. */
  readonly now?: () => number;
}

/** One agent-interface call. */
export interface AgentApiRequest {
  /** HTTP method. */
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Path under `/agent/v1`, starting with `/`, with its query. */
  readonly path: string;
  /** A JSON body. */
  readonly json?: unknown;
  /** A raw body and its type. */
  readonly body?: { readonly bytes: Buffer; readonly contentType: string };
  /** Further headers, such as `If-Match`. */
  readonly headers?: Readonly<Record<string, string>>;
}

/** What the agent interface answered. */
export interface AgentApiResponse {
  /** HTTP status. */
  readonly status: number;
  /** Its headers. */
  readonly headers: Headers;
  /** Its whole body. */
  readonly body: Buffer;
}

/** The API refused an exchange; nothing of its answer is kept beyond the error code. */
export class ExchangeRefusedError extends Error {
  /**
   * @param status - The status of the answer; 401 when no exchange could be asked for.
   * @param code - Its `error` code.
   * @param retryAfter - Seconds after which asking again may succeed, when the API named them.
   */
  constructor(
    readonly status: number,
    readonly code: string,
    readonly retryAfter?: number,
  ) {
    super(`The token exchange was refused with ${status}: ${code}`);
    this.name = 'ExchangeRefusedError';
  }

  /**
   * Whether the token itself is refused. Every other refusal says nothing against it: a limit, a paused
   * grant, agents switched off, or an API that does not know this server's secret. Telling an assistant
   * otherwise would make it throw a good token away.
   *
   * @returns True for a 401 alone.
   */
  get refusesToken(): boolean {
    return this.status === 401;
  }
}

/**
 * Reads a `Retry-After` header given in seconds.
 *
 * @param value - The header, or null.
 * @returns The seconds, or undefined when it names none.
 */
export function secondsIn(value: string | null): number | undefined {
  return value !== null && /^\d{1,9}$/.test(value) ? Number(value) : undefined;
}

/** The form of a Bearer token (RFC 6750). */
export const BEARER_TOKEN = /^[\w\-.~+/]+=*$/;

/** The form of a person's id, a UUID or the like. */
const PERSON_ID = /^[\w-]{1,64}$/;

/** An error code as OAuth words one; anything else is not repeated. */
const ERROR_CODE = /^[a-z_]{1,64}$/;

/**
 * An exchanged token is used until less than this much of its life is left; a token that lives no
 * longer than this is used for half its life.
 */
export const TOKEN_RENEWAL_MARGIN_MS = 60_000;

/** The exchanged token a session holds, in memory only. */
interface HeldToken {
  readonly token: string;
  /** When it is exchanged again rather than used. */
  readonly renewAt: number;
  /** SHA-256 of the MCP token it was exchanged for; the MCP token itself is not kept. */
  readonly subjectHash: Buffer;
  /** Who granted the access, as an opaque id: one person's sessions and requests are counted together by it. */
  readonly personId: string;
}

/**
 * Hashes a token, so that tokens are compared and kept track of without holding them.
 *
 * @param token - An MCP token.
 * @returns Its SHA-256.
 */
export function tokenHash(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

/**
 * Takes the bytes of an answer about to be read into memory, or throws to have the rest left unread. It is
 * told how many more there are, and how many that makes for this answer.
 */
export type AnswerClaim = (more: number, total: number) => void;

/**
 * Reads a body up to a limit, refusing a larger one as soon as it is known to be larger.
 *
 * @param response - The answer.
 * @param limit - The most bytes read.
 * @param claim - Asked before the bytes are read, all at once when the answer tells its size.
 * @returns The bytes.
 * @throws {Error} When the body is larger than the limit, or what `claim` threw.
 */
async function boundedBody(response: Response, limit: number, claim: AnswerClaim = () => undefined): Promise<Buffer> {
  if (response.body === null) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  let claimed = 0;
  const admit = (total: number): void => {
    if (total > limit) throw new Error('The agent interface answer is too large');
    if (total <= claimed) return;
    claim(total - claimed, total);
    claimed = total;
  };
  try {
    const declared = Number(response.headers.get('content-length') ?? Number.NaN);
    // The length of a compressed answer is not that of what is read.
    if (Number.isFinite(declared) && !response.headers.has('content-encoding')) admit(declared);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      admit(size);
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
  return Buffer.concat(chunks);
}

/** What a session shares with its client. */
interface ClientState {
  readonly options: AgentApiClientOptions;
  readonly now: () => number;
}

/**
 * One MCP session's view of the agent interface. It exchanges the agent's MCP token, keeps the exchanged
 * token in memory, uses it until a minute of its life is left (half, for one living a minute or less) or
 * the agent interface refuses it, and only then exchanges again, with the credentials of the MCP request
 * being served. The MCP token itself never reaches the agent interface.
 */
export class AgentApiSession {
  private held: HeldToken | null = null;
  /** Exchanges under way by the hash of their MCP token: one token's refusal is never another's. */
  private readonly pending = new Map<string, Promise<HeldToken>>();
  /** The address of the assistant of the latest MCP request, for calls made without one. */
  private clientAddress: string | undefined;
  private refused = false;
  private closed = false;

  /**
   * @param state - What the session shares with its client.
   */
  constructor(private readonly state: ClientState) {}

  /**
   * Exchanges the agent's MCP token for an agent-interface token now, replacing the one held.
   *
   * @param subject - The credentials of the MCP request.
   * @returns Resolves once the new token is held.
   * @throws {ExchangeRefusedError} When the API refuses.
   */
  async exchange(subject: SubjectCredentials): Promise<void> {
    this.remember(subject);
    this.held = null;
    await this.token(subject);
  }

  /**
   * Tells whether the token held is still good to use and came from this MCP token, which is then live:
   * the exchanged token never outlives it. Compared in constant time.
   *
   * @param mcpToken - The MCP token a request carries.
   * @returns True when the request needs no exchange.
   */
  holdsFor(mcpToken: string): boolean {
    return this.held !== null && this.state.now() < this.held.renewAt && timingSafeEqual(this.held.subjectHash, tokenHash(mcpToken));
  }

  /**
   * The person whose grant the token held acts under.
   *
   * @returns An opaque id, only to count by; null while no token is held.
   */
  get personId(): string | null {
    return this.held?.personId ?? null;
  }

  /**
   * Whether the agent interface refused the token held, well within its life, and none has replaced it:
   * it, or the MCP token it came from, was revoked.
   *
   * @returns True until another token is held.
   */
  get wasRefused(): boolean {
    return this.refused;
  }

  /**
   * Takes over the token another session holds, once it is known to act under the same grant. Calls under
   * way go on: one whose old token is refused finds the new one.
   *
   * @param other - The session the token was exchanged on; not used afterwards.
   */
  adopt(other: AgentApiSession): void {
    if (this.closed || other.held === null) return;
    this.hold(other.held);
  }

  /**
   * Forgets the held token, as when the MCP session ends; nothing is exchanged afterwards.
   */
  close(): void {
    this.closed = true;
    this.held = null;
  }

  /**
   * Calls the agent interface. A refused token is exchanged again once, with the given credentials.
   *
   * @param request - Method, path, body and headers to send.
   * @param subject - The credentials of the MCP request being served, or null when none is (a
   *   background call), in which case no exchange can be made.
   * @param claim - Asked for the memory of the answer as it is read; none is asked when left out.
   * @returns The answer.
   * @throws {ExchangeRefusedError} When a needed exchange is refused or impossible.
   * @throws {Error} On a network failure, a timeout, or an answer over the size limit.
   */
  async call(request: AgentApiRequest, subject: SubjectCredentials | null, claim?: AnswerClaim): Promise<AgentApiResponse> {
    this.remember(subject);
    const held = await this.token(subject);
    const response = await this.send(request, held.token, claim);
    if (response.status !== 401) return response;
    // Another request may have brought a newer token meanwhile; only the refused one is forgotten.
    if (this.held === held) {
      this.held = null;
      this.refused = true;
    }
    if (subject === null) return response;
    const renewed = await this.token(subject);
    return this.send(request, renewed.token, claim);
  }

  /**
   * Opens a long-lived answer, such as the event stream, without reading it.
   *
   * @param path - Path under `/agent/v1`.
   * @param subject - The credentials of the MCP request being served, or null.
   * @param signal - Ends the stream.
   * @returns The response, its body unread.
   * @throws {ExchangeRefusedError} When a needed exchange is refused or impossible.
   */
  async stream(path: string, subject: SubjectCredentials | null, signal: AbortSignal): Promise<Response> {
    this.remember(subject);
    const held = await this.token(subject);
    // Its headers come at once or not at all: a hung API must not hold up the request that asked for the stream.
    const opening = new AbortController();
    const timer = setTimeout(() => opening.abort(), this.state.options.requestTimeoutMs);
    try {
      return await this.fetch({ method: 'GET', path, headers: { accept: 'text/event-stream' } }, held.token, AbortSignal.any([signal, opening.signal]));
    } finally {
      clearTimeout(timer);
    }
  }

  /** Keeps the assistant's address of the MCP request being served, for later background calls. */
  private remember(subject: SubjectCredentials | null): void {
    if (subject?.clientAddress !== undefined) this.clientAddress = subject.clientAddress;
  }

  /** The headers every request to the API carries: this server's proof of itself and the assistant's address. */
  private serviceHeaders(clientAddress: string | undefined): Record<string, string> {
    return {
      'x-agent-internal-secret': this.state.options.internalSecret,
      'user-agent': 'asciidocollab-mcp',
      ...(clientAddress === undefined ? {} : { 'x-forwarded-for': clientAddress }),
    };
  }

  /** Puts a new token in the place of the one held. */
  private hold(token: HeldToken): void {
    this.held = token;
    this.refused = false;
  }

  /**
   * Gives a usable token: the held one until its renewal time, else a new exchange. Concurrent calls
   * with the same MCP token share one exchange.
   *
   * @param subject - Credentials for a new exchange, or null when none can be made.
   * @returns The exchanged token and when it ends.
   * @throws {ExchangeRefusedError} When an exchange is needed and refused or impossible.
   */
  private async token(subject: SubjectCredentials | null): Promise<HeldToken> {
    if (this.closed) throw new ExchangeRefusedError(401, 'session_ended');
    if (this.held !== null && this.state.now() < this.held.renewAt) return this.held;
    if (subject === null) throw new ExchangeRefusedError(401, 'reauthentication_required');
    const subjectHash = tokenHash(subject.mcpToken);
    const key = subjectHash.toString('hex');
    const underWay = this.pending.get(key);
    if (underWay !== undefined) return underWay;
    const exchange = this.requestExchange(subject, subjectHash);
    this.pending.set(key, exchange);
    try {
      const token = await exchange;
      if (!this.closed) this.hold(token);
      return token;
    } finally {
      this.pending.delete(key);
    }
  }

  /**
   * Asks the API for an exchange.
   *
   * @param subject - The MCP token and the address it came from.
   * @param subjectHash - The token's SHA-256.
   * @returns The new token.
   * @throws {ExchangeRefusedError} When refused, or answered with no usable token.
   */
  private async requestExchange(subject: SubjectCredentials, subjectHash: Buffer): Promise<HeldToken> {
    const { options } = this.state;
    const response = await fetch(`${options.apiUrl}/internal/agent/exchange`, {
      method: 'POST',
      headers: { ...this.serviceHeaders(subject.clientAddress ?? this.clientAddress), 'content-type': 'application/json' },
      body: JSON.stringify({ token: subject.mcpToken }),
      // A redirect would carry the secret and the token to wherever it points.
      redirect: 'manual',
      signal: AbortSignal.timeout(options.requestTimeoutMs),
    });
    const answer = await this.json(response);
    if (!response.ok) {
      const code = answer['error'];
      throw new ExchangeRefusedError(
        response.status,
        typeof code === 'string' && ERROR_CODE.test(code) ? code : 'invalid_response',
        secondsIn(response.headers.get('retry-after')),
      );
    }
    const token = answer['accessToken'];
    const expiresIn = answer['expiresIn'];
    const personId = answer['personId'];
    // A token no header can carry would be repeated in the error of the call that tries to send it.
    if (typeof token !== 'string' || !BEARER_TOKEN.test(token) || typeof expiresIn !== 'number' || typeof personId !== 'string' || !PERSON_ID.test(personId)) {
      throw new ExchangeRefusedError(response.status, 'invalid_response');
    }
    const lifetime = expiresIn * 1000;
    return {
      token,
      renewAt: this.state.now() + (lifetime > TOKEN_RENEWAL_MARGIN_MS ? lifetime - TOKEN_RENEWAL_MARGIN_MS : lifetime / 2),
      subjectHash,
      personId,
    };
  }

  /**
   * Reads an exchange answer as a JSON object, within the size limit.
   *
   * @param response - The answer.
   * @returns Its members; empty when it is no JSON object.
   */
  private async json(response: Response): Promise<Record<string, unknown>> {
    try {
      const bytes = await boundedBody(response, 65_536);
      const parsed: unknown = JSON.parse(bytes.toString('utf8'));
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.fromEntries(Object.entries(parsed)) : {};
    } catch {
      return {};
    }
  }

  /**
   * Sends one call and reads its answer within the size limit.
   *
   * @param request - The call.
   * @param token - The exchanged token.
   * @param claim - Asked for the memory of the answer.
   * @returns The answer.
   */
  private async send(request: AgentApiRequest, token: string, claim: AnswerClaim | undefined): Promise<AgentApiResponse> {
    const response = await this.fetch(request, token, AbortSignal.timeout(this.state.options.requestTimeoutMs));
    const body = await boundedBody(response, this.state.options.maxResponseBytes, claim);
    return { status: response.status, headers: response.headers, body };
  }

  /**
   * Sends one call with the exchanged token.
   *
   * @param request - The call.
   * @param token - The exchanged token.
   * @param signal - Aborts the call.
   * @returns The response, unread.
   */
  private async fetch(request: AgentApiRequest, token: string, signal: AbortSignal): Promise<Response> {
    const headers: Record<string, string> = {
      ...request.headers,
      ...this.serviceHeaders(this.clientAddress),
      authorization: `Bearer ${token}`,
    };
    let body: string | Uint8Array<ArrayBuffer> | undefined;
    if (request.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(request.json);
    } else if (request.body !== undefined) {
      headers['content-type'] = request.body.contentType;
      body = new Uint8Array(request.body.bytes);
    }
    return fetch(`${this.state.options.apiUrl}/agent/v1${request.path}`, {
      method: request.method,
      headers,
      redirect: 'manual',
      signal,
      ...(body === undefined ? {} : { body }),
    });
  }
}

/** The MCP server's client of the agent interface: it holds the service secret and opens one session per MCP session. */
export class AgentApiClient {
  private readonly state: ClientState;

  /**
   * @param options - Address, secret, limits and clock.
   */
  constructor(options: AgentApiClientOptions) {
    this.state = { options, now: options.now ?? Date.now };
  }

  /**
   * Opens the agent-interface side of one MCP session; it holds no token until its first call.
   *
   * @returns A session with this client's address and secret.
   */
  openSession(): AgentApiSession {
    return new AgentApiSession(this.state);
  }
}
