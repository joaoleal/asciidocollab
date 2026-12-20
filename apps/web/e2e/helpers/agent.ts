import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import type { JsonWebKey, KeyObject } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';

/**
 * An agent as the specs drive it: an ES256 key, the issuer every DPoP `htu` is built on, and the API
 * address its requests travel to.
 */
export interface DemoAgent {
  /** Where requests are sent. */
  readonly api: string;
  /** The public base URL the server checks each proof's `htu` against. */
  readonly issuer: string;
  /** The private key that signs every proof. */
  readonly privateKey: KeyObject;
  /** The public half, carried in each proof's header. */
  readonly publicJwk: JsonWebKey;
  /** The last nonce the server sent, carried by every later proof. */
  nonce: string | null;
}

/**
 * Makes an agent with a fresh key, reading the issuer from the server's metadata.
 *
 * @param request - The request context used for discovery.
 * @param api - The API's address.
 * @returns The agent.
 */
export async function newDemoAgent(request: APIRequestContext, api: string): Promise<DemoAgent> {
  const metadata = await request.get(`${api}/.well-known/oauth-authorization-server`);
  if (!metadata.ok()) throw new Error(`newDemoAgent: no authorization server at ${api} (${metadata.status()})`);
  const { issuer }: { issuer: string } = await metadata.json();
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { kty, crv, x, y } = privateKey.export({ format: 'jwk' });
  return { api, issuer, privateKey, publicJwk: { kty, crv, x, y }, nonce: null };
}

/**
 * Signs a DPoP proof for one request.
 *
 * @param agent - The agent whose key signs it.
 * @param method - The HTTP method.
 * @param path - The request path, without query.
 * @param accessToken - The access token the request carries, hashed into `ath`; absent at the token endpoint.
 * @returns The compact JWS.
 */
export function dpopProof(agent: DemoAgent, method: string, path: string, accessToken?: string): string {
  const encode = (value: string | Buffer): string => Buffer.from(value).toString('base64url');
  const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: agent.publicJwk };
  const claims = {
    jti: randomUUID(),
    htm: method,
    htu: `${agent.issuer}${path}`,
    iat: Math.floor(Date.now() / 1000),
    ...(agent.nonce === null ? {} : { nonce: agent.nonce }),
    ...(accessToken === undefined ? {} : { ath: encode(createHash('sha256').update(accessToken).digest()) }),
  };
  const input = `${encode(JSON.stringify(header))}.${encode(JSON.stringify(claims))}`;
  return `${input}.${encode(sign('sha256', Buffer.from(input), { key: agent.privateKey, dsaEncoding: 'ieee-p1363' }))}`;
}

/**
 * Parses a body as JSON, tolerating one that is not.
 *
 * @param text - The body.
 * @returns The parsed value, or null when it is not JSON.
 */
function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** What one agent request answered. */
export interface AgentAnswer {
  /** The HTTP status. */
  readonly status: number;
  /** The parsed JSON body, or null when it was not JSON. */
  readonly body: unknown;
  /** The response headers, lower-cased. */
  readonly headers: Record<string, string>;
}

/**
 * Sends a request with a DPoP proof, answering one nonce challenge with the nonce the server sent.
 *
 * @param request - A request context WITHOUT the browser's cookies.
 * @param agent - The agent sending it.
 * @param method - `GET` or `POST`.
 * @param path - The request path.
 * @param options - A form body for the token endpoint, or an access token for the agent API.
 * @param options.form - Form fields, sent url-encoded.
 * @param options.accessToken - The access token, sent as `Authorization: DPoP`.
 * @returns The answer.
 */
export async function agentRequest(
  request: APIRequestContext,
  agent: DemoAgent,
  method: 'GET' | 'POST',
  path: string,
  options: { form?: Record<string, string>; accessToken?: string } = {},
): Promise<AgentAnswer> {
  for (let attempt = 0; ; attempt += 1) {
    const headers: Record<string, string> = { dpop: dpopProof(agent, method, path, options.accessToken) };
    if (options.accessToken !== undefined) headers['authorization'] = `DPoP ${options.accessToken}`;
    const response = await request.fetch(`${agent.api}${path}`, { method, headers, form: options.form });
    const answerHeaders = response.headers();
    const nonce = answerHeaders['dpop-nonce'];
    if (nonce !== undefined) agent.nonce = nonce;
    const text = await response.text();
    const challenged = (answerHeaders['www-authenticate'] ?? '').includes('use_dpop_nonce') || text.includes('use_dpop_nonce');
    if (!challenged || attempt > 0) {
      return { status: response.status(), body: parsedJson(text), headers: answerHeaders };
    }
  }
}
