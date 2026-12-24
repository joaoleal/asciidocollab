import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { expect } from '@playwright/test';
import type { APIRequestContext, APIResponse, Locator, Page } from '@playwright/test';
import { requirePrerequisite } from './prerequisites';

/** The API address the specs reach. */
const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

/** Where a program on this computer listens for its answer, as registered: the port it picks is ignored. */
export const LOOPBACK_CALLBACK = 'http://localhost/callback';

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
 * Reads an answer completely.
 *
 * @param response - What Playwright received.
 * @returns Its status, headers and body.
 */
async function answerOf(response: APIResponse): Promise<AgentAnswer> {
  const text = await response.text();
  return { status: response.status(), body: parsedJson(text), text, headers: response.headers() };
}

/**
 * Reads the public base URL from the authorization server's metadata. Everything an assistant is told names it.
 *
 * @param request - The request context used for discovery.
 * @returns The issuer, such as `http://localhost:3100`.
 */
export async function publicAddress(request: APIRequestContext): Promise<string> {
  return stringAt(await required('read the metadata', await request.get(`${API_URL}/.well-known/oauth-authorization-server`)), 'issuer');
}

/**
 * The header that proves a caller is the MCP server.
 *
 * @returns The header, with the secret the stack was started with.
 * @throws {Error} When the run was not given the secret.
 */
export function serviceSecretHeader(): Record<string, string> {
  const secret = process.env.ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET ?? '';
  requirePrerequisite(
    secret !== '',
    'ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET is not set: export the value the API was started with (the e2e stack scripts print it).',
  );
  return { 'x-agent-internal-secret': secret };
}

/**
 * Calls the agent interface as the MCP server does: with the service secret and an exchanged token.
 *
 * @param request - A request context WITHOUT the browser's cookies.
 * @param method - The HTTP method.
 * @param path - The request path.
 * @param options - The token and what is sent.
 * @param options.accessToken - The exchanged access token.
 * @param options.json - A JSON body.
 * @param options.bytes - A raw body, such as an upload, sent as `options.contentType`.
 * @param options.contentType - The media type of `options.bytes`.
 * @param options.timeout - Most milliseconds to wait for the whole body; 0 for an event stream that stays open.
 * @returns The answer.
 */
export async function agentRequest(
  request: APIRequestContext,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  options: { accessToken: string; json?: object; bytes?: Buffer; contentType?: string; timeout?: number },
): Promise<AgentAnswer> {
  const headers: Record<string, string> = { ...serviceSecretHeader(), authorization: `Bearer ${options.accessToken}` };
  if (options.contentType !== undefined) headers['content-type'] = options.contentType;
  const data = options.bytes ?? options.json;
  return answerOf(await request.fetch(`${API_URL}${path}`, { method, headers, data, timeout: options.timeout }));
}

/**
 * Sends a form to the token endpoint.
 *
 * @param request - A request context without cookies.
 * @param form - The grant's fields.
 * @returns The answer.
 */
export async function tokenRequest(request: APIRequestContext, form: Record<string, string>): Promise<AgentAnswer> {
  return answerOf(await request.post(`${API_URL}/oauth/token`, { form }));
}

/**
 * Exchanges an assistant's MCP token for one the agent interface takes, as the MCP server does.
 *
 * @param request - A request context without cookies.
 * @param mcpToken - The token the assistant got from signing in.
 * @returns The answer; its body holds `accessToken` when it was accepted.
 */
export async function exchangeMcpToken(request: APIRequestContext, mcpToken: string): Promise<AgentAnswer> {
  return answerOf(
    await request.post(`${API_URL}/internal/agent/exchange`, { headers: serviceSecretHeader(), data: { token: mcpToken } }),
  );
}

/** The loopback address an assistant receives its authorization answer on. */
export interface CallbackListener {
  /** The return address, on a free port of this machine. */
  readonly redirectUri: string;
  /** The parameters the browser brought back, once it came. */
  readonly received: Promise<URLSearchParams>;
  /**
   * Stops listening.
   *
   * @returns Once the port is free again.
   */
  close(): Promise<void>;
}

/**
 * Listens on `http://localhost:<port>/callback` for one authorization answer, as a command-line assistant does.
 *
 * @returns The listener, already accepting connections.
 * @throws {Error} When no port could be opened.
 */
export async function listenForCallback(): Promise<CallbackListener> {
  const answer = Promise.withResolvers<URLSearchParams>();
  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://localhost');
    if (pathname !== '/callback') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Assistant</title><p>You can close this page.</p>');
    answer.resolve(searchParams);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, 'localhost', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the callback listener has no port');
  return {
    redirectUri: `http://localhost:${address.port}/callback`,
    received: answer.promise,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/**
 * Waits until the browser has brought the authorization answer to the assistant and shows its page, so a
 * later navigation does not interrupt it.
 *
 * @param page - The page the person decided on.
 * @param callback - Where the assistant listens.
 * @returns The answer's parameters.
 */
export async function callbackAnswer(page: Page, callback: CallbackListener): Promise<URLSearchParams> {
  await expect(page.getByText('You can close this page.')).toBeVisible();
  return callback.received;
}

/** A PKCE pair: the secret an assistant keeps, and the hash it shows when it asks. */
interface PkcePair {
  /** Sent only with the code. */
  readonly verifier: string;
  /** Sent through the browser. */
  readonly challenge: string;
}

/**
 * Makes a PKCE pair.
 *
 * @returns A fresh verifier with its S256 challenge.
 */
export function pkcePair(): PkcePair {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

/** What an assistant asks for when it sends a person to sign in. */
export interface AuthorizationAsk {
  /** The program's client id. */
  readonly clientId: string;
  /** Where the answer goes. */
  readonly redirectUri: string;
  /** The scopes, separated by spaces. */
  readonly scope: string;
  /** The PKCE challenge. */
  readonly challenge: string;
  /** Comes back with the answer. */
  readonly state?: string;
}

/**
 * The address an assistant opens in the browser. The API serves it here; in production the edge does.
 *
 * @param ask - What the assistant asks for.
 * @returns The URL to open.
 */
export function authorizeUrl(ask: AuthorizationAsk): string {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: ask.clientId,
    redirect_uri: ask.redirectUri,
    scope: ask.scope,
    code_challenge: ask.challenge,
    code_challenge_method: 'S256',
    state: ask.state ?? randomUUID(),
  });
  return `${API_URL}/oauth/authorize?${query.toString()}`;
}

/** What signing in gave an assistant. */
export interface AssistantTokens {
  /** The Bearer token for `/mcp`. */
  readonly mcpToken: string;
  /** Buys the next pair, once. */
  readonly refreshToken: string;
  /** The token endpoint's whole answer. */
  readonly body: unknown;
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
 * Adds a program by hand, approved, that receives its answers on this computer.
 *
 * @param page - Holds the administrator session.
 * @param clientName - The program's unique name.
 * @returns Its client id.
 */
export async function addClient(page: Page, clientName: string): Promise<string> {
  const added = await required(
    'add the program',
    await page.request.post(`${API_URL}/admin/agents/clients`, {
      data: { name: clientName, redirectUris: [LOOPBACK_CALLBACK], confidential: false },
    }),
  );
  if (stringAt(added, 'client', 'state') !== 'APPROVED') {
    await required(
      'approve the program',
      await page.request.post(`${API_URL}/admin/agents/clients/${stringAt(added, 'client', 'id')}/approve`, {
        data: { updatedAt: stringAt(added, 'client', 'updatedAt') },
      }),
    );
  }
  return stringAt(added, 'client', 'clientId');
}

/**
 * Signs an assistant in the way a program on a person's computer does: it listens on a free port, opens the
 * consent page, the person allows one project, and the code that comes back buys the tokens for `/mcp`.
 *
 * @param page - The signed-in person's browser; ends on the assistant's own page.
 * @param agentContext - A request context without cookies.
 * @param client - The program: its client id and the name the page must show.
 * @param client.id - Its client id.
 * @param client.name - Its name.
 * @param projectName - The project to allow, by its unique name.
 * @param scope - The scopes to ask for, separated by spaces.
 * @param choices - Choices on the consent page that differ from its defaults.
 * @returns The tokens.
 */
export async function signIn(
  page: Page,
  agentContext: APIRequestContext,
  client: { readonly id: string; readonly name: string },
  projectName: string,
  scope: string,
  choices: ConsentChoices = {},
): Promise<AssistantTokens> {
  const callback = await listenForCallback();
  try {
    const { verifier, challenge } = pkcePair();
    const state = randomUUID();
    await page.goto(authorizeUrl({ clientId: client.id, redirectUri: callback.redirectUri, scope, challenge, state }));
    await allowOnConsentPage(page, client.name, projectName, choices);
    const answer = await callbackAnswer(page, callback);
    expect(answer.get('error')).toBeNull();
    expect(answer.get('state')).toBe(state);
    const tokens = await tokenRequest(agentContext, {
      grant_type: 'authorization_code',
      code: answer.get('code') ?? '',
      redirect_uri: callback.redirectUri,
      code_verifier: verifier,
      client_id: client.id,
      resource: `${await publicAddress(agentContext)}/mcp`,
    });
    expect(tokens.status, tokens.text).toBe(200);
    return { mcpToken: stringAt(tokens.body, 'access_token'), refreshToken: stringAt(tokens.body, 'refresh_token'), body: tokens.body };
  } finally {
    await callback.close();
  }
}

/** An agent a person has allowed into one project. */
export interface ConnectedAgent {
  /** The exchanged token its requests to the agent interface carry; it lives five minutes. */
  readonly accessToken: string;
}

/**
 * Adds a program, signs it in to one project as the signed-in user and exchanges its token for the agent interface.
 *
 * @param page - Holds the administrator session; ends on the assistant's own page.
 * @param agentContext - A request context without cookies.
 * @param clientName - The new program's unique name.
 * @param projectName - The project to allow, by its unique name.
 * @param scope - The scopes to ask for, separated by spaces.
 * @param choices - Choices on the consent page that differ from its defaults.
 * @returns The connected agent.
 */
export async function connectAgent(
  page: Page,
  agentContext: APIRequestContext,
  clientName: string,
  projectName: string,
  scope: string,
  choices: ConsentChoices = {},
): Promise<ConnectedAgent> {
  const clientId = await addClient(page, clientName);
  const { mcpToken } = await signIn(page, agentContext, { id: clientId, name: clientName }, projectName, scope, choices);
  const exchanged = await exchangeMcpToken(agentContext, mcpToken);
  expect(exchanged.status, exchanged.text).toBe(200);
  return { accessToken: stringAt(exchanged.body, 'accessToken') };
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
  const { data }: { data: { id: string; name: string; updatedAt: string; grantCount: number }[] } = await listed.json();
  for (const client of data.filter((item) => item.name === clientName)) {
    await page.request.post(`${API_URL}/admin/agents/clients/${client.id}/remove`, {
      data: { updatedAt: client.updatedAt, grantCount: client.grantCount },
    });
  }
}

/**
 * Disconnects an assistant by revoking its refresh token, as a program does when it is signed out.
 *
 * @param request - A request context without cookies.
 * @param clientId - The program's client id.
 * @param refreshToken - Its newest refresh token.
 */
export async function revokeTokens(request: APIRequestContext, clientId: string, refreshToken: string): Promise<void> {
  await required('revoke', await request.post(`${API_URL}/oauth/revoke`, { form: { token: refreshToken, client_id: clientId } }));
}

/**
 * Opens an agent's row on the account page and shows one of its tabs.
 *
 * @param row - The agent's list item, its details folded away.
 * @param tab - The tab to show.
 */
export async function openAgentRow(row: Locator, tab: 'Access' | 'Projects' | 'Activity'): Promise<void> {
  await row.getByRole('button', { expanded: false }).click();
  await row.getByRole('tab', { name: new RegExp(`^${tab}`) }).click();
}

/**
 * Opens the dialog that changes what an agent may do, on the account page.
 *
 * @param page - The account page's Connected agents section.
 * @param agentName - The agent to change.
 * @returns The dialog, with the agent's projects read.
 */
export async function openChangeAccess(page: Page, agentName: string): Promise<Locator> {
  await page.goto('/dashboard/account?section=agents');
  const row = page.getByRole('listitem', { name: agentName });
  await openAgentRow(row, 'Access');
  await row.getByRole('button', { name: 'Change access' }).click();
  const dialog = page.getByRole('dialog', { name: `Change access of ${agentName}` });
  await expect(dialog.getByRole('group', { name: 'Projects' }).getByRole('checkbox', { checked: true }).first()).toBeVisible();
  return dialog;
}

/**
 * Revokes an agent on the account page, where it then stands among the revoked ones only.
 *
 * @param page - The account page's Connected agents section.
 * @param agentName - The agent to revoke.
 */
export async function revokeAgent(page: Page, agentName: string): Promise<void> {
  const row = page.getByRole('listitem', { name: agentName });
  await openAgentRow(row, 'Access');
  await row.getByRole('button', { name: 'Revoke' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click();
  await expect(page.getByText(`${agentName} no longer has access.`)).toBeVisible();
  await expect(row).toHaveCount(0);
  await page.getByRole('button', { name: /^Revoked/ }).click();
  await expect(row).toBeVisible();
}
