import { signDpopProof } from './dpop.js';
import type { DpopKey } from './dpop.js';

/** The credentials an agent sent with the MCP request being served: its MCP token and DPoP proof. */
export interface SubjectCredentials {
  /** The MCP-audience access token. */
  readonly mcpToken: string;
  /** The `DPoP` proof of the MCP request, forwarded as `subject_dpop`. */
  readonly proof: string;
  /**
   * The assistant's address as this server worked it out, never as the assistant named it. It goes to the
   * agent interface in `X-Forwarded-For`, which believes it from this server alone, so that failures and the
   * token endpoint's limit count each assistant apart rather than every assistant as this server.
   */
  readonly clientAddress?: string;
}

/** Where the client sends its requests and how it signs them. */
export interface AgentApiClientOptions {
  /** Base URL the requests go to (the API's address on the network this server shares with it). */
  readonly apiUrl: string;
  /** The public base URL: every proof names it, as the API expects. */
  readonly publicUrl: string;
  /** This server's own DPoP key. */
  readonly key: DpopKey;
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

/** The token endpoint refused an exchange; its body is never kept beyond the OAuth error code. */
export class ExchangeRefusedError extends Error {
  /**
   * @param status - The token endpoint's status.
   * @param code - Its OAuth `error` code.
   * @param retryAfter - Seconds after which asking again may succeed, when the endpoint named them.
   */
  constructor(
    readonly status: number,
    readonly code: string,
    readonly retryAfter?: number,
  ) {
    super(`The token exchange was refused: ${code}`);
    this.name = 'ExchangeRefusedError';
  }

  /**
   * Whether the refusal says nothing against the token: a rate limit, a paused grant or agents switched off
   * for now, after which the same token works again. A token endpoint answers `access_denied` to an
   * exchange only for the last of these.
   *
   * @returns True when the same credentials may be accepted later.
   */
  get isTemporary(): boolean {
    return this.status === 429 || this.code === 'temporarily_unavailable' || this.code === 'access_denied';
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

/** RFC 8693 names. */
const TOKEN_EXCHANGE_GRANT = 'urn:ietf:params:oauth:grant-type:token-exchange';
const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token';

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
}

/**
 * Tells whether a 401 or 400 asks for the server nonce (RFC 9449 §8 and §9).
 *
 * @param response - The answer.
 * @param oauthCode - The OAuth `error` of a token-endpoint answer, when read.
 * @returns True for `use_dpop_nonce`.
 */
function asksForNonce(response: { status: number; headers: Headers }, oauthCode?: string): boolean {
  if (oauthCode === 'use_dpop_nonce') return true;
  return response.status === 401 && (response.headers.get('www-authenticate') ?? '').includes('error="use_dpop_nonce"');
}

/**
 * Reads a body up to a limit, refusing a larger one as soon as it is known to be larger.
 *
 * @param response - The answer.
 * @param limit - The most bytes read.
 * @returns The bytes.
 * @throws {Error} When the body is larger than the limit.
 */
async function boundedBody(response: Response, limit: number): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel();
    throw new Error('The agent interface answer is too large');
  }
  if (response.body === null) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Error('The agent interface answer is too large');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/** What a session shares with its client: addresses, key, limits, clock and the current server nonce. */
interface ClientState {
  readonly options: AgentApiClientOptions;
  readonly now: () => number;
  nonce: string | undefined;
}

/**
 * One MCP session's view of the agent interface. It exchanges the agent's MCP token once, keeps the
 * exchanged token in memory, uses it until a minute of its life is left (half, for one living a minute or less) or the agent
 * interface refuses it, and only then exchanges again, with the credentials of the MCP request being
 * served. Every call is signed with this server's own key; the MCP token itself never reaches the agent
 * interface.
 */
export class AgentApiSession {
  private held: HeldToken | null = null;
  private pending: Promise<HeldToken> | null = null;
  /** The address of the assistant of the latest MCP request, for calls made without one. */
  private clientAddress: string | undefined;

  /**
   * @param state - What the session shares with its client.
   */
  constructor(private readonly state: ClientState) {}

  /**
   * Exchanges the agent's MCP token for an agent-interface token now, replacing the one held.
   *
   * @param subject - The MCP token and the proof of the request it came with.
   * @returns Resolves once the new token is held.
   * @throws {ExchangeRefusedError} When the token endpoint refuses.
   */
  async exchange(subject: SubjectCredentials): Promise<void> {
    this.remember(subject);
    this.held = null;
    await this.token(subject);
  }

  /**
   * Forgets the held token, as when the MCP session ends.
   */
  close(): void {
    this.held = null;
    this.pending = null;
  }

  /**
   * Calls the agent interface. A nonce challenge is answered once; a refused token is exchanged again
   * once, with the given credentials.
   *
   * @param request - Method, path, body and headers to send.
   * @param subject - The credentials of the MCP request being served, or null when none is (a
   *   background call), in which case no exchange can be made.
   * @returns The answer.
   * @throws {ExchangeRefusedError} When a needed exchange is refused or impossible.
   * @throws {Error} On a network failure, a timeout, or an answer over the size limit.
   */
  async call(request: AgentApiRequest, subject: SubjectCredentials | null): Promise<AgentApiResponse> {
    this.remember(subject);
    let held = await this.token(subject);
    let response = await this.send(request, held.token);
    if (asksForNonce(response)) response = await this.send(request, held.token);
    if (response.status === 401 && subject !== null) {
      this.held = null;
      held = await this.token(subject);
      response = await this.send(request, held.token);
      if (asksForNonce(response)) response = await this.send(request, held.token);
    }
    return response;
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
    let response = await this.fetch({ method: 'GET', path, headers: { accept: 'text/event-stream' } }, held.token, signal);
    if (asksForNonce(response)) {
      await response.body?.cancel();
      response = await this.fetch({ method: 'GET', path, headers: { accept: 'text/event-stream' } }, held.token, signal);
    }
    return response;
  }

  /** Keeps the assistant's address of the MCP request being served, for this call and later background ones. */
  private remember(subject: SubjectCredentials | null): void {
    if (subject?.clientAddress !== undefined) this.clientAddress = subject.clientAddress;
  }

  /** The header naming the assistant's address, when known. */
  private forwardedFor(): Record<string, string> {
    return this.clientAddress === undefined ? {} : { 'x-forwarded-for': this.clientAddress };
  }

  /**
   * Gives a usable token: the held one until its renewal time, else a new exchange.
   * Concurrent calls share one exchange.
   *
   * @param subject - Credentials for a new exchange, or null when none can be made.
   * @returns The exchanged token and when it ends.
   * @throws {ExchangeRefusedError} When an exchange is needed and refused or impossible.
   */
  private async token(subject: SubjectCredentials | null): Promise<HeldToken> {
    const now = this.state.now();
    if (this.held !== null && now < this.held.renewAt) return this.held;
    if (this.pending !== null) return this.pending;
    if (subject === null) throw new ExchangeRefusedError(401, 'reauthentication_required');
    this.pending = this.requestExchange(subject);
    try {
      this.held = await this.pending;
      return this.held;
    } finally {
      this.pending = null;
    }
  }

  /**
   * Asks the token endpoint for an exchange, answering one nonce challenge.
   *
   * @param subject - The MCP token and the agent's proof.
   * @returns The new token.
   * @throws {ExchangeRefusedError} When refused.
   */
  private async requestExchange(subject: SubjectCredentials): Promise<HeldToken> {
    const { options } = this.state;
    const form = new URLSearchParams({
      grant_type: TOKEN_EXCHANGE_GRANT,
      subject_token: subject.mcpToken,
      subject_token_type: ACCESS_TOKEN_TYPE,
      resource: `${options.publicUrl}/agent/v1`,
      subject_dpop: subject.proof,
    }).toString();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const proof = signDpopProof(options.key, {
        method: 'POST',
        url: `${options.publicUrl}/oauth/token`,
        now: this.state.now(),
        ...(this.state.nonce === undefined ? {} : { nonce: this.state.nonce }),
      });
      const response = await fetch(`${options.apiUrl}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', dpop: proof, 'user-agent': 'asciidocollab-mcp', ...this.forwardedFor() },
        body: form,
        signal: AbortSignal.timeout(options.requestTimeoutMs),
      });
      this.state.nonce = response.headers.get('dpop-nonce') ?? this.state.nonce;
      const answer = await this.json(response);
      if (response.ok) {
        const token = answer['access_token'];
        const expiresIn = answer['expires_in'];
        if (typeof token !== 'string' || typeof expiresIn !== 'number') throw new ExchangeRefusedError(response.status, 'invalid_response');
        const lifetime = expiresIn * 1000;
        return { token, renewAt: this.state.now() + (lifetime > TOKEN_RENEWAL_MARGIN_MS ? lifetime - TOKEN_RENEWAL_MARGIN_MS : lifetime / 2) };
      }
      const code = typeof answer['error'] === 'string' ? answer['error'] : 'invalid_response';
      if (!asksForNonce(response, code) || attempt === 1) throw new ExchangeRefusedError(response.status, code, secondsIn(response.headers.get('retry-after')));
    }
    throw new ExchangeRefusedError(400, 'use_dpop_nonce');
  }

  /**
   * Reads a token-endpoint answer as a JSON object, within the size limit.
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
   * Sends one call and reads its answer within the size limit, keeping the nonce it carries.
   *
   * @param request - The call.
   * @param token - The exchanged token.
   * @returns The answer.
   */
  private async send(request: AgentApiRequest, token: string): Promise<AgentApiResponse> {
    const response = await this.fetch(request, token, AbortSignal.timeout(this.state.options.requestTimeoutMs));
    const body = await boundedBody(response, this.state.options.maxResponseBytes);
    return { status: response.status, headers: response.headers, body };
  }

  /**
   * Sends one signed call.
   *
   * @param request - The call.
   * @param token - The exchanged token.
   * @param signal - Aborts the call.
   * @returns The response, unread.
   */
  private async fetch(request: AgentApiRequest, token: string, signal: AbortSignal): Promise<Response> {
    const { options } = this.state;
    const proof = signDpopProof(options.key, {
      method: request.method,
      url: `${options.publicUrl}/agent/v1${request.path}`,
      accessToken: token,
      now: this.state.now(),
      ...(this.state.nonce === undefined ? {} : { nonce: this.state.nonce }),
    });
    const headers: Record<string, string> = {
      ...request.headers,
      authorization: `DPoP ${token}`,
      dpop: proof,
      'user-agent': 'asciidocollab-mcp',
      ...this.forwardedFor(),
    };
    let body: string | Uint8Array<ArrayBuffer> | undefined;
    if (request.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(request.json);
    } else if (request.body !== undefined) {
      headers['content-type'] = request.body.contentType;
      body = new Uint8Array(request.body.bytes);
    }
    const response = await fetch(`${options.apiUrl}/agent/v1${request.path}`, {
      method: request.method,
      headers,
      signal,
      ...(body === undefined ? {} : { body }),
    });
    this.state.nonce = response.headers.get('dpop-nonce') ?? this.state.nonce;
    return response;
  }
}

/**
 * The MCP server's client of the agent interface: it holds this server's DPoP key and the server
 * nonce, and opens one session per MCP session.
 */
export class AgentApiClient {
  private readonly state: ClientState;

  /**
   * @param options - Addresses, key, limits and clock.
   */
  constructor(options: AgentApiClientOptions) {
    this.state = { options, now: options.now ?? Date.now, nonce: undefined };
  }

  /**
   * Opens the agent-interface side of one MCP session; it holds no token until its first call.
   *
   * @returns A session sharing this client's key and nonce.
   */
  openSession(): AgentApiSession {
    return new AgentApiSession(this.state);
  }
}
