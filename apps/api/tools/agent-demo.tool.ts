/**
 * @file A test agent for trying the agent API by hand: it registers a public client, connects through
 * the device or the authorization-code flow, and calls `/agent/v1` with DPoP-bound tokens.
 *
 * It holds one ES256 key (made with `node:crypto`, stored with its tokens in a state file readable only
 * by its owner), signs a fresh DPoP proof for every request, and answers a `use_dpop_nonce` challenge
 * once with the nonce the server sent. It reuses the access token until less than a minute of its life
 * remains, or until a `401` says it has expired, and only then spends the refresh token: never one
 * refresh per request.
 *
 * Run from `apps/api` with `pnpm agent:demo <command>`:
 *
 * - `register --name <name> [--redirect-port <port>]`: registers a public client (self-registration must
 *   be on; an administrator then approves it). Or pass `--client-id` to an existing one.
 * - `connect --device` or `connect --code [--redirect-port <port>]`, with optional `--scope`, `--project`
 *   (repeatable), `--path` (repeatable): runs the flow and stores the tokens.
 * - `get <path> [--if-none-match <etag>]`: calls the agent API, for example `get /agent/v1/projects`.
 * - `send <method> <path> [--body <json>] [--if-match <etag>]`: a write, for example
 *   `send POST /agent/v1/projects/<id>/proposals --body '{…}'`.
 * - `token`: prints the stored access token, to show that it is refused without its proof.
 *
 * Options for every command: `--api <url>` (where requests go; default `ASCIIDOCOLLAB_AGENT_DEMO_API`
 * or `http://localhost:4000`) and `--state <file>`. The DPoP `htu` is the discovered issuer plus the
 * path, which is what the server expects whichever address the request travelled through.
 */
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import type { JsonWebKey, KeyObject } from 'node:crypto';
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
  /** The client this agent is registered as. */
  clientId?: string;
  /** The private key, as a JWK; its public half goes in every proof. */
  privateJwk?: JsonWebKey;
  /** The current access token. */
  accessToken?: string;
  /** When the access token expires, in epoch seconds. */
  accessExpiresAt?: number;
  /** The current refresh token. */
  refreshToken?: string;
}

/** The authorization server's metadata the tool reads. */
interface ServerMetadata {
  /** The public base URL: the root of every `htu`. */
  issuer: string;
  /** Where the browser is sent for the code flow. */
  authorization_endpoint: string;
  /** Where tokens are issued. */
  token_endpoint: string;
  /** Where the device flow starts. */
  device_authorization_endpoint: string;
  /** Where clients register, when they may. */
  registration_endpoint?: string;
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
 * Encodes bytes or text as unpadded base64url, as JWS wants.
 *
 * @param value - What to encode.
 * @returns Its base64url form.
 */
function base64url(value: Buffer | string): string {
  return Buffer.from(value).toString('base64url');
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
 * Saves the state, readable by its owner only: it holds a private key and tokens.
 *
 * @param context - The state and its file.
 */
async function saveState(context: Context): Promise<void> {
  await writeFile(context.statePath, JSON.stringify(context.state, null, 2), { mode: 0o600 });
}

/**
 * The agent's key, made on first use and kept in the state from then on.
 *
 * @param state - The remembered state; gains a key when it has none.
 * @returns The private key and the public JWK proofs carry.
 */
function agentKey(state: DemoState): { privateKey: KeyObject; publicJwk: JsonWebKey } {
  if (state.privateJwk === undefined) {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    state.privateJwk = privateKey.export({ format: 'jwk' });
  }
  const privateKey = createPrivateKey({ key: state.privateJwk, format: 'jwk' });
  const { kty, crv, x, y } = state.privateJwk;
  return { privateKey, publicJwk: { kty, crv, x, y } };
}

/**
 * Signs a DPoP proof for one request.
 *
 * @param context - Gives the key and the issuer the `htu` is built on.
 * @param method - The HTTP method.
 * @param requestPath - The request path, without query.
 * @param nonce - The server's nonce, once it has sent one.
 * @param accessToken - The access token the request carries, hashed into `ath`; absent at the token endpoint.
 * @returns The compact JWS.
 */
function dpopProof(context: Context, method: string, requestPath: string, nonce: string | null, accessToken?: string): string {
  const { privateKey, publicJwk } = agentKey(context.state);
  const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: publicJwk };
  const claims = {
    jti: randomUUID(),
    htm: method,
    htu: `${context.metadata.issuer}${requestPath}`,
    iat: Math.floor(Date.now() / 1000),
    ...(nonce === null ? {} : { nonce }),
    ...(accessToken === undefined ? {} : { ath: base64url(createHash('sha256').update(accessToken).digest()) }),
  };
  const input = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  const signature = sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  return `${input}.${base64url(signature)}`;
}

/** The nonce the server last sent; every proof after it carries it. */
let serverNonce: string | null = null;

/**
 * Sends a request with a DPoP proof and retries once when the server asks for its nonce.
 *
 * @param context - Where to send it, and the key.
 * @param method - The HTTP method.
 * @param requestPath - Path and query.
 * @param init - Headers and body.
 * @param init.headers - Extra headers.
 * @param init.body - The body, if any.
 * @param accessToken - The access token, for an agent API call.
 * @returns The answer.
 */
async function withProof(
  context: Context,
  method: string,
  requestPath: string,
  init: { headers?: Record<string, string>; body?: string },
  accessToken?: string,
): Promise<Response> {
  const pathOnly = requestPath.split('?', 1)[0] ?? requestPath;
  for (let attempt = 0; ; attempt += 1) {
    const headers: Record<string, string> = {
      ...init.headers,
      dpop: dpopProof(context, method, pathOnly, serverNonce, accessToken),
      ...(accessToken === undefined ? {} : { authorization: `DPoP ${accessToken}` }),
    };
    const response = await fetch(`${context.api}${requestPath}`, { method, headers, body: init.body });
    const nonce = response.headers.get('dpop-nonce');
    if (nonce !== null) serverNonce = nonce;
    const body = response.status === 400 ? await response.clone().text() : '';
    const challenged =
      response.headers.get('www-authenticate')?.includes('use_dpop_nonce') === true || body.includes('use_dpop_nonce');
    if (!challenged || attempt > 0) return response;
  }
}

/**
 * Posts a form to the token endpoint, with a proof, and stores the tokens it issues.
 *
 * @param context - Where to send it and what to update.
 * @param form - The grant's fields.
 * @returns The token endpoint's answer.
 */
async function tokenRequest(context: Context, form: Record<string, string>): Promise<TokenAnswer> {
  const tokenPath = new URL(context.metadata.token_endpoint).pathname;
  const response = await withProof(context, 'POST', tokenPath, {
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
  say('Refreshed the access token.');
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
 * The `resource` the tokens are for: the agent API under the issuer.
 *
 * @param context - Gives the issuer.
 * @returns The resource indicator.
 */
function agentResource(context: Context): string {
  return `${context.metadata.issuer}/agent/v1`;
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
 * Waits a number of seconds.
 *
 * @param seconds - How long.
 * @returns Resolves after it.
 */
function pause(seconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, seconds * 1000);
  });
}

/**
 * Runs the device flow: prints the code and the page to enter it on, then polls at the server's interval.
 *
 * @param context - Where to send it.
 * @param scope - The scopes asked for.
 * @param details - The projects and paths asked for, as a form field.
 * @throws {Error} When the server refuses or the code expires.
 */
async function connectWithDevice(context: Context, scope: string, details: Record<string, string>): Promise<void> {
  const clientId = requireClient(context);
  const devicePath = new URL(context.metadata.device_authorization_endpoint).pathname;
  const started = await fetch(`${context.api}${devicePath}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, scope, resource: agentResource(context), ...details }).toString(),
  });
  const device: { device_code?: string; user_code?: string; verification_uri_complete?: string; interval?: number; error?: string } =
    await started.json();
  if (device.device_code === undefined) throw new Error(`Device flow refused: ${device.error ?? started.status}`);
  say(`Enter ${device.user_code ?? ''} at ${device.verification_uri_complete ?? ''}`);
  let interval = device.interval ?? 5;
  for (;;) {
    await pause(interval);
    const answer = await tokenRequest(context, {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      device_code: device.device_code,
      client_id: clientId,
    });
    if (answer.access_token !== undefined) return;
    if (answer.error === 'slow_down') interval += 5;
    else if (answer.error !== 'authorization_pending') throw new Error(`Device flow ended: ${answer.error ?? 'unknown error'}`);
  }
}

/**
 * Waits on a loopback port for the browser to come back from consent with a code.
 *
 * @param port - The loopback port registered as the redirect URI.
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
async function connectWithCode(context: Context, scope: string, details: Record<string, string>, port: number): Promise<void> {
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
    resource: agentResource(context),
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
  if (context.state.clientId === undefined) throw new Error('No client: run `register`, or pass --client-id.');
  return context.state.clientId;
}

/** What one call to the agent API sends besides its method and path. */
interface CallOptions {
  /** An `ETag` from an earlier read, for a `304`. */
  readonly ifNoneMatch?: string;
  /** An `ETag` the write is conditional on. */
  readonly ifMatch?: string;
  /** A JSON body. */
  readonly body?: string;
}

/**
 * Calls the agent API once, refreshing first only when the token is about to expire, and once more when
 * a `401` says it already has, and prints the answer.
 *
 * @param context - Where to send it.
 * @param method - The HTTP method.
 * @param requestPath - Path and query, for example `/agent/v1/projects`.
 * @param options - Conditional headers and a JSON body.
 */
async function call(context: Context, method: string, requestPath: string, options: CallOptions): Promise<void> {
  const headers: Record<string, string> = {
    ...(options.ifNoneMatch === undefined ? {} : { 'if-none-match': options.ifNoneMatch }),
    ...(options.ifMatch === undefined ? {} : { 'if-match': options.ifMatch }),
    ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
  };
  const init = { headers, body: options.body };
  let response = await withProof(context, method, requestPath, init, await currentAccessToken(context));
  if (response.status === 401 && response.headers.get('www-authenticate')?.includes('invalid_token') === true) {
    await refresh(context);
    response = await withProof(context, method, requestPath, init, await currentAccessToken(context));
  }
  say(`${response.status} ${response.statusText}`);
  for (const name of ['etag', 'agent-lines', 'content-type', 'retry-after']) {
    const value = response.headers.get(name);
    if (value !== null) say(`${name}: ${value}`);
  }
  say(await response.text());
}

/**
 * Registers a public client for the demo, with a loopback redirect URI for the code flow.
 *
 * @param context - Where to send it.
 * @param name - The client's name, as consent pages show it.
 * @param port - The loopback port of its redirect URI.
 * @throws {Error} When self-registration is off or the server refuses.
 */
async function register(context: Context, name: string, port: number): Promise<void> {
  if (context.metadata.registration_endpoint === undefined) throw new Error('Clients may not register themselves here.');
  const response = await fetch(`${context.api}${new URL(context.metadata.registration_endpoint).pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [`http://127.0.0.1:${port}/callback`],
      // Both flows the tool runs, and the refresh: a client registered without the device grant is refused
      // `unauthorized_client` by `connect --device`.
      grant_types: ['authorization_code', 'urn:ietf:params:oauth:grant-type:device_code', 'refresh_token'],
      token_endpoint_auth_method: 'none',
    }),
  });
  const answer: { client_id?: string; error?: string } = await response.json();
  if (answer.client_id === undefined) throw new Error(`Registration refused: ${answer.error ?? response.status}`);
  context.state.clientId = answer.client_id;
  await saveState(context);
  say(`Registered ${answer.client_id}; an administrator approves it before it can connect.`);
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
      name: { type: 'string', default: 'Agent demo' },
      'redirect-port': { type: 'string', default: '8765' },
      device: { type: 'boolean', default: false },
      code: { type: 'boolean', default: false },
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
    case 'register': {
      await register(context, values.name, port);
      break;
    }
    case 'connect': {
      if (values.device === values.code) throw new Error('Choose one of --device or --code.');
      await (values.device
        ? connectWithDevice(context, values.scope, details)
        : connectWithCode(context, values.scope, details, port));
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
      throw new Error('Commands: register, connect --device|--code, get <path>, send <method> <path> [--body <json>], token.');
    }
  }
}

try {
  await main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
