/**
 * @file A stand-in for the API's authorization server and agent interface, on a loopback port. It
 * checks every DPoP proof with `jose`, independently of the MCP server's own code: the nonce, the
 * token exchange with its forwarded proof, and that every agent-interface call is made with the
 * exchanged token and the key it is bound to. Routes answer what a test registers.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { calculateJwkThumbprint, compactVerify, decodeProtectedHeader, importJWK } from 'jose';
import type { JWK } from 'jose';

export const TOKEN_EXCHANGE_GRANT = 'urn:ietf:params:oauth:grant-type:token-exchange';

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

/** An MCP token the stand-in knows: its grant and the agent key it is bound to. */
interface McpTokenRecord {
  readonly grantId: string;
  readonly jkt: string;
}

/** An exchanged token: its grant, the caller key it is bound to, and when it ends. */
interface ExchangedRecord {
  readonly grantId: string;
  readonly jkt: string;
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
 * Hashes a token into `ath`.
 *
 * @param token - The token.
 * @returns base64url SHA-256.
 */
export function athOf(token: string): string {
  return createHash('sha256').update(token).digest('base64url');
}

/**
 * Verifies a DPoP proof with jose.
 *
 * @param proof - The compact JWS.
 * @param expected - What it must say.
 * @param expected.htm - Method, or the methods any of which it may name.
 * @param expected.htu - URL without query.
 * @param expected.ath - Token hash, or undefined for none.
 * @param expected.nonce - Nonce, or undefined when none is required.
 * @returns The key thumbprint and jti, or null when the proof fails.
 */
export async function verifiedProof(
  proof: string | undefined,
  expected: { htm: string | readonly string[]; htu: string; ath?: string; nonce?: string },
): Promise<{ jkt: string; jti: string; nonce: unknown } | null> {
  if (proof === undefined) return null;
  try {
    const header = decodeProtectedHeader(proof);
    if (header.typ !== 'dpop+jwt' || header.jwk === undefined || header.alg === undefined) return null;
    const jwk: JWK = header.jwk;
    const verified = await compactVerify(proof, await importJWK(jwk, header.alg));
    const claims: Record<string, unknown> = JSON.parse(new TextDecoder().decode(verified.payload));
    const methods: readonly unknown[] = typeof expected.htm === 'string' ? [expected.htm] : expected.htm;
    if (!methods.includes(claims['htm']) || claims['htu'] !== expected.htu) return null;
    if (claims['ath'] !== expected.ath) return null;
    if (typeof claims['iat'] !== 'number' || Math.abs(claims['iat'] * 1000 - Date.now()) > 60_000) return null;
    if (expected.nonce !== undefined && claims['nonce'] !== expected.nonce) return null;
    return { jkt: await calculateJwkThumbprint(jwk, 'sha256'), jti: String(claims['jti']), nonce: claims['nonce'] };
  } catch {
    return null;
  }
}

/**
 * The stand-in. Start it, register MCP tokens and routes, point the MCP server's API address at
 * `apiUrl` and its public address at `publicUrl`.
 */
export class FakeAgentApi {
  /** The public base URL proofs must name. */
  readonly publicUrl: string;
  /** Every agent-interface call received, oldest first. */
  readonly calls: ReceivedCall[] = [];
  /** Every token-exchange request received, with its outcome status. */
  readonly exchanges: { status: number; subject: string; callerJkt: string | null; forwardedFor: string | undefined }[] = [];
  /** Lifetime of exchanged tokens, in seconds. */
  exchangedLifetimeSeconds = 300;
  /** The nonce proofs must carry; change it to make the next call a nonce challenge. */
  nonce = 'nonce-1';
  /** Revoked MCP tokens: their exchanged tokens are refused too. */
  private readonly revoked = new Set<string>();
  /** The status exchanges are refused with for now, or null. */
  private refusedForNow: 503 | 429 | 403 | null = null;
  private readonly mcpTokens = new Map<string, McpTokenRecord>();
  private readonly exchanged = new Map<string, ExchangedRecord>();
  private readonly seenJti = new Set<string>();
  private readonly routes = new Map<string, RouteHandler>();
  private server: Server | undefined;
  private port = 0;

  /**
   * @param publicUrl - The public base URL the MCP server signs proofs for.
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
   * @param jkt - Thumbprint of the agent key it is bound to.
   */
  issueMcpToken(token: string, grantId: string, jkt: string): void {
    this.mcpTokens.set(token, { grantId, jkt });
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
    if (request.method === 'POST' && url === '/oauth/token') return this.token(request, body, response);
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
        dpop_bound_access_tokens_required: true,
        dpop_signing_alg_values_supported: ['ES256', 'EdDSA'],
      };
    }
    if (url === '/.well-known/oauth-authorization-server') {
      return {
        issuer: this.publicUrl,
        authorization_endpoint: `${this.publicUrl}/oauth/authorize`,
        token_endpoint: `${this.publicUrl}/oauth/token`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:device_code', TOKEN_EXCHANGE_GRANT],
        code_challenge_methods_supported: ['S256'],
        dpop_signing_alg_values_supported: ['ES256', 'EdDSA'],
      };
    }
    return undefined;
  }

  /**
   * The token endpoint: token exchange only.
   *
   * @param request - The request.
   * @param body - Its form body.
   * @param response - The response.
   */
  private async token(request: IncomingMessage, body: Buffer, response: ServerResponse): Promise<void> {
    const form = new URLSearchParams(body.toString('utf8'));
    const header = request.headers.dpop;
    const caller = await verifiedProof(typeof header === 'string' ? header : undefined, {
      htm: 'POST',
      htu: `${this.publicUrl}/oauth/token`,
    });
    const subject = form.get('subject_token') ?? '';
    const answer = (status: number, json: unknown, extra: Record<string, string> = {}) => {
      const forwardedFor = request.headers['x-forwarded-for'];
      this.exchanges.push({ status, subject, callerJkt: caller?.jkt ?? null, forwardedFor: typeof forwardedFor === 'string' ? forwardedFor : undefined });
      response.writeHead(status, { 'content-type': 'application/json', 'dpop-nonce': this.nonce, ...extra }).end(JSON.stringify(json));
    };
    if (caller === null) return answer(400, { error: 'invalid_dpop_proof' });
    if (caller.nonce !== this.nonce) return answer(400, { error: 'use_dpop_nonce' });
    if (this.seenJti.has(caller.jti)) return answer(400, { error: 'invalid_dpop_proof' });
    this.seenJti.add(caller.jti);
    const record = this.mcpTokens.get(subject);
    // Like the API: the proof of any request of the MCP transport, at the MCP address.
    const forwarded = await verifiedProof(form.get('subject_dpop') ?? undefined, {
      htm: ['GET', 'POST', 'DELETE'],
      htu: `${this.publicUrl}/mcp`,
      ath: athOf(subject),
    });
    const valid =
      form.get('grant_type') === TOKEN_EXCHANGE_GRANT &&
      form.get('subject_token_type') === 'urn:ietf:params:oauth:token-type:access_token' &&
      form.get('resource') === `${this.publicUrl}/agent/v1` &&
      record !== undefined &&
      !this.revoked.has(subject) &&
      forwarded !== null &&
      forwarded.jkt === record.jkt &&
      !this.seenJti.has(`forwarded:${forwarded.jti}`);
    if (!valid || record === undefined || forwarded === null) return answer(400, { error: 'invalid_grant', error_description: 'The subject token or its DPoP proof is invalid.' });
    this.seenJti.add(`forwarded:${forwarded.jti}`);
    if (this.refusedForNow !== null) {
      const error = this.refusedForNow === 403 ? 'access_denied' : 'temporarily_unavailable';
      return answer(this.refusedForNow, { error }, this.refusedForNow === 429 ? { 'retry-after': '17' } : {});
    }
    const token = `exchanged-${randomUUID()}`;
    this.exchanged.set(token, {
      grantId: record.grantId,
      jkt: caller.jkt,
      subject,
      expiresAt: Date.now() + this.exchangedLifetimeSeconds * 1000,
    });
    return answer(200, {
      access_token: token,
      issued_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      token_type: 'DPoP',
      expires_in: this.exchangedLifetimeSeconds,
      scope: 'projects:read files:read',
      authorization_details: [],
    });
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
    const unauthorized = (error: string) => {
      response
        .writeHead(401, {
          'content-type': 'application/problem+json',
          'www-authenticate': `DPoP algs="ES256 EdDSA", error="${error}"`,
          'dpop-nonce': this.nonce,
        })
        .end(JSON.stringify({ type: `https://asciidocollab.dev/problems/${error}`, title: 'Unauthorized', status: 401 }));
    };
    const token = /^DPoP (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    const record = token === undefined ? undefined : this.exchanged.get(token);
    if (token === undefined || record === undefined || this.revoked.has(record.subject) || record.expiresAt <= Date.now()) {
      return unauthorized('invalid_token');
    }
    const header = request.headers.dpop;
    const proof = await verifiedProof(typeof header === 'string' ? header : undefined, {
      htm: request.method ?? '',
      htu: `${this.publicUrl}${path}`,
      ath: athOf(token),
    });
    if (proof === null || proof.jkt !== record.jkt || this.seenJti.has(proof.jti)) return unauthorized('invalid_dpop_proof');
    if (proof.nonce !== this.nonce) return unauthorized('use_dpop_nonce');
    this.seenJti.add(proof.jti);
    const call: ReceivedCall = { method: request.method ?? '', url, headers: request.headers, body, grantId: record.grantId };
    this.calls.push(call);
    const handler = this.match(request.method ?? '', path.slice('/agent/v1'.length));
    const answer: CannedAnswer = handler === undefined ? { status: 404, json: { type: 'https://asciidocollab.dev/problems/not_found', title: 'Not Found', status: 404 } } : await handler(call);
    const headers: Record<string, string> = { 'dpop-nonce': this.nonce, ...answer.headers };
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
