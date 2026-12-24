/**
 * @file A stand-in for the API's internal token exchange and agent interface, on a loopback port. It
 * answers only callers with the service secret, as the API does, and only agent-interface calls made
 * with a token it gave for a live MCP token. Routes answer what a test registers.
 */
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
/** The service secret the stand-in and the MCP server under test share. */
export const TEST_INTERNAL_SECRET = 'test-internal-secret-0123456789abcdef';

/** One request an agent-interface route received, as the route sees it. */
export interface ReceivedCall {
  readonly method: string;
  /** Path and query under the server root, as sent. */
  readonly url: string;
  readonly headers: IncomingMessage['headers'];
  readonly body: Buffer;
  /** The grant the exchanged token acts under. */
  readonly grantId: string;
}

/** What a registered route answers. */
export interface CannedAnswer {
  readonly status: number;
  readonly headers?: Record<string, string>;
  /** A JSON value, sent as `application/json` unless `headers` says otherwise. */
  readonly json?: unknown;
  /** Raw bytes, sent as they are. */
  readonly bytes?: Buffer;
  /**
   * Writes a long-lived answer, such as an event stream, after the headers; ends it when it likes.
   *
   * @param response - The answer, its headers sent.
   */
  readonly stream?: (response: ServerResponse) => void;
}

/** A route: what it answers, given the call. */
export type RouteHandler = (call: ReceivedCall) => CannedAnswer | Promise<CannedAnswer>;

/** An exchanged token: its grant, the MCP token it came from, and when it ends. */
interface ExchangedRecord {
  readonly grantId: string;
  readonly subject: string;
  readonly expiresAt: number;
}

/**
 * Reads a whole request body.
 *
 * @param request - The request.
 * @returns Its bytes.
 */
async function bodyOf(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks);
}

/**
 * The stand-in. Start it, register MCP tokens and routes, point the MCP server's API address at
 * `apiUrl` and its public address at `publicUrl`.
 */
export class FakeAgentApi {
  /** The public base URL its discovery documents name. */
  readonly publicUrl: string;
  /** Every agent-interface call received, oldest first. */
  readonly calls: ReceivedCall[] = [];
  /** Every token-exchange request received, with its outcome status. */
  readonly exchanges: { status: number; subject: string; forwardedFor: string | undefined }[] = [];
  /** Lifetime of exchanged tokens, in seconds. */
  exchangedLifetimeSeconds = 300;
  /** The service secret callers must send; change it to stand in for an API set up with another. */
  internalSecret = TEST_INTERNAL_SECRET;
  /** Awaited before each exchange is answered, so a test can hold exchanges under way. */
  beforeExchange: (() => Promise<void>) | null = null;
  /** Revoked MCP tokens: their exchanged tokens are refused too. */
  private readonly revoked = new Set<string>();
  /** The status exchanges are refused with for now, or null. */
  private refusedForNow: 503 | 429 | 403 | null = null;
  /** The grant each issued MCP token acts under, and whose it is. */
  private readonly mcpTokens = new Map<string, { grantId: string; personId: string }>();
  private readonly exchanged = new Map<string, ExchangedRecord>();
  private readonly routes = new Map<string, RouteHandler>();
  private server: Server | undefined;
  private port = 0;

  /**
   * @param publicUrl - The public base URL the MCP server is known by.
   */
  constructor(publicUrl: string) {
    this.publicUrl = publicUrl;
  }

  /** Where the MCP server sends its requests. */
  get apiUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  /**
   * Starts listening on a free loopback port.
   *
   * @returns Resolves once listening.
   */
  async start(): Promise<void> {
    this.server = createServer((request, response) => {
      void this.handle(request, response);
    });
    await new Promise<void>((resolve) => this.server?.listen(0, '127.0.0.1', resolve));
    const address: AddressInfo | string | null = this.server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    this.port = address.port;
  }

  /**
   * Stops listening.
   *
   * @returns Resolves once closed.
   */
  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }

  /**
   * Makes an MCP token known, as the authorization server would have issued it.
   *
   * @param token - The token.
   * @param grantId - The grant it acts under.
   * @param personId - Whose grant it is; a person of that grant alone by default.
   */
  issueMcpToken(token: string, grantId: string, personId = `person-${grantId}`): void {
    this.mcpTokens.set(token, { grantId, personId });
  }

  /**
   * Revokes an MCP token and every token exchanged for it.
   *
   * @param token - The MCP token.
   */
  revokeMcpToken(token: string): void {
    this.revoked.add(token);
  }

  /**
   * Refuses every exchange for now, as the API does for a paused grant (503) or past its limit (429).
   *
   * @param status - The answer's status, or null to accept exchanges again.
   */
  refuseForNow(status: 503 | 429 | 403 | null): void {
    this.refusedForNow = status;
  }

  /**
   * Registers what one agent-interface route answers.
   *
   * @param method - HTTP method.
   * @param path - Path under `/agent/v1`, without query; `{id}` segments match anything.
   * @param handler - The answer.
   */
  route(method: string, path: string, handler: RouteHandler): void {
    this.routes.set(`${method} ${path}`, handler);
  }

  /**
   * Answers one request.
   *
   * @param request - The request.
   * @param response - The response.
   * @returns Resolves once answered.
   */
  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await bodyOf(request);
    const url = request.url ?? '/';
    const internal = url === '/internal/agent/exchange' || url.startsWith('/agent/v1/');
    if (internal && request.headers['x-agent-internal-secret'] !== this.internalSecret) {
      response.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"Not Found"}');
      return;
    }
    if (request.method === 'POST' && url === '/internal/agent/exchange') return this.exchange(request, body, response);
    if (url.startsWith('/agent/v1/')) return this.agentCall(request, body, response);
    const metadata = request.method === 'GET' ? this.metadata(url) : undefined;
    if (metadata !== undefined) {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(metadata));
      return;
    }
    response.writeHead(404).end();
  }

  /**
   * The discovery documents, shaped as the API serves them: the MCP resource's protected resource
   * metadata (RFC 9728) and the authorization server metadata (RFC 8414).
   *
   * @param url - The path asked for.
   * @returns The document, or undefined for another path.
   */
  private metadata(url: string): unknown {
    if (url === '/.well-known/oauth-protected-resource/mcp') {
      return {
        resource: `${this.publicUrl}/mcp`,
        authorization_servers: [this.publicUrl],
        scopes_supported: ['projects:read', 'files:read'],
        bearer_methods_supported: ['header'],
      };
    }
    if (url === '/.well-known/oauth-authorization-server') {
      return {
        issuer: this.publicUrl,
        authorization_endpoint: `${this.publicUrl}/oauth/authorize`,
        token_endpoint: `${this.publicUrl}/oauth/token`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
      };
    }
    return undefined;
  }

  /**
   * The internal exchange of an MCP token.
   *
   * @param request - The request.
   * @param body - Its JSON body.
   * @param response - The response.
   */
  private async exchange(request: IncomingMessage, body: Buffer, response: ServerResponse): Promise<void> {
    const sent: unknown = JSON.parse(body.toString('utf8'));
    const named: unknown = sent !== null && typeof sent === 'object' ? Reflect.get(sent, 'token') : undefined;
    const subject = typeof named === 'string' ? named : '';
    const forwarded = request.headers['x-forwarded-for'];
    const record = { status: 0, subject, forwardedFor: typeof forwarded === 'string' ? forwarded : undefined };
    this.exchanges.push(record);
    await this.beforeExchange?.();
    const answer = (status: number, json: unknown, extra: Record<string, string> = {}) => {
      record.status = status;
      response.writeHead(status, { 'content-type': 'application/json', ...extra }).end(JSON.stringify(json));
    };
    const issued = this.mcpTokens.get(subject);
    if (issued === undefined || this.revoked.has(subject)) return answer(401, { error: 'invalid_token' });
    if (this.refusedForNow !== null) {
      const error = this.refusedForNow === 403 ? 'access_denied' : 'temporarily_unavailable';
      return answer(this.refusedForNow, { error }, this.refusedForNow === 429 ? { 'retry-after': '17' } : {});
    }
    const token = `exchanged-${randomUUID()}`;
    this.exchanged.set(token, { grantId: issued.grantId, subject, expiresAt: Date.now() + this.exchangedLifetimeSeconds * 1000 });
    return answer(200, { accessToken: token, expiresIn: this.exchangedLifetimeSeconds, personId: issued.personId });
  }

  /**
   * An agent-interface call: authenticated like the real scope, then answered by its route.
   *
   * @param request - The request.
   * @param body - Its body.
   * @param response - The response.
   */
  private async agentCall(request: IncomingMessage, body: Buffer, response: ServerResponse): Promise<void> {
    const url = request.url ?? '/';
    const path = url.split('?', 1)[0] ?? url;
    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    const record = token === undefined ? undefined : this.exchanged.get(token);
    if (record === undefined || this.revoked.has(record.subject) || record.expiresAt <= Date.now()) {
      response
        .writeHead(401, { 'content-type': 'application/problem+json' })
        .end(JSON.stringify({ type: 'https://asciidocollab.dev/problems/invalid_token', title: 'Unauthorized', status: 401 }));
      return;
    }
    const call: ReceivedCall = { method: request.method ?? '', url, headers: request.headers, body, grantId: record.grantId };
    this.calls.push(call);
    const handler = this.match(request.method ?? '', path.slice('/agent/v1'.length));
    const answer: CannedAnswer = handler === undefined ? { status: 404, json: { type: 'https://asciidocollab.dev/problems/not_found', title: 'Not Found', status: 404 } } : await handler(call);
    const headers: Record<string, string> = { ...answer.headers };
    if (answer.json !== undefined) {
      headers['content-type'] ??= answer.status >= 400 ? 'application/problem+json' : 'application/json';
      response.writeHead(answer.status, headers).end(JSON.stringify(answer.json));
      return;
    }
    if (answer.stream !== undefined) {
      response.writeHead(answer.status, headers);
      response.flushHeaders();
      answer.stream(response);
      return;
    }
    response.writeHead(answer.status, headers).end(answer.bytes ?? Buffer.alloc(0));
  }

  /**
   * Finds the route for a call.
   *
   * @param method - HTTP method.
   * @param path - Path under `/agent/v1`.
   * @returns The handler, or undefined.
   */
  private match(method: string, path: string): RouteHandler | undefined {
    const segments = path.split('/');
    for (const [key, handler] of this.routes) {
      const [routeMethod, routePath] = key.split(' ');
      if (routeMethod !== method || routePath === undefined) continue;
      const pattern = routePath.split('/');
      if (pattern.length === segments.length && pattern.every((part, index) => part.startsWith('{') || part === segments[index])) return handler;
    }
    return undefined;
  }
}
