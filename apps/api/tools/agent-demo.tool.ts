/**
 * @file A test agent for trying the connection by hand: it signs in through the browser as an assistant does
 * (authorization code with PKCE, coming back to a port on this computer), renews its Bearer token, and can call the
 * internal agent interface the way the MCP server does.
 *
 * It uses the access token until less than a minute of its life remains and only then spends the refresh token: never
 * one refresh per request. The state file holds the tokens and is readable only by its owner.
 *
 * Run from `apps/api` with `pnpm agent:demo <command>`:
 *
 * - `connect --client-id <id>`, with optional `--redirect-port <port>`, `--scope`, `--project` (repeatable) and `--path`
 *   (repeatable): signs in and stores the tokens. The client id is one an administrator added by hand and approved, with
 *   the return address `http://127.0.0.1/callback`; it is remembered for the next run.
 * - `token`: prints an access token for the MCP server, for a request to `/mcp`.
 * - `get <path> [--if-none-match <etag>]`: calls the agent interface, for example `get /agent/v1/projects`.
 * - `send <method> <path> [--body <json>] [--if-match <etag>]`: a write, for example
 *   `send POST /agent/v1/projects/<id>/proposals --body '{…}'`.
 *
 * `get` and `send` stand in for the MCP server, so they need its secret in `ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET` and an
 * address of the API itself, not of the edge.
 *
 * Options for every command: `--api <url>` (where requests go; default `ASCIIDOCOLLAB_AGENT_DEMO_API` or
 * `http://localhost:4000`) and `--state <file>`.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

/** Seconds of remaining life under which the access token is refreshed before use. */
const REFRESH_MARGIN_SECONDS = 60;

/** The default scopes: reading and suggesting. */
const DEFAULT_SCOPE = 'projects:read files:read review:read review:write';

/** What the tool remembers between runs. */
interface DemoState {
  /** The client this agent connects as. */
  clientId?: string;
  /** The current access token, good at the MCP server only. */
  accessToken?: string;
  /** When the access token expires, in epoch seconds. */
  accessExpiresAt?: number;
  /** The current refresh token. */
  refreshToken?: string;
}

/** The authorization server's metadata the tool reads. */
interface ServerMetadata {
  /** The public base URL, which the answer to a sign-in names. */
  issuer: string;
  /** Where the browser is sent for the code flow. */
  authorization_endpoint: string;
  /** Where tokens are issued. */
  token_endpoint: string;
}

/** A token endpoint answer, success or error. */
interface TokenAnswer {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  error?: string;
  error_description?: string;
}

/** Where the tool sends requests and keeps its state. */
interface Context {
  /** Base URL requests are sent to. */
  readonly api: string;
  /** Path of the state file. */
  readonly statePath: string;
  /** Discovered metadata. */
  readonly metadata: ServerMetadata;
  /** The remembered state, changed in place and saved by {@link saveState}. */
  readonly state: DemoState;
}

/**
 * Writes a line to standard output: the tool's output is what its user asked for.
 *
 * @param line - The text to print.
 */
function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

/**
 * Encodes bytes as unpadded base64url, as PKCE wants.
 *
 * @param value - What to encode.
 * @returns Its base64url form.
 */
function base64url(value: Buffer): string {
  return value.toString('base64url');
}

/**
 * Reads the state file, or starts empty when there is none.
 *
 * @param statePath - The file.
 * @returns What it holds.
 */
async function loadState(statePath: string): Promise<DemoState> {
  try {
    const parsed: DemoState = JSON.parse(await readFile(statePath, 'utf8'));
    return parsed;
  } catch {
    return {};
  }
}

/**
 * Saves the state, readable by its owner only: it holds tokens.
 *
 * @param context - The state and its file.
 */
async function saveState(context: Context): Promise<void> {
  await writeFile(context.statePath, JSON.stringify(context.state, null, 2), { mode: 0o600 });
}

/**
 * Posts a form to the token endpoint and stores the tokens it issues.
 *
 * @param context - Where to send it and what to update.
 * @param form - The grant's fields.
 * @returns The token endpoint's answer.
 */
async function tokenRequest(context: Context, form: Record<string, string>): Promise<TokenAnswer> {
  const tokenPath = new URL(context.metadata.token_endpoint).pathname;
  const response = await fetch(`${context.api}${tokenPath}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
  const answer: TokenAnswer = await response.json();
  if (answer.access_token !== undefined) {
    context.state.accessToken = answer.access_token;
    context.state.accessExpiresAt = Math.floor(Date.now() / 1000) + (answer.expires_in ?? 0);
    if (answer.refresh_token !== undefined) context.state.refreshToken = answer.refresh_token;
    await saveState(context);
  }
  return answer;
}

/**
 * Spends the refresh token for a new pair.
 *
 * @param context - Holds the refresh token.
 * @throws {Error} When there is no refresh token or the server refuses it.
 */
async function refresh(context: Context): Promise<void> {
  const { refreshToken, clientId } = context.state;
  if (refreshToken === undefined || clientId === undefined) throw new Error('Not connected: run `connect` first.');
  const answer = await tokenRequest(context, { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId });
  if (answer.access_token === undefined) throw new Error(`Refresh refused: ${answer.error ?? 'unknown error'}`);
  process.stderr.write('Refreshed the access token.\n');
}

/**
 * The access token to use now: the stored one while more than a minute of it remains, else a refreshed one.
 *
 * @param context - Holds the tokens.
 * @returns A token with at least a minute left.
 * @throws {Error} When the agent is not connected.
 */
async function currentAccessToken(context: Context): Promise<string> {
  const { accessToken, accessExpiresAt } = context.state;
  if (accessToken === undefined || accessExpiresAt === undefined) throw new Error('Not connected: run `connect` first.');
  if (accessExpiresAt - Math.floor(Date.now() / 1000) >= REFRESH_MARGIN_SECONDS) return accessToken;
  await refresh(context);
  return context.state.accessToken ?? accessToken;
}

/**
 * The `authorization_details` asking for some projects and paths, when either was given.
 *
 * @param projects - Project ids.
 * @param paths - Path patterns.
 * @returns The form field, or an empty object.
 */
function authorizationDetails(projects: string[], paths: string[]): Record<string, string> {
  if (projects.length === 0 && paths.length === 0) return {};
  return { authorization_details: JSON.stringify([{ type: 'asciidocollab_project', projects, paths }]) };
}

/**
 * Waits on a loopback port for the browser to come back from consent with a code.
 *
 * @param port - The loopback port the redirect URI names; the server accepts any.
 * @param state - The `state` the authorize request carried.
 * @param issuer - The issuer the answer must name.
 * @returns The authorization code.
 */
function awaitRedirect(port: number, state: string, issuer: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`);
      if (url.pathname !== '/callback') {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { 'content-type': 'text/plain' }).end('You can close this tab.');
      server.close();
      const code = url.searchParams.get('code');
      if (url.searchParams.get('state') !== state) reject(new Error('The state came back changed.'));
      else if (url.searchParams.get('iss') !== issuer) reject(new Error('The answer names another issuer.'));
      else if (code === null) reject(new Error(`Consent refused: ${url.searchParams.get('error') ?? 'no code'}`));
      else resolve(code);
    });
    server.listen(port, '127.0.0.1');
  });
}

/**
 * Runs the authorization-code flow with PKCE: prints the address to open, waits for the redirect, and
 * exchanges the code.
 *
 * @param context - Where to send it.
 * @param scope - The scopes asked for.
 * @param details - The projects and paths asked for, as a form field.
 * @param port - The loopback port of the redirect URI.
 * @throws {Error} When consent or the exchange fails.
 */
async function connect(context: Context, scope: string, details: Record<string, string>, port: number): Promise<void> {
  const clientId = requireClient(context);
  const verifier = base64url(randomBytes(32));
  const state = base64url(randomBytes(16));
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  const authorize = new URL(context.metadata.authorization_endpoint);
  for (const [name, value] of Object.entries({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope,
    state,
    code_challenge: base64url(createHash('sha256').update(verifier).digest()),
    code_challenge_method: 'S256',
    resource: `${context.metadata.issuer}/mcp`,
    ...details,
  })) {
    authorize.searchParams.set(name, value);
  }
  say(`Open ${authorize.toString()}`);
  const code = await awaitRedirect(port, state, context.metadata.issuer);
  const answer = await tokenRequest(context, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
    client_id: clientId,
  });
  if (answer.access_token === undefined) throw new Error(`Code exchange refused: ${answer.error ?? 'unknown error'}`);
}

/**
 * The registered client id.
 *
 * @param context - Holds the state.
 * @returns The client id.
 * @throws {Error} When the agent has no client yet.
 */
function requireClient(context: Context): string {
  if (context.state.clientId === undefined) throw new Error('Pass --client-id: the id of a client an administrator added and approved.');
  return context.state.clientId;
}

/** What one call to the agent interface sends besides its method and path. */
interface CallOptions {
  /** An `ETag` from an earlier read, for a `304`. */
  readonly ifNoneMatch?: string;
  /** An `ETag` the write is conditional on. */
  readonly ifMatch?: string;
  /** A JSON body. */
  readonly body?: string;
}

/**
 * Exchanges the access token for one of the agent interface, as the MCP server does.
 *
 * @param context - Where to send it, and the tokens.
 * @returns The headers that prove the caller and name the agent.
 * @throws {Error} Without the service secret, or when the exchange is refused.
 */
async function internalHeaders(context: Context): Promise<Record<string, string>> {
  const secret = process.env['ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET'];
  if (secret === undefined || secret === '') throw new Error("Set ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET to the API's value.");
  const proof = { 'x-agent-internal-secret': secret };
  const response = await fetch(`${context.api}/internal/agent/exchange`, {
    method: 'POST',
    headers: { ...proof, 'content-type': 'application/json' },
    body: JSON.stringify({ token: await currentAccessToken(context) }),
  });
  if (response.status === 404) throw new Error('The API has another service secret, or none.');
  const answer: { accessToken?: string; error?: string } = await response.json();
  if (answer.accessToken === undefined) throw new Error(`Exchange refused: ${answer.error ?? response.status}`);
  return { ...proof, authorization: `Bearer ${answer.accessToken}` };
}

/**
 * Calls the agent interface once and prints the answer.
 *
 * @param context - Where to send it.
 * @param method - The HTTP method.
 * @param requestPath - Path and query, for example `/agent/v1/projects`.
 * @param options - Conditional headers and a JSON body.
 */
async function call(context: Context, method: string, requestPath: string, options: CallOptions): Promise<void> {
  const headers: Record<string, string> = {
    ...(await internalHeaders(context)),
    ...(options.ifNoneMatch === undefined ? {} : { 'if-none-match': options.ifNoneMatch }),
    ...(options.ifMatch === undefined ? {} : { 'if-match': options.ifMatch }),
    ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
  };
  const response = await fetch(`${context.api}${requestPath}`, { method, headers, body: options.body });
  say(`${response.status} ${response.statusText}`);
  for (const name of ['etag', 'agent-lines', 'content-type', 'retry-after']) {
    const value = response.headers.get(name);
    if (value !== null) say(`${name}: ${value}`);
  }
  say(await response.text());
}

/**
 * Parses the command line, discovers the server and runs the command.
 *
 * @throws {Error} On an unknown command or a failed step.
 */
async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      api: { type: 'string', default: process.env['ASCIIDOCOLLAB_AGENT_DEMO_API'] ?? 'http://localhost:4000' },
      state: { type: 'string', default: path.join(tmpdir(), 'asciidocollab-agent-demo.json') },
      'client-id': { type: 'string' },
      'redirect-port': { type: 'string', default: '8765' },
      scope: { type: 'string', default: DEFAULT_SCOPE },
      project: { type: 'string', multiple: true, default: [] },
      path: { type: 'string', multiple: true, default: [] },
      'if-none-match': { type: 'string' },
      'if-match': { type: 'string' },
      body: { type: 'string' },
    },
  });
  let api = values.api;
  while (api.endsWith('/')) api = api.slice(0, -1);
  const discovery = await fetch(`${api}/.well-known/oauth-authorization-server`);
  if (!discovery.ok) throw new Error(`No authorization server at ${api} (${discovery.status}).`);
  const metadata: ServerMetadata = await discovery.json();
  const context: Context = { api, statePath: values.state, metadata, state: await loadState(values.state) };
  if (values['client-id'] !== undefined) {
    context.state.clientId = values['client-id'];
    await saveState(context);
  }
  const port = Number.parseInt(values['redirect-port'], 10);
  const details = authorizationDetails(values.project, values.path);
  const [command, argument, sendPath] = positionals;
  switch (command) {
    case 'connect': {
      await connect(context, values.scope, details, port);
      say(`Connected; tokens saved in ${values.state}.`);
      break;
    }
    case 'get': {
      if (argument === undefined) throw new Error('Name a path, for example /agent/v1/projects.');
      await call(context, 'GET', argument, { ifNoneMatch: values['if-none-match'] });
      break;
    }
    case 'send': {
      if (argument === undefined || sendPath === undefined) throw new Error('Name a method and a path, for example POST /agent/v1/…/proposals.');
      await call(context, argument.toUpperCase(), sendPath, { ifMatch: values['if-match'], body: values.body });
      break;
    }
    case 'token': {
      say(await currentAccessToken(context));
      break;
    }
    default: {
      throw new Error('Commands: connect --client-id <id>, token, get <path>, send <method> <path> [--body <json>].');
    }
  }
}

try {
  await main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
