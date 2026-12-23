import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import type { JsonWebKey, KeyObject } from 'node:crypto';
import { expect } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';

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
  /** The body as sent, for one that is not JSON such as an event stream. */
  readonly text: string;
  /** The response headers, lower-cased. */
  readonly headers: Record<string, string>;
}

/**
 * Sends a request with a DPoP proof, answering one nonce challenge with the nonce the server sent.
 *
 * @param request - A request context WITHOUT the browser's cookies.
 * @param agent - The agent sending it.
 * @param method - The HTTP method.
 * @param path - The request path.
 * @param options - A form body for the token endpoint, or an access token for the agent API.
 * @param options.form - Form fields, sent url-encoded.
 * @param options.accessToken - The access token, sent as `Authorization: DPoP`.
 * @param options.json - A JSON body for the agent API.
 * @param options.bytes - A raw body, such as an upload, sent as `options.contentType`.
 * @param options.contentType - The media type of `options.bytes`.
 * @param options.timeout - Most milliseconds to wait for the whole body; 0 for an event stream that stays open.
 * @returns The answer.
 */
export async function agentRequest(
  request: APIRequestContext,
  agent: DemoAgent,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  options: { form?: Record<string, string>; accessToken?: string; json?: object; bytes?: Buffer; contentType?: string; timeout?: number } = {},
): Promise<AgentAnswer> {
  for (let attempt = 0; ; attempt += 1) {
    // The proof names the path without its query, as the server compares it.
    const headers: Record<string, string> = { dpop: dpopProof(agent, method, path.split('?', 1)[0] ?? path, options.accessToken) };
    if (options.accessToken !== undefined) headers['authorization'] = `DPoP ${options.accessToken}`;
    if (options.contentType !== undefined) headers['content-type'] = options.contentType;
    const data = options.bytes ?? options.json;
    const response = await request.fetch(`${agent.api}${path}`, { method, headers, form: options.form, data, timeout: options.timeout });
    const answerHeaders = response.headers();
    const nonce = answerHeaders['dpop-nonce'];
    if (nonce !== undefined) agent.nonce = nonce;
    const text = await response.text();
    const challenged = (answerHeaders['www-authenticate'] ?? '').includes('use_dpop_nonce') || text.includes('use_dpop_nonce');
    if (!challenged || attempt > 0) {
      return { status: response.status(), body: parsedJson(text), text, headers: answerHeaders };
    }
  }
}

/** The device authorization grant type, as the token endpoint names it; client registration by an administrator says `device_code`. */
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

/** The API address the specs reach. */
const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

/**
 * Fails with the answer's body when a setup call does not succeed.
 *
 * @param what - What the call was for.
 * @param response - The answer.
 * @param response.ok - Whether it succeeded.
 * @param response.status - Its status.
 * @param response.text - Reads its body.
 * @returns The parsed JSON body.
 */
export async function required(
  what: string,
  response: { ok: () => boolean; status: () => number; text: () => Promise<string> },
): Promise<unknown> {
  const text = await response.text();
  if (!response.ok()) throw new Error(`${what} failed: ${response.status()} ${text}`);
  return text === '' ? null : JSON.parse(text);
}

/**
 * Reads a string member of a parsed JSON body.
 *
 * @param body - The parsed body.
 * @param path - Member names, outermost first.
 * @returns The string found.
 */
export function stringAt(body: unknown, ...path: string[]): string {
  let current: unknown = body;
  for (const name of path) current = current !== null && typeof current === 'object' ? Reflect.get(current, name) : undefined;
  if (typeof current !== 'string') throw new Error(`expected a string at ${path.join('.')}`);
  return current;
}

/**
 * Polls the token endpoint for the device code until tokens come, at the interval the server asks for.
 *
 * @param agentContext - A request context without cookies.
 * @param agent - The agent polling.
 * @param clientId - Its client id.
 * @param deviceCode - The device code.
 * @returns The token endpoint's successful body.
 */
export async function pollForTokens(
  agentContext: APIRequestContext,
  agent: DemoAgent,
  clientId: string,
  deviceCode: string,
): Promise<{ access_token: string; token_type: string; expires_in: number }> {
  let interval = 1;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const answer = await agentRequest(agentContext, agent, 'POST', '/oauth/token', {
      form: { grant_type: DEVICE_GRANT, device_code: deviceCode, client_id: clientId },
    });
    const body = answer.body;
    if (answer.status === 200 && body !== null && typeof body === 'object') {
      return {
        access_token: stringAt(body, 'access_token'),
        token_type: stringAt(body, 'token_type'),
        expires_in: Number(Reflect.get(body, 'expires_in')),
      };
    }
    const error = body !== null && typeof body === 'object' ? Reflect.get(body, 'error') : undefined;
    if (error === 'slow_down') interval += 5;
    else if (error !== 'authorization_pending') throw new Error(`device flow ended: ${answer.status} ${JSON.stringify(body)}`);
    await new Promise((resolve) => setTimeout(resolve, interval * 1000));
  }
  throw new Error('device flow: no tokens after 30 polls');
}

/** An agent a person has allowed into one project. */
export interface ConnectedAgent {
  /** The agent and its key. */
  readonly agent: DemoAgent;
  /** The access token its requests carry. */
  readonly accessToken: string;
}

/** Choices on the consent page that differ from its defaults. */
interface ConsentChoices {
  /** Lets other editors of the project ask the agent for work. */
  readonly allowEditors?: boolean;
  /** Permissions to tick by their words on the page; only reading and suggesting come ticked. */
  readonly alsoAllow?: string[];
}

/**
 * Picks one project on the consent page the browser is on, and allows the agent into it.
 *
 * @param page - Shows the consent page, or is about to; it then leaves for where the server says.
 * @param clientName - The name the page must show for the agent asking.
 * @param projectName - The project to allow, by its unique name.
 * @param options - Choices that differ from the page's defaults.
 * @param options.allowEditors - Lets other editors of the project ask the agent for work.
 * @param options.alsoAllow - Permissions to tick by their words on the page.
 */
export async function allowOnConsentPage(
  page: Page,
  clientName: string,
  projectName: string,
  { allowEditors = false, alsoAllow = [] }: ConsentChoices = {},
): Promise<void> {
  await expect(page.getByText(`${clientName} wants to work in your projects`)).toBeVisible({ timeout: 15_000 });
  await page.getByLabel('Search projects').fill(projectName);
  await page.getByLabel(projectName, { exact: true }).check();
  for (const permission of alsoAllow) await page.getByLabel(permission, { exact: true }).check();
  if (allowEditors) await page.getByLabel('Allow requests from other editors of these projects').check();
  await page.getByRole('button', { name: 'Allow' }).click();
}

/**
 * Registers a client, starts the device flow and allows the agent into one project, as the signed-in user.
 *
 * @param page - Holds the administrator session; ends on the page that says the agent was allowed.
 * @param agentContext - A request context without cookies.
 * @param clientName - The new client's unique name.
 * @param projectName - The project to allow, by its unique name.
 * @param scope - The scopes to ask for, separated by spaces.
 * @param options - Choices on the consent page that differ from its defaults.
 * @param options.allowEditors - Lets other editors of the project ask the agent for work.
 * @param options.alsoAllow - Permissions to tick by their words on the page; only reading and suggesting come ticked.
 * @returns The agent and its access token.
 */
export async function connectAgent(
  page: Page,
  agentContext: APIRequestContext,
  clientName: string,
  projectName: string,
  scope: string,
  { allowEditors = false, alsoAllow = [] }: ConsentChoices = {},
): Promise<ConnectedAgent> {
  const registered = await required(
    'register the client',
    await page.request.post(`${API_URL}/admin/agents/clients`, {
      data: { name: clientName, redirectUris: [], grantTypes: ['device_code', 'refresh_token'], confidential: false },
    }),
  );
  const clientId = stringAt(registered, 'client', 'clientId');
  if (stringAt(registered, 'client', 'state') !== 'APPROVED') {
    await required(
      'approve the client',
      await page.request.post(`${API_URL}/admin/agents/clients/${stringAt(registered, 'client', 'id')}/approve`),
    );
  }
  const agent = await newDemoAgent(agentContext, API_URL);
  const started = await required(
    'start the device flow',
    await agentContext.post(`${API_URL}/oauth/device_authorization`, {
      form: { client_id: clientId, scope, resource: `${agent.issuer}/agent/v1` },
    }),
  );
  await page.goto(`/device?user_code=${encodeURIComponent(stringAt(started, 'user_code'))}`);
  await page.getByRole('button', { name: 'Continue' }).click();
  await allowOnConsentPage(page, clientName, projectName, { allowEditors, alsoAllow });
  await expect(page).toHaveURL(/\/device\?status=approved/);
  const tokens = await pollForTokens(agentContext, agent, clientId, stringAt(started, 'device_code'));
  return { agent, accessToken: tokens.access_token };
}

/**
 * Removes the spec's client, sending the state the administrator would be shown.
 *
 * @param page - Holds the administrator session.
 * @param clientName - The client's unique name.
 */
export async function removeClient(page: Page, clientName: string): Promise<void> {
  const listed = await page.request.get(`${API_URL}/admin/agents/clients?q=${encodeURIComponent(clientName)}`);
  if (!listed.ok()) return;
  const { items }: { items: { id: string; name: string; updatedAt: string; grantCount: number }[] } = await listed.json();
  for (const client of items.filter((item) => item.name === clientName)) {
    await page.request.post(`${API_URL}/admin/agents/clients/${client.id}/remove`, {
      data: { updatedAt: client.updatedAt, grantCount: client.grantCount },
    });
  }
}
